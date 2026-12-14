import { Job, Worker } from "bullmq";
import { convertModuleToWAV } from "../module-converter";
import { processFullTrack, processStem } from "../track-audio";
import {
  Prisma,
  config,
  deleteLocalFile,
  updateUserStorage,
} from "@wavtopia/core-storage";
import { uploadFile, deleteFile, getLocalFile } from "../../services/storage";
import {
  createQueue,
  prisma,
  setupQueueMonitoring,
  standardJobOptions,
  calculateTotalQuotaSeconds,
  quotaSecondsFor,
} from "./common";

interface TrackConversionJob {
  trackId: string;
}

// Create queue
export const trackConversionQueue =
  createQueue<TrackConversionJob>("audio-conversion");

// Set up monitoring
setupQueueMonitoring(trackConversionQueue, "Conversion");

// Utility function to clean up uploaded files
async function cleanupUploadedFiles(
  files: (string | undefined)[]
): Promise<void> {
  console.log("Cleaning up uploaded files...");
  try {
    await Promise.all(
      files.filter((f): f is string => !!f).map((file) => deleteFile(file))
    );
    console.log("Cleanup completed");
  } catch (cleanupError) {
    console.error("Error during cleanup:", cleanupError);
  }
}

// Utility function to check for disk space error
function isDiskSpaceError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "53100"
  );
}

export async function trackConversionProcessor(job: Job<TrackConversionJob>) {
  console.log(
    `Processing conversion job ${job.id} for track: ${job.data.trackId}`
  );

  const { trackId } = job.data;

  // First check if track exists
  const track = await prisma.track.findUnique({
    where: { id: trackId },
  });

  if (!track) {
    throw new Error(`Track not found: ${trackId}`);
  }

  if (!track.originalUrl) {
    throw new Error(`Track ${trackId} has no original file URL`);
  }

  const user = await prisma.user.findUnique({
    where: { id: track.userId },
  });

  if (!user) {
    throw new Error(`User not found: ${track.userId}`);
  }

  // Note: the local upload files are only deleted once the track has been
  // updated, so that the job can be retried if any step fails.
  const localFiles = [track.originalUrl, track.coverArt].filter(
    (url): url is string => !!url
  );
  const uploadedFiles: (string | undefined)[] = [];

  try {
    const originalFile = await getLocalFile(track.originalUrl);
    // TODO: Retain the original file name from the point of upload
    const originalName = track.title.replace(/[^a-zA-Z0-9._-]/g, "_");

    // Upload original file
    console.log("Uploading original file...");
    const originalUrl = await uploadFile(originalFile, "originals/");
    uploadedFiles.push(originalUrl);
    console.log("Original file uploaded:", originalUrl);

    // Upload cover art if provided
    let coverArtUrl: string | undefined;
    if (track.coverArt) {
      const coverArtFile = await getLocalFile(track.coverArt);
      console.log("Uploading cover art...");
      coverArtUrl = await uploadFile(coverArtFile, "covers/");
      uploadedFiles.push(coverArtUrl);
      console.log("Cover art uploaded:", coverArtUrl);
    }

    if (user.isOverQuota) {
      console.warn(
        `User ${track.userId} has exceeded their storage quota. The track will not be converted. The original file and cover art have been uploaded.`
      );

      await prisma.track.update({
        where: { id: trackId },
        data: {
          originalUrl,
          coverArt: coverArtUrl,
        },
      });

      await deleteLocalFiles(localFiles);
      return;
    }

    // Convert module to WAV
    console.log("Converting module to WAV...");
    const { fullTrackWavBuffer, stems, checkpoints, renderEngine } =
      await convertModuleToWAV(originalFile.buffer);
    console.log("Module conversion complete. Stems:", stems.length);

    const {
      mp3Url: fullTrackMp3Url,
      mp3SizeBytes,
      waveformData,
      duration,
    } = await processFullTrack(fullTrackWavBuffer, originalName);
    uploadedFiles.push(fullTrackMp3Url);

    // Convert and upload stem files
    console.log("Processing stems...");
    const stemUploads = await Promise.all(
      stems.map(async (stem, index) => {
        const upload = await processStem(stem, originalName, index, stems.length);
        uploadedFiles.push(upload.mp3Url);
        return upload;
      })
    );

    const totalQuotaSeconds = calculateTotalQuotaSeconds(
      duration,
      stemUploads.map((stem) => stem.duration)
    );

    // Update database record
    console.log("Updating database record...");
    // Update track and update storage usage in a transaction
    await prisma.$transaction(async (tx) => {
      const trk = await tx.track.update({
        where: { id: trackId },
        data: {
          originalUrl,
          fullTrackMp3Url,
          waveformData,
          duration,
          renderEngine,
          seekCheckpoints: checkpoints as unknown as Prisma.InputJsonValue,
          coverArt: coverArtUrl,
          mp3SizeBytes,
          totalQuotaSeconds,
          fullTrackQuotaSeconds: quotaSecondsFor(duration),
          stems: {
            create: stemUploads.map((stem) => ({
              ...stem,
              quotaSeconds: quotaSecondsFor(stem.duration),
            })),
          },
        },
      });

      console.log("Track updated successfully:", trk.id);

      // Update storage usage and get quota warning
      const { notification } = await updateUserStorage(
        {
          secondsChange: totalQuotaSeconds,
          userId: trk.userId,
        },
        tx
      );

      if (notification) {
        console.warn(
          `User ${trk.userId} has exceeded their storage quota. Quota warning: ${notification.message}`
        );
      }
    });

    // The track now references the uploaded files
    await deleteLocalFiles(localFiles);
  } catch (error) {
    console.error(`Error processing job ${job.id}:`, error);

    // Remove anything uploaded by this attempt. The local files are kept so
    // that the job can be retried.
    await cleanupUploadedFiles(uploadedFiles);

    if (isDiskSpaceError(error)) {
      console.error("Insufficient storage space.");
    }
    throw error;
  }
}

async function deleteLocalFiles(urls: string[]): Promise<void> {
  for (const url of urls) {
    try {
      await deleteLocalFile(url);
    } catch (error) {
      console.error(`Failed to delete local file ${url}:`, error);
    }
  }
}


// Process track conversion jobs
export const worker = new Worker<TrackConversionJob>(
  "audio-conversion",
  trackConversionProcessor,
  {
    connection: config.redis,
  }
);

// Cleanup function for graceful shutdown
export async function cleanup(): Promise<void> {
  await worker.close();
}

// Add job to queue
export const queueTrackConversion = async (trackId: string) => {
  const job = await trackConversionQueue.add(
    "convert-track",
    { trackId },
    standardJobOptions
  );

  return job.id;
};
