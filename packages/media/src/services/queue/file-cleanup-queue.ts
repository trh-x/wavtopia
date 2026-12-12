import { Job, Worker } from "bullmq";
import { Prisma, SourceFormat, config } from "@wavtopia/core-storage";
import { retryableDeleteFile } from "../storage/deletion";
import { isFileReferencedElsewhere } from "../storage/references";
import {
  createQueue,
  prisma,
  setupQueueMonitoring,
  standardJobOptions,
} from "./common";

// Create queue
export const fileCleanupQueue = createQueue("file-cleanup");

// Set up monitoring
setupQueueMonitoring(fileCleanupQueue, "File Cleanup");

type CleanupTimeframe = {
  value: number;
  unit: "days" | "hours" | "minutes" | "seconds";
};

interface FileCleanupJob {
  type: "scheduled-cleanup";
  timeframe?: CleanupTimeframe;
  // The threshold of the run this batch belongs to, so that every batch of a
  // run uses the same threshold (ISO date)
  thresholdDate?: string;
  // Tracks are processed in id order; continue after this track
  afterTrackId?: string;
}

type CleanupFileType = "track-wav" | "track-flac" | "stem-wav" | "stem-flac";

interface CleanupFailure {
  fileUrl: string;
  error: Error;
  type: CleanupFileType;
  entityId: string;
}

interface DeletionOperation {
  fileUrl: string;
  type: CleanupFileType;
  entityId: string;
  clearReference: () => Promise<unknown>;
}

export const CLEANUP_BATCH_SIZE = 50;

const UNIT_MS: Record<CleanupTimeframe["unit"], number> = {
  days: 24 * 60 * 60 * 1000,
  hours: 60 * 60 * 1000,
  minutes: 60 * 1000,
  seconds: 1000,
};

const DEFAULT_TIMEFRAME: CleanupTimeframe = { value: 7, unit: "days" };

/**
 * Returns the date before which unrequested files are cleaned up. Uses
 * elapsed time, so it isn't affected by DST changes.
 */
export function getThresholdDate(
  timeframe: CleanupTimeframe = DEFAULT_TIMEFRAME,
  now: number = Date.now()
): Date {
  return new Date(now - timeframe.value * UNIT_MS[timeframe.unit]);
}

function buildDeletionOperations(
  track: Prisma.TrackGetPayload<{ include: { stems: true } }>,
  thresholdDate: Date
): DeletionOperation[] {
  const deletionOps: DeletionOperation[] = [];

  // Add track WAV deletion if needed
  if (
    track.fullTrackWavUrl &&
    track.wavLastRequestedAt &&
    track.wavLastRequestedAt < thresholdDate
  ) {
    deletionOps.push({
      fileUrl: track.fullTrackWavUrl,
      type: "track-wav",
      entityId: track.id,
      clearReference: () =>
        prisma.track.update({
          where: { id: track.id },
          data: {
            fullTrackWavUrl: null,
            wavLastRequestedAt: null,
            wavCreatedAt: null,
            wavSizeBytes: null,
          },
        }),
    });
  }

  // Add track FLAC deletion if needed. A FLAC that is the track's source
  // (e.g. a regenerated or replaced full track) must never be cleaned up.
  if (
    !track.isFlacSource &&
    track.fullTrackFlacUrl &&
    track.flacLastRequestedAt &&
    track.flacLastRequestedAt < thresholdDate
  ) {
    deletionOps.push({
      fileUrl: track.fullTrackFlacUrl,
      type: "track-flac",
      entityId: track.id,
      clearReference: () =>
        prisma.track.update({
          where: { id: track.id },
          data: {
            fullTrackFlacUrl: null,
            flacLastRequestedAt: null,
            flacCreatedAt: null,
            flacSizeBytes: null,
          },
        }),
    });
  }

  // Add stem deletions if needed
  for (const stem of track.stems) {
    if (
      stem.wavUrl &&
      stem.wavLastRequestedAt &&
      stem.wavLastRequestedAt < thresholdDate
    ) {
      deletionOps.push({
        fileUrl: stem.wavUrl,
        type: "stem-wav",
        entityId: stem.id,
        clearReference: () =>
          prisma.stem.update({
            where: { id: stem.id },
            data: {
              wavUrl: null,
              wavLastRequestedAt: null,
              wavCreatedAt: null,
              wavSizeBytes: null,
            },
          }),
      });
    }

    if (
      !stem.isFlacSource &&
      stem.flacUrl &&
      stem.flacLastRequestedAt &&
      stem.flacLastRequestedAt < thresholdDate
    ) {
      deletionOps.push({
        fileUrl: stem.flacUrl,
        type: "stem-flac",
        entityId: stem.id,
        clearReference: () =>
          prisma.stem.update({
            where: { id: stem.id },
            data: {
              flacUrl: null,
              flacLastRequestedAt: null,
              flacCreatedAt: null,
              flacSizeBytes: null,
            },
          }),
      });
    }
  }

  return deletionOps;
}

