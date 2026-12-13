import { Job, Worker } from "bullmq";
import { convertWAVToMP3 } from "../mp3-converter";
import { generateWaveformData } from "../waveform";
import { convertAudioToFormat } from "../audio-file-converter";
import { uploadFile, getObject } from "../storage";
import {
  AudioFileConversionStatus,
  config,
  normalizeFilePath,
  transferReleasedCharges,
  lockTrackCharge,
  runTransactionWithRetry,
  updateUserStorage,
} from "@wavtopia/core-storage";
import {
  createQueue,
  prisma,
  setupQueueMonitoring,
  standardJobOptions,
  incrementTrackQuotaSeconds,
  quotaSecondsFor,
} from "./common";
import { deleteUnreferencedFiles } from "../storage/references";
import { readFile } from "fs/promises";
import { convertMp3ToWav, mixStemsToFullTrack } from "../audio-mixer";

// Re-exported for existing importers
export { buildMixCommand, mixStemsToFullTrack } from "../audio-mixer";

interface TrackRegenerationJob {
  trackId: string;
  reason: "stem_updated" | "stem_deleted" | "stem_added";
}

// Create queue
export const trackRegenerationQueue =
  createQueue<TrackRegenerationJob>("track-regeneration");

// Utility function to upload an audio file with proper naming
// TODO: DRY this with other similar functions
async function uploadAudioFile(
  buffer: Buffer,
  filename: string,
  directory: string,
  format: "mp3" | "wav" | "flac"
): Promise<string> {
  return uploadFile(
    {
      buffer,
      originalname: `${filename.replace(/[^a-zA-Z0-9._-]/g, "_")}.${format}`,
      mimetype:
        format === "mp3"
          ? "audio/mpeg"
          : format === "wav"
          ? "audio/wav"
          : "audio/flac",
      size: buffer.length,
    },
    directory
  );
}

/**
 * Returns the lower case file extension of a storage key, path or URL
 * (ignoring any query string), e.g. "tracks/123-my.wav_mix.flac" -> "flac".
 */
