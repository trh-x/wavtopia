import { Job, Worker } from "bullmq";
import { convertWAVToMP3 } from "../mp3-converter";
import { generateWaveformData } from "../waveform";
import { convertAudioToFormat } from "../audio-file-converter";
import { deleteFile, getLocalFile, uploadFile } from "../storage";
import {
  updateUserStorage,
  deleteLocalFile,
  config,
  AudioFileConversionStatus,
  SourceFormat,
  Stem,
} from "@wavtopia/core-storage";
import {
  createQueue,
  prisma,
  setupQueueMonitoring,
  standardJobOptions,
  incrementTrackQuotaSeconds,
} from "./common";
import { queueTrackRegeneration } from "./track-regeneration-queue";

interface StemProcessingJob {
  stemId: string;
  stemFileUrl: string;
  stemFileName: string;
  trackId: string;
  userId: string;
  operation: "add_stem" | "replace_stem";
}

// Create queue
export const stemProcessingQueue =
  createQueue<StemProcessingJob>("stem-processing");

// Utility function to upload an MP3 file
// TODO: DRY this with duplicate functions in codebase
async function uploadMp3File(
  buffer: Buffer,
  filename: string,
  directory: string
): Promise<string> {
  return uploadFile(
    {
      buffer,
      originalname: `${filename.replace(/[^a-zA-Z0-9._-]/g, "_")}.mp3`,
      mimetype: "audio/mpeg",
      size: buffer.length,
    },
    directory
  );
}

// Utility function to upload a FLAC file
// TODO: DRY this with duplicate functions in codebase
async function uploadFlacFile(
  buffer: Buffer,
  filename: string,
  directory: string
): Promise<string> {
  return uploadFile(
    {
      buffer,
      originalname: `${filename.replace(/[^a-zA-Z0-9._-]/g, "_")}.flac`,
      mimetype: "audio/flac",
      size: buffer.length,
    },
    directory
  );
}

/**
 * Returns the URLs of a stem's audio files that aren't shared with the
 * corresponding stem of the upstream track (for forks), i.e. the files that
 * belong to this stem and were charged to its owner.
 */
export function getOwnedStemFiles(
  stem: Pick<Stem, "mp3Url" | "flacUrl" | "wavUrl">,
  upstreamStem?: Pick<Stem, "mp3Url" | "flacUrl" | "wavUrl">
): string[] {
  return [
    [stem.mp3Url, upstreamStem?.mp3Url],
    [stem.flacUrl, upstreamStem?.flacUrl],
    [stem.wavUrl, upstreamStem?.wavUrl],
  ]
    .filter(([url, upstreamUrl]) => url && url !== upstreamUrl)
    .map(([url]) => url as string);
}