export async function fileCleanupProcessor(job: Job<FileCleanupJob>) {
  console.log(`Processing cleanup job ${job.id}`);

  const thresholdDate = job.data.thresholdDate
    ? new Date(job.data.thresholdDate)
    : getThresholdDate(job.data.timeframe);
  const timeframe = job.data.timeframe ?? DEFAULT_TIMEFRAME;

  console.log(
    `Cleaning up files older than ${timeframe.value} ${
      timeframe.unit
    } (before ${thresholdDate.toISOString()})`
  );

  // Initialize counters for summary
  const summary = {
    fullTrackWav: 0,
    fullTrackFlac: 0,
    stemWav: 0,
    stemFlac: 0,
    failures: [] as CleanupFailure[],
  };

  // Find tracks to clean up, get one more than batch size to check if more work remains
  const tracksToClean = await prisma.track.findMany({
    where: {
      AND: [
        ...(job.data.afterTrackId ? [{ id: { gt: job.data.afterTrackId } }] : []),
        {
          originalFormat: {
            in: [
              SourceFormat.IT,
              SourceFormat.S3M,
              SourceFormat.MOD,
              SourceFormat.XM,
            ],
          },
        },
        {
          OR: [
            // Track WAV file conditions
            {
              fullTrackWavUrl: { not: null },
              wavLastRequestedAt: { lt: thresholdDate },
            },
            // Track FLAC file conditions
            {
              fullTrackFlacUrl: { not: null },
              flacLastRequestedAt: { lt: thresholdDate },
              isFlacSource: false,
            },
            // Stem WAV file conditions
            {
              stems: {
                some: {
                  wavUrl: { not: null },
                  wavLastRequestedAt: { lt: thresholdDate },
                },
              },
            },
            // Stem FLAC file conditions
            {
              stems: {
                some: {
                  flacUrl: { not: null },
                  flacLastRequestedAt: { lt: thresholdDate },
                  isFlacSource: false,
                },
              },
            },
          ],
        },
      ],
    },
    include: {
      stems: true,
    },
    take: CLEANUP_BATCH_SIZE + 1,
    orderBy: { id: "asc" },
  });

  // Process only CLEANUP_BATCH_SIZE tracks
  const tracksToProcess = tracksToClean.slice(0, CLEANUP_BATCH_SIZE);
  const hasMoreTracks = tracksToClean.length > CLEANUP_BATCH_SIZE;

  console.log(`Processing batch of ${tracksToProcess.length} tracks`);

  for (const track of tracksToProcess) {
    const deletionOps = buildDeletionOperations(track, thresholdDate);

    // Delete files one at a time. Each file's DB reference is cleared
    // straight after its deletion (not in a long-running transaction around
    // the deletions, which could time out after the files had been deleted).
    for (const op of deletionOps) {
      try {
        const isShared = await isFileReferencedElsewhere(
          op.fileUrl,
          op.type.startsWith("track")
            ? { trackId: op.entityId }
            : { stemId: op.entityId }
        );
        if (!isShared) {
          await retryableDeleteFile(op.fileUrl);
        }
        await op.clearReference();

        // Update summary based on type
        switch (op.type) {
          case "track-wav":
            summary.fullTrackWav++;
            break;
          case "track-flac":
            summary.fullTrackFlac++;
            break;
          case "stem-wav":
            summary.stemWav++;
            break;
          case "stem-flac":
            summary.stemFlac++;
            break;
        }
      } catch (error) {
        summary.failures.push({
          fileUrl: op.fileUrl,
          error: error instanceof Error ? error : new Error(String(error)),
          type: op.type,
          entityId: op.entityId,
        });
      }
    }
  }

  const totalFiles =
    summary.fullTrackWav +
    summary.fullTrackFlac +
    summary.stemWav +
    summary.stemFlac;

  console.log("\nCleanup Summary:");
  console.log("---------------");
  console.log(`Full Track WAV files removed: ${summary.fullTrackWav}`);
  console.log(`Full Track FLAC files removed: ${summary.fullTrackFlac}`);
  console.log(`Stem WAV files removed: ${summary.stemWav}`);
  console.log(`Stem FLAC files removed: ${summary.stemFlac}`);
  console.log("---------------");
  console.log(`Total files removed: ${totalFiles}`);

  if (summary.failures.length > 0) {
    // Failed files are left in place and retried by the next scheduled run.
    // The job isn't failed (and so retried), as that would process the batch
    // and queue the next one again.
    console.log("\nFailures:");
    console.log("---------------");
    for (const failure of summary.failures) {
      console.error(
        `Failed to clean up ${failure.type} file (${failure.fileUrl}) for entity ${failure.entityId}:`,
        failure.error
      );
    }
    console.log(`Total failures: ${summary.failures.length}`);
  }

  // If there are more tracks to process, queue another job for the tracks
  // after this batch. (Continuing from the last track, rather than
  // re-querying from the start, means tracks whose files couldn't be deleted
  // can't cause the same batch to be processed forever.)
  if (hasMoreTracks) {
    const delayMinutes = 1;
    console.log(
      `More tracks to process, queueing next batch with a ${delayMinutes} minute delay...`
    );
    await fileCleanupQueue.add(
      "scheduled-cleanup",
      {
        ...job.data,
        thresholdDate: thresholdDate.toISOString(),
        afterTrackId: tracksToProcess[tracksToProcess.length - 1].id,
      },
      {
        ...standardJobOptions,
        delay: delayMinutes * 60000,
      }
    );
  }

  console.log("\nCleanup completed");

  return {
    fullTrackWav: summary.fullTrackWav,
    fullTrackFlac: summary.fullTrackFlac,
    stemWav: summary.stemWav,
    stemFlac: summary.stemFlac,
    failures: summary.failures.length,
    hasMoreTracks,
  };
}

// Process cleanup jobs
export const worker = new Worker<FileCleanupJob>(
  "file-cleanup",
  fileCleanupProcessor,
  {
    connection: config.redis,
  }
);

// Cleanup function for graceful shutdown
export async function cleanup(): Promise<void> {
  await worker.close();
}

// Schedule the cleanup job to run daily at midnight
export async function scheduleCleanupJob() {
  await fileCleanupQueue.add(
    "scheduled-cleanup",
    {
      type: "scheduled-cleanup",
      timeframe: { value: 7, unit: "days" },
    },
    {
      ...standardJobOptions,
      repeat: {
        pattern: "0 0 * * *", // Run at midnight every day
      },
    }
  );
}

// Function to run cleanup job on demand
export async function runCleanupJobNow(timeframe?: CleanupTimeframe) {
  const job = await fileCleanupQueue.add(
    "scheduled-cleanup",
    {
      type: "scheduled-cleanup",
      timeframe,
    },
    standardJobOptions
  );
  return job.id;
}
