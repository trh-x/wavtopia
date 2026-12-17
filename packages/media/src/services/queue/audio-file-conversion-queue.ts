import { Job, Worker } from "bullmq";
import {
  channelFromStemName,
  convertModuleChannelToWAV,
  convertModuleToWAV,
  isModuleFormat,
} from "../module-converter";
import { convertAudioToFormat } from "../audio-file-converter";
import {
  AudioFileConversionStatus,
  StorageFile,
  config,
} from "@wavtopia/core-storage";
import { deleteFile, uploadFile, getObject } from "../storage";
import {
  createQueue,
  prisma,
  setupQueueMonitoring,
  standardJobOptions,
} from "./common";

interface AudioFileConversionJob {
  trackId: string;
  type: "full" | "stem";
  stemId?: string;
  format: "wav" | "flac";
}

// Create queue
export const audioFileConversionQueue = createQueue<AudioFileConversionJob>(
  "audio-file-conversion"
);

// Set up monitoring
setupQueueMonitoring(audioFileConversionQueue, "Audio file conversion");

// Utility function to download and buffer a file from storage
async function downloadFileToBuffer(fileUrl: string): Promise<Buffer> {
  const stream = await getObject(fileUrl);
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

// Utility function to upload an audio file
async function uploadAudioFile(
  buffer: Buffer,
  filename: string,
  directory: string,
  format: "wav" | "flac"
): Promise<string> {
  return uploadFile(
    {
      buffer,
      originalname: `${filename.replace(/[^a-zA-Z0-9._-]/g, "_")}.${format}`,
      mimetype: `audio/${format}`,
    } as StorageFile,
    directory
  );
}

/**
 * The job ID for a conversion, so that the same conversion can't be queued
 * more than once at a time.
 */
export function getAudioFileConversionJobId({
  trackId,
  type,
  format,
  stemId,
}: AudioFileConversionJob): string {
  return ["convert", type, trackId, stemId ?? "full", format].join(":");
}

// Utility function to update audio file conversion status.
// If audioFileSizeBytes is provided, it will be stored with the track or stem,
// but it won't be included in the user's storage usage.
// If sourceMp3Url is provided, throws without changing anything unless the track
// or stem still has that MP3. New audio always comes with a new MP3, so this
// keeps a conversion of the previous audio from replacing it.
async function updateAudioFileConversionStatus(
  type: "full" | "stem",
  id: string,
  status: AudioFileConversionStatus,
  format: "wav" | "flac",
  {
    sourceMp3Url,
    audioFileUrl,
    audioFileSizeBytes,
  }: {
    sourceMp3Url?: string | null;
    audioFileUrl?: string;
    audioFileSizeBytes?: number;
  } = {}
): Promise<void> {
  const conversionStatusProperty =
    format === "wav" ? "wavConversionStatus" : "flacConversionStatus";
  const createdAtProperty = format === "wav" ? "wavCreatedAt" : "flacCreatedAt";
  const lastRequestedAtProperty =
    format === "wav" ? "wavLastRequestedAt" : "flacLastRequestedAt";

  const now = new Date();
  let updated: { count: number };

  if (type === "full") {
    const audioFileUrlProperty =
      format === "wav" ? "fullTrackWavUrl" : "fullTrackFlacUrl";
    const audioFileSizeBytesProperty =
      format === "wav" ? "wavSizeBytes" : "flacSizeBytes";

    updated = await prisma.track.updateMany({
      where: {
        id,
        ...(sourceMp3Url !== undefined && { fullTrackMp3Url: sourceMp3Url }),
      },
      data: {
        [conversionStatusProperty]: status,
        ...(audioFileUrl && { [audioFileUrlProperty]: audioFileUrl }),
        ...(audioFileSizeBytes !== undefined && {
          [audioFileSizeBytesProperty]: audioFileSizeBytes,
        }),
        ...(status === AudioFileConversionStatus.COMPLETED && {
          [createdAtProperty]: now,
          // Initialize last requested at to now for efficiency, so we don't
          // have to check the creation date of the file as well when cleaning up
          // old files.
          [lastRequestedAtProperty]: now,
        }),
      },
    });
  } else {
    const audioFileUrlProperty = format === "wav" ? "wavUrl" : "flacUrl";
    const audioFileSizeBytesProperty =
      format === "wav" ? "wavSizeBytes" : "flacSizeBytes";

    updated = await prisma.stem.updateMany({
      where: {
        id,
        ...(sourceMp3Url !== undefined && { mp3Url: sourceMp3Url }),
      },
      data: {
        [conversionStatusProperty]: status,
        ...(audioFileUrl && { [audioFileUrlProperty]: audioFileUrl }),
        ...(audioFileSizeBytes !== undefined && {
          [audioFileSizeBytesProperty]: audioFileSizeBytes,
        }),
        ...(status === AudioFileConversionStatus.COMPLETED && {
          [createdAtProperty]: now,
          [lastRequestedAtProperty]: now, // As above
        }),
      },
    });
  }

  if (updated.count === 0) {
    throw new Error(
      `The ${type === "full" ? "track" : "stem"} ${id} was deleted or its audio was replaced during the conversion`
    );
  }
}

// When converting audio files, the file sizes are stored but not included in the user's quota'd storage.
// Otherwise it would be hard for users to understand how much space they are using as the converted files are temporary.
export async function audioFileConversionProcessor(
  job: Job<AudioFileConversionJob>
) {
  const { trackId, type, stemId, format } = job.data;

  console.log(
    `Processing ${format} conversion job ${job.id} for ${
      stemId ? `stem ${stemId}` : `track ${trackId}`
    }`
  );

  // A file this attempt has uploaded but not yet saved
  let uploadedUrl: string | undefined;

  try {
    // Get the track
    const track = await prisma.track.findUnique({
      where: { id: trackId },
      include: { stems: true },
    });

    if (!track) {
      throw new Error(`Track not found: ${trackId}`);
    }

    // Nothing to do if the file is already there. It may be the source (a FLAC
    // of uploaded audio), so it must never be replaced by a conversion.
    const existing =
      type === "full"
        ? format === "wav"
          ? track.fullTrackWavUrl
          : track.fullTrackFlacUrl
        : track.stems.find((s) => s.id === stemId)?.[
            format === "wav" ? "wavUrl" : "flacUrl"
          ];
    if (existing) {
      await updateAudioFileConversionStatus(
        type,
        type === "full" ? trackId : stemId!,
        AudioFileConversionStatus.COMPLETED,
        format
      );
      return;
    }

    if (type === "full") {
      const sourceMp3Url = track.fullTrackMp3Url;
      const sourceUrlProperty =
        format === "wav" ? "fullTrackFlacUrl" : "fullTrackWavUrl";

      if (
        !(
          track[sourceUrlProperty] ||
          (isModuleFormat(track.originalFormat) && track.originalUrl)
        )
      ) {
        const sourceFormat = format === "wav" ? "FLAC" : "WAV";
        throw new Error(
          `Track ${trackId} has no ${sourceFormat} or original source ${track.originalFormat} file URL`
        );
      }

      // Update conversion status to IN_PROGRESS for full track conversion
      await updateAudioFileConversionStatus(
        "full",
        trackId,
        AudioFileConversionStatus.IN_PROGRESS,
        format,
        { sourceMp3Url }
      );

      const audioBuffer = await convertToFormat(
        track,
        track[sourceUrlProperty],
        format
      );

      // Upload WAV file
      const audioFileUrl = await uploadAudioFile(
        audioBuffer,
        `${track.title}_full`,
        "tracks/",
        format
      );
      uploadedUrl = audioFileUrl;

      // Update track with WAV URL and status
      await updateAudioFileConversionStatus(
        "full",
        trackId,
        AudioFileConversionStatus.COMPLETED,
        format,
        {
          sourceMp3Url,
          audioFileUrl,
          audioFileSizeBytes: audioBuffer.length,
        }
      );
      uploadedUrl = undefined;
    } else {
      if (!stemId) {
        throw new Error("A stem ID is required for stem conversions");
      }
      const stem = track.stems.find((s) => s.id === stemId);
      if (!stem) {
        throw new Error(`Stem ${stemId} not found`);
      }
      const sourceMp3Url = stem.mp3Url;

      const sourceUrlProperty = format === "wav" ? "flacUrl" : "wavUrl";

      if (
        !(
          stem[sourceUrlProperty] ||
          (isModuleFormat(track.originalFormat) && track.originalUrl)
        )
      ) {
        const sourceFormat = format === "wav" ? "FLAC" : "WAV";
        throw new Error(
          `Stem ${stemId} has no ${sourceFormat} or full track original source ${track.originalFormat} file URL`
        );
      }

      // Update conversion status to IN_PROGRESS for stem conversion
      await updateAudioFileConversionStatus(
        "stem",
        stemId,
        AudioFileConversionStatus.IN_PROGRESS,
        format,
        { sourceMp3Url }
      );

      const audioBuffer = await convertToFormat(
        track,
        stem[sourceUrlProperty],
        format,
        stem
      );

      // Upload WAV file
      const wavUrl = await uploadAudioFile(
        audioBuffer,
        `${track.title}_${stem.name}`,
        "stems/",
        format
      );
      uploadedUrl = wavUrl;

      // Update stem with WAV URL and status
      await updateAudioFileConversionStatus(
        "stem",
        stemId,
        AudioFileConversionStatus.COMPLETED,
        format,
        {
          sourceMp3Url,
          audioFileUrl: wavUrl,
          audioFileSizeBytes: audioBuffer.length,
        }
      );
      uploadedUrl = undefined;
    }

    console.log(
      `${format.toUpperCase()} conversion completed for ${
        stemId ? `stem ${stemId}` : `track ${trackId}`
      }`
    );
  } catch (error) {
    console.error(
      `Error processing ${format.toUpperCase()} conversion job ${job.id}:`,
      error
    );

    if (uploadedUrl) {
      try {
        await deleteFile(uploadedUrl);
      } catch (cleanupError) {
        console.error(`Failed to delete ${uploadedUrl}:`, cleanupError);
      }
    }

    // Only mark the conversion as failed once there are no retries left;
    // until then it is still in progress.
    const isFinalAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
    if (isFinalAttempt) {
      try {
        if (type === "full") {
          await updateAudioFileConversionStatus(
            "full",
            trackId,
            AudioFileConversionStatus.FAILED,
            format
          );
        } else if (stemId) {
          await updateAudioFileConversionStatus(
            "stem",
            stemId,
            AudioFileConversionStatus.FAILED,
            format
          );
        }
      } catch (statusError) {
        // Don't hide the original error
        console.error("Failed to mark conversion as failed:", statusError);
      }
    }

    throw error;
  }
}

// Process audio file conversion jobs
export const worker = new Worker<AudioFileConversionJob>(
  "audio-file-conversion",
  audioFileConversionProcessor,
  {
    connection: config.redis,
  }
);

// Cleanup function for graceful shutdown
export async function cleanup(): Promise<void> {
  await worker.close();
}

// Add audio file conversion job to queue
export const queueAudioFileConversion = async (
  trackId: string,
  type: "full" | "stem",
  format: "wav" | "flac",
  stemId?: string
) => {
  const data: AudioFileConversionJob = { trackId, type, format, stemId };
  // A deterministic job ID means a conversion that's already queued (or
  // retrying) isn't queued again. Jobs are removed when they finish so the
  // conversion can be requested again later.
  const job = await audioFileConversionQueue.add("convert-audio-file", data, {
    ...standardJobOptions,
    jobId: getAudioFileConversionJobId(data),
    removeOnComplete: true,
    removeOnFail: true,
  });

  return job.id;
};

type ModuleStem = {
  name: string;
  channel: number | null;
  mp3Url: string | null;
  isFlacSource: boolean;
};

/**
 * The module channel a stem plays. Throws rather than guess, as a wrong answer
 * would be another instrument's audio.
 *
 * A stem rendered before channels were recorded was named after its channel.
 * Stems can be renamed in forks, but the stem's MP3 file, which a fork shares,
 * still has the name it was given ("<title>_Track_05.mp3"). Failing that, use
 * the name of a stem with the same MP3 in a track that isn't a fork.
 */
async function getModuleChannel(
  stem: ModuleStem,
  track: { isFork: boolean }
): Promise<number> {
  if (stem.channel !== null) return stem.channel;

  const unknown = new Error(
    `Can't tell which module channel stem "${stem.name}" plays`
  );
  if (!track.isFork) {
    const channel = channelFromStemName(stem.name);
    if (channel === null) throw unknown;
    return channel;
  }

  if (!stem.mp3Url) throw unknown;
  const sharing = await prisma.stem.findMany({
    where: { mp3Url: stem.mp3Url },
    select: {
      name: true,
      channel: true,
      isFlacSource: true,
      track: { select: { isFork: true } },
    },
  });
  // Forks made before isFlacSource was copied to them don't have it set
  if (sharing.some((other) => other.isFlacSource)) {
    throw new Error(`Stem "${stem.name}" is uploaded audio, not a module channel`);
  }
  const fileName = /_Track_(\d+)\.mp3$/.exec(stem.mp3Url);
  if (fileName) return Number(fileName[1]) - 1;

  const original = sharing.find((other) => !other.track.isFork);
  const channel =
    original && (original.channel ?? channelFromStemName(original.name));
  if (channel === null || channel === undefined) throw unknown;
  return channel;
}

// Utility function to convert to WAV from either FLAC or module source
export async function convertToFormat(
  track: {
    originalUrl: string | null;
    originalFormat: string | null;
    fullTrackFlacUrl: string | null;
    fullTrackWavUrl: string | null;
    fullTrackMp3Url: string | null;
    isFork: boolean;
    isFlacSource: boolean;
  },
  sourceUrl: string | null,
  format: "flac" | "wav",
  stem?: ModuleStem
): Promise<Buffer> {
  const sourceFormat = format === "wav" ? "flac" : "wav";
  // Try source path first
  if (sourceUrl) {
    console.log(
      `${sourceFormat} file found, converting from ${sourceFormat} to ${format}`
    );
    const sourceBuffer = await downloadFileToBuffer(sourceUrl);
    return convertAudioToFormat(sourceBuffer, format);
  } else if ((stem ?? track).isFlacSource) {
    // Its audio was uploaded or mixed, so the module would be the wrong audio
    throw new Error("The source FLAC file is missing");
  } else if (isModuleFormat(track.originalFormat) && track.originalUrl) {
    console.log(
      `No ${sourceFormat} file found, converting from ${track.originalFormat} to ${format}`
    );
    const sourceBuffer = await downloadFileToBuffer(track.originalUrl);

    let wavBuffer: Buffer;
    if (stem) {
      const channel = await getModuleChannel(stem, track);
      wavBuffer = await convertModuleChannelToWAV(sourceBuffer, channel);
    } else {
      // A fork made before isFlacSource was copied to it doesn't have it set
      const uploaded =
        track.isFork && track.fullTrackMp3Url
          ? await prisma.track.findFirst({
              where: { fullTrackMp3Url: track.fullTrackMp3Url, isFlacSource: true },
              select: { id: true },
            })
          : null;
      if (uploaded) {
        throw new Error("The full track is uploaded audio, not the module's");
      }
      wavBuffer = (await convertModuleToWAV(sourceBuffer)).fullTrackWavBuffer;
    }

    return convertAudioToFormat(wavBuffer, format);
  }

  throw new Error(
    `No valid source found for ${format.toUpperCase()} conversion`
  );
}