export async function stemProcessingProcessor(job: Job<StemProcessingJob>) {
  const { stemId, stemFileUrl, stemFileName, trackId, userId, operation } =
    job.data;

  console.log(
    `Processing stem file ${job.id} for stem: ${stemId} (track: ${trackId})`
  );

  // Retrieve the current state of the stem, in order to delete its previous
  // audio files after it has been updated
  const prevStem = await prisma.stem.findUnique({
    where: { id: stemId },
    include: {
      track: {
        select: {
          id: true,
          forkedFromId: true,
        },
      },
    },
  });

  if (!prevStem || prevStem.track.id !== trackId) {
    throw new Error(`Stem ${stemId} not found on track ${trackId}`);
  }

  const uploadedFiles: string[] = [];

  try {
    // Get the stem file
    console.log(`Attempting to read stem file from: ${stemFileUrl}`);
    const stemFile = await getLocalFile(stemFileUrl);

    // Detect file format and convert to WAV for waveform generation
    // or FLAC for storage as needed
    let wavBuffer: Buffer;
    let flacBuffer: Buffer;
    const fileExtension = stemFileName.toLowerCase().split(".").pop();

    console.log(`Processing ${fileExtension} file for stem: ${stemId}`);

    if (fileExtension === "wav") {
      wavBuffer = stemFile.buffer;
      flacBuffer = await convertAudioToFormat(stemFile.buffer, "flac");
    } else if (fileExtension === "flac") {
      flacBuffer = stemFile.buffer;
      wavBuffer = await convertAudioToFormat(stemFile.buffer, "wav");
    } else {
      throw new Error(`Unsupported file format: ${fileExtension}`);
    }

    // Generate waveform data from WAV buffer
    console.log(`Generating waveform data for stem: ${stemId}`);
    const waveformResult = await generateWaveformData(wavBuffer);
    console.log(`Waveform data generated for stem: ${stemId}`);

    // TODO: Check if the stem will take the user over their quota, bail out if so

    // Convert to MP3 from WAV buffer
    console.log(`Converting stem to MP3: ${stemId}`);
    const kbps = 192; // TODO: Make this configurable
    const mp3Buffer = await convertWAVToMP3(wavBuffer, kbps);
    console.log(`MP3 conversion complete for stem: ${stemId}`);

    // Upload MP3 file
    const stemName = stemFileName.replace(/\.[^/.]+$/, ""); // Remove extension
    const sanitizedName = stemName.replace(/[^a-zA-Z0-9._-]/g, "_");
    const mp3Url = await uploadMp3File(mp3Buffer, sanitizedName, "stems/");
    uploadedFiles.push(mp3Url);
    console.log(`MP3 uploaded for stem: ${stemId}`);

    // Upload FLAC file
    const flacUrl = await uploadFlacFile(flacBuffer, sanitizedName, "stems/");
    uploadedFiles.push(flacUrl);
    console.log(`FLAC uploaded for stem: ${stemId}`);

    // Find which of the previous files belonged to this stem (rather than
    // being shared with the upstream track of a fork)
    let upstreamStem: Stem | undefined;
    if (prevStem.track.forkedFromId) {
      const upstreamTrack = await prisma.track.findUnique({
        where: { id: prevStem.track.forkedFromId },
        include: { stems: true },
      });
      upstreamStem = upstreamTrack?.stems.find(
        (s) => s.index === prevStem.index
      );
    }
    const prevOwnedFiles = getOwnedStemFiles(prevStem, upstreamStem);

    // The user is charged for the new audio, and refunded for the previous
    // audio only if it was theirs (shared upstream audio was never charged).
    // Quota is charged in whole seconds to match the track's totalQuotaSeconds.
    const newSeconds = Math.ceil(waveformResult.duration);
    const prevSeconds =
      operation === "replace_stem" && prevOwnedFiles.length > 0
        ? Math.ceil(prevStem.duration ?? 0)
        : 0;
    const secondsChange = newSeconds - prevSeconds;

    // Update the stem, the track's quota and the user's storage together
    const notification = await prisma.$transaction(async (tx) => {
      await tx.stem.update({
        where: { id: stemId },
        data: {
          mp3Url,
          wavSizeBytes: null,
          mp3SizeBytes: mp3Buffer.length,
          flacSizeBytes: flacBuffer.length,
          waveformData: waveformResult.peaks,
          duration: waveformResult.duration,
          isFlacSource: true,
          wavUrl: null,
          flacUrl,
          // Reset conversion status and timestamps when file is processed
          wavConversionStatus: AudioFileConversionStatus.NOT_STARTED,
          flacConversionStatus: AudioFileConversionStatus.NOT_STARTED,
          wavCreatedAt: null,
          flacCreatedAt: new Date(),
          wavLastRequestedAt: null,
          flacLastRequestedAt: null,
        },
      });

      if (secondsChange === 0) {
        return undefined;
      }

      await incrementTrackQuotaSeconds(tx, trackId, secondsChange);

      const result = await updateUserStorage({ userId, secondsChange }, tx);
      return result.notification;
    });

    console.log(`Database update completed for stem: ${stemId}`);

    if (notification) {
      console.warn(
        `User ${userId} has exceeded their storage quota. Quota warning: ${notification.message}`
      );
    }

    // TODO: DRY this with /:id/stem/:stemId route handler, fullTrackReplacementProcessor
    // Delete the stem's previous files, but only if they are not referenced by the upstream stem
    for (const prevUrl of prevOwnedFiles) {
      try {
        await deleteFile(prevUrl);
      } catch (error) {
        console.error(
          `Error deleting previous stem audio file ${prevUrl} for stem ${stemId}:`,
          error
        );
      }
    }

    // Delete the local file only after successful processing
    try {
      await deleteLocalFile(stemFileUrl);
      console.log(`Local file deleted for stem: ${stemId}`);
    } catch (deleteError) {
      console.warn(
        `Failed to delete local file for stem ${stemId}, but processing was successful:`,
        deleteError
      );
    }

    console.log(`Stem processing completed for: ${stemId}`);

    // Queue track regeneration to regenerate the track with the new stem
    const jobId = await queueTrackRegeneration(
      trackId,
      operation === "add_stem" ? "stem_added" : "stem_updated"
    );

    return {
      stemId,
      mp3Url,
      mp3SizeBytes: mp3Buffer.length,
      duration: waveformResult.duration,
      trackRegenerationJobId: jobId,
    };
  } catch (error) {
    console.error(`Error processing stem ${stemId}:`, error);

    // Remove anything uploaded by this attempt. The local file is kept so
    // that the job can be retried.
    for (const url of uploadedFiles) {
      try {
        await deleteFile(url);
      } catch (cleanupError) {
        console.error(`Failed to delete uploaded file ${url}:`, cleanupError);
      }
    }

    throw error;
  }
}

// Create worker
export const worker = new Worker("stem-processing", stemProcessingProcessor, {
  connection: config.redis,
  concurrency: 2, // Process up to 2 stems concurrently
});

// Setup monitoring
setupQueueMonitoring(stemProcessingQueue, "Stem Processing");

// Export queue function
export const queueStemProcessing = async (
  stemId: string,
  stemFileUrl: string,
  stemFileName: string,
  trackId: string,
  userId: string,
  operation: "add_stem" | "replace_stem"
) => {
  const job = await stemProcessingQueue.add(
    "process-stem",
    {
      stemId,
      stemFileUrl,
      stemFileName,
      trackId,
      userId,
      operation,
    },
    standardJobOptions
  );

  return job.id;
};

// Cleanup function for graceful shutdown
export async function cleanup(): Promise<void> {
  await worker.close();
}
