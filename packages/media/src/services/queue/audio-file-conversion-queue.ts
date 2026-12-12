import { Job, Worker } from "bullmq";
import { convertModuleToWAV } from "../module-converter";
import { convertAudioToFormat } from "../audio-file-converter";
import {
  AudioFileConversionStatus,
  SourceFormat,
  StorageFile,
  config,
} from "@wavtopia/core-storage";
import { uploadFile, getObject } from "../storage";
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

const MODULE_FORMATS: ReadonlySet<string> = new Set([
  SourceFormat.XM,
  SourceFormat.IT,
  SourceFormat.S3M,
  SourceFormat.MOD,
]);

export function isModuleFormat(format: string | null | undefined): boolean {
  return !!format && MODULE_FORMATS.has(format);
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
async function updateAudioFileConversionStatus(
  type: "full" | "stem",
  id: string,
  status: AudioFileConversionStatus,
  format: "wav" | "flac",
  audioFileUrl?: string,
  audioFileSizeBytes?: number
): Promise<void> {
  const conversionStatusProperty =
    format === "wav" ? "wavConversionStatus" : "flacConversionStatus";
  const createdAtProperty = format === "wav" ? "wavCreatedAt" : "flacCreatedAt";
  const lastRequestedAtProperty =
    format === "wav" ? "wavLastRequestedAt" : "flacLastRequestedAt";

  const now = new Date();

  if (type === "full") {
    const audioFileUrlProperty =
      format === "wav" ? "fullTrackWavUrl" : "fullTrackFlacUrl";
    const audioFileSizeBytesProperty =
      format === "wav" ? "wavSizeBytes" : "flacSizeBytes";

    await prisma.track.update({
      where: { id },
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

    await prisma.stem.update({
      where: { id },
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

  try {
    // Get the track
    const track = await prisma.track.findUnique({
      where: { id: trackId },
      include: { stems: true },
    });

    if (!track) {
      throw new Error(`Track not found: ${trackId}`);
    }

    if (type === "full") {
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
        format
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

      // Update track with WAV URL and status
      await updateAudioFileConversionStatus(
        "full",
        trackId,
        AudioFileConversionStatus.COMPLETED,
        format,
        audioFileUrl,
        audioBuffer.length
      );
    } else {
      if (!stemId) {
        throw new Error("A stem ID is required for stem conversions");
      }
      const stem = track.stems.find((s) => s.id === stemId);
      if (!stem) {
        throw new Error(`Stem ${stemId} not found`);
      }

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
        format
      );

      const audioBuffer = await convertToFormat(
        track,
        stem[sourceUrlProperty],
        format,
        stem.index
      );

      // Upload WAV file
      const wavUrl = await uploadAudioFile(
        audioBuffer,
        `${track.title}_${stem.name}`,
        "stems/",
        format
      );

      // Update stem with WAV URL and status
      await updateAudioFileConversionStatus(
        "stem",
        stemId,
        AudioFileConversionStatus.COMPLETED,
        format,
        wavUrl,
        audioBuffer.length
      );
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

// Utility function to convert to WAV from either FLAC or module source
export async function convertToFormat(
  track: {
    originalUrl: string | null;
    originalFormat: string | null;
    fullTrackFlacUrl: string | null;
    fullTrackWavUrl: string | null;
  },
  sourceUrl: string | null,
  format: "flac" | "wav",
  stemIndex?: number
): Promise<Buffer> {
  const sourceFormat = format === "wav" ? "flac" : "wav";
  // Try source path first
  if (sourceUrl) {
    console.log(
      `${sourceFormat} file found, converting from ${sourceFormat} to ${format}`
    );
    const sourceBuffer = await downloadFileToBuffer(sourceUrl);
    return convertAudioToFormat(sourceBuffer, format);
  } else if (isModuleFormat(track.originalFormat) && track.originalUrl) {
    console.log(
      `No ${sourceFormat} file found, converting from ${track.originalFormat} to ${format}`
    );
    const sourceBuffer = await downloadFileToBuffer(track.originalUrl);

    const converted = await convertModuleToWAV(
      sourceBuffer,
      track.originalFormat as SourceFormat
    );

    let wavBuffer: Buffer;
    if (typeof stemIndex === "number") {
      // TODO: We might want to retain all stems, seeing as the user has
      // expressed an interest in this track.
      // An alternative could be to check for other queued jobs for this track
      // and merge them with the current job.
      const { stems } = converted;
      if (!stems[stemIndex]) {
        throw new Error(
          `Could not find matching WAV stem at index ${stemIndex}`
        );
      }
      wavBuffer = stems[stemIndex].buffer;
    } else {
      wavBuffer = converted.fullTrackWavBuffer;
    }

    return convertAudioToFormat(wavBuffer, format);
  }

  throw new Error(
    `No valid source found for ${format.toUpperCase()} conversion`
  );
}