export function getAudioExtension(urlOrKey: string): string | undefined {
  const path = urlOrKey.split(/[?#]/)[0];
  const fileName = path.slice(path.lastIndexOf("/") + 1);
  const dot = fileName.lastIndexOf(".");
  return dot === -1 ? undefined : fileName.slice(dot + 1).toLowerCase();
}

// Utility function to download and get audio buffer from a URL or storage key
async function downloadAudioFile(urlOrKey: string): Promise<Buffer> {
  if (urlOrKey.startsWith("file://")) {
    // Local file
    return await readFile(normalizeFilePath(urlOrKey));
  } else if (
    urlOrKey.startsWith("http://") ||
    urlOrKey.startsWith("https://")
  ) {
    // Remote URL - download it
    const response = await fetch(urlOrKey);
    if (!response.ok) {
      throw new Error(`Failed to download file from ${urlOrKey}`);
    }
    return Buffer.from(await response.arrayBuffer());
  } else {
    // Storage key - use the storage service
    const stream = await getObject(urlOrKey);
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }
}

export async function trackRegenerationProcessor(job: Job<TrackRegenerationJob>) {
  const { trackId, reason } = job.data;

  console.log(
    `Processing track regeneration job ${job.id} for track: ${trackId} (reason: ${reason})`
  );

  try {
    // Get the track with all its stems
    const track = await prisma.track.findUnique({
      where: { id: trackId },
      include: {
        stems: {
          orderBy: { index: "asc" },
        },
      },
    });

    if (!track) {
      throw new Error(`Track not found: ${trackId}`);
    }

    if (!track.isFork) {
      console.log(`Track ${trackId} is not a fork, skipping regeneration`);
      return;
    }

    console.log(`Found track with ${track.stems.length} stems`);

    // Check if we have enough stems to regenerate (at least 1)
    if (track.stems.length === 0) {
      console.log(`Track ${trackId} has no stems, cannot regenerate`);
      return;
    }

    // Download all stem audio files (prefer WAV, then FLAC, then MP3)
    const stemAudioData: Array<{ buffer: Buffer; name: string }> = [];

    for (const stem of track.stems) {
      let audioUrl: string | null = null;
      let audioBuffer: Buffer;

      // Priority: WAV > FLAC > MP3
      if (stem.wavUrl) {
        audioUrl = stem.wavUrl;
        console.log(`Using WAV for stem ${stem.name}`);
      } else if (stem.flacUrl) {
        audioUrl = stem.flacUrl;
        console.log(`Using FLAC for stem ${stem.name}`);
      } else if (stem.mp3Url) {
        // TODO: If there's no WAV/FLAC, it's a tracker module source, and the
        // WAVs for the track should be generated rather than using MP3 as a source
        audioUrl = stem.mp3Url;
        console.log(`Using MP3 for stem ${stem.name} (will convert to WAV)`);
      } else {
        throw new Error(
          `Stem ${stem.id} (${stem.name}) has no audio files available`
        );
      }

      // Download the audio file
      audioBuffer = await downloadAudioFile(audioUrl);

      // If it's not WAV, convert it to WAV for mixing
      const extension = getAudioExtension(audioUrl);
      if (extension !== "wav") {
        if (extension === "flac") {
          audioBuffer = await convertAudioToFormat(audioBuffer, "wav");
        } else if (extension === "mp3") {
          // For MP3, we need to use FFmpeg to convert to WAV
          audioBuffer = await convertMp3ToWav(audioBuffer);
        }
      }

      stemAudioData.push({
        buffer: audioBuffer,
        name: stem.name,
      });
    }

    console.log(
      `Downloaded and prepared ${stemAudioData.length} stems for mixing`
    );

    // Mix all stems into a full track
    const fullTrackWavBuffer = await mixStemsToFullTrack(stemAudioData);

    // Generate waveform data for the full track
    console.log("Generating waveform data for regenerated full track...");
    const waveformResult = await generateWaveformData(fullTrackWavBuffer);
    console.log("Full track waveform data generated");

    // Convert to MP3
    console.log("Converting regenerated full track to MP3...");
    const kbps = 320; // High quality for full track
    const mp3Buffer = await convertWAVToMP3(fullTrackWavBuffer, kbps);
    console.log("Full track MP3 conversion complete");

    // Convert to FLAC
    console.log("Converting regenerated full track to FLAC...");
    const flacBuffer = await convertAudioToFormat(fullTrackWavBuffer, "flac");
    console.log("Full track FLAC conversion complete");

    // Upload the new formats
    const trackName = track.title.replace(/[^a-zA-Z0-9._-]/g, "_");

    const [mp3Url, flacUrl] = await Promise.all([
      uploadAudioFile(mp3Buffer, `${trackName}_full`, "tracks/", "mp3"),
      uploadAudioFile(flacBuffer, `${trackName}_full`, "tracks/", "flac"),
    ]);

    console.log("All full track formats uploaded successfully");

    // The regenerated full track belongs to this track's owner, who is
    // refunded whatever they were charged for the previous full track
    // (nothing, if it was shared with the upstream track of a fork)
    const newSeconds = quotaSecondsFor(waveformResult.duration);

    // Update the track in the database with new files
    const prevFiles = await runTransactionWithRetry(prisma, async (tx) => {
      // Read the track's current full track charge and files with the row
      // locked, as they may have changed since the job started (e.g. a
      // charge passed on to it)
      const prev = await lockTrackCharge(tx, trackId);
      if (!prev) {
        throw new Error(`Track ${trackId} not found`);
      }
      const secondsChange = newSeconds - prev.fullTrackQuotaSeconds;

      await tx.track.update({
        where: { id: trackId },
        data: {
          fullTrackMp3Url: mp3Url,
          fullTrackWavUrl: null,
          fullTrackFlacUrl: flacUrl,
          isFlacSource: true,
          waveformData: waveformResult.peaks,
          duration: waveformResult.duration,
          fullTrackQuotaSeconds: newSeconds,
          mp3SizeBytes: mp3Buffer.length,
          wavSizeBytes: null,
          flacSizeBytes: flacBuffer.length,
          // Reset conversion status since we have new files
          wavConversionStatus: AudioFileConversionStatus.NOT_STARTED,
          flacConversionStatus: AudioFileConversionStatus.NOT_STARTED,
          wavCreatedAt: null,
          flacCreatedAt: new Date(),
          wavLastRequestedAt: null,
          flacLastRequestedAt: null,
        },
      });

      // If other tracks still use the previous full track audio, the one
      // that paid for it passes its charge on to one of them
      await transferReleasedCharges(tx, { fullTracks: [prev] });

      if (secondsChange !== 0) {
        await incrementTrackQuotaSeconds(tx, trackId, secondsChange);
        await updateUserStorage({ userId: track.userId, secondsChange }, tx);
      }

      return [
        prev.fullTrackWavUrl,
        prev.fullTrackMp3Url,
        prev.fullTrackFlacUrl,
      ];
    });

    // Delete the previous full track audio files, unless another track (e.g.
    // the upstream track of a fork, or a fork of this track) still uses them
    await deleteUnreferencedFiles(prevFiles);

    console.log(`Track regeneration completed for: ${trackId}`);

    return {
      trackId,
      mp3Url,
      flacUrl,
      mp3SizeBytes: mp3Buffer.length,
      flacSizeBytes: flacBuffer.length,
      duration: waveformResult.duration,
    };
  } catch (error) {
    console.error(`Error regenerating track ${trackId}:`, error);
    throw error;
  }
}

// Create worker
export const worker = new Worker(
  "track-regeneration",
  trackRegenerationProcessor,
  {
    connection: config.redis,
    concurrency: 1, // Process one track regeneration at a time to avoid conflicts
  }
);

// Setup monitoring
setupQueueMonitoring(trackRegenerationQueue, "Track Regeneration");

// Export queue function
export const queueTrackRegeneration = async (
  trackId: string,
  reason: "stem_updated" | "stem_deleted" | "stem_added"
) => {
  const job = await trackRegenerationQueue.add(
    "regenerate-track",
    {
      trackId,
      reason,
    },
    standardJobOptions
  );

  return job.id;
};

// Cleanup function for graceful shutdown
export async function cleanup(): Promise<void> {
  await worker.close();
}
