import { Queue, QueueEvents } from "bullmq";
import { PrismaService, config } from "@wavtopia/core-storage";

export const prisma = new PrismaService(config.database).db;

// Standard job options for all queues
export const standardJobOptions = {
  attempts: 3,
  backoff: {
    type: "exponential" as const,
    delay: 1000,
  },
};

// How long finished jobs are kept in Redis, in seconds: long enough for their
// status to be looked up (GET /status/:jobId) and failures investigated, but
// not forever, as each finished job is otherwise kept
export const COMPLETED_JOB_RETENTION_SECONDS = 7 * 24 * 60 * 60;
export const FAILED_JOB_RETENTION_SECONDS = 30 * 24 * 60 * 60;

// Utility function to create a queue with standard configuration. A job's own
// options override the defaults.
export function createQueue<T>(name: string): Queue<T> {
  return new Queue<T>(name, {
    connection: config.redis,
    defaultJobOptions: {
      removeOnComplete: { age: COMPLETED_JOB_RETENTION_SECONDS },
      removeOnFail: { age: FAILED_JOB_RETENTION_SECONDS },
    },
  });
}

// Utility function to set up queue monitoring
export function setupQueueMonitoring<T>(queue: Queue<T>, name: string): void {
  const queueEvents = new QueueEvents(queue.name, {
    connection: config.redis,
  });

  queueEvents.on("completed", ({ jobId }) => {
    console.log(`${name} job ${jobId} completed successfully`);
  });

  queueEvents.on("failed", ({ jobId, failedReason }) => {
    console.error(`${name} job ${jobId} failed:`, failedReason);
  });
}

/**
 * The quota charged for a piece of audio: its duration rounded up to whole
 * seconds (the quota columns are integers).
 */
export function quotaSecondsFor(duration: number | null | undefined): number {
  return Math.ceil(duration ?? 0);
}

/**
 * The quota charged for a track: the sum of the charges for the full track and
 * each of its stems, so that totalQuotaSeconds always equals
 * fullTrackQuotaSeconds plus the stems' quotaSeconds.
 */
export function calculateTotalQuotaSeconds(
  trackDuration: number,
  stemDurations: number[]
): number {
  return stemDurations.reduce(
    (acc, d) => acc + quotaSecondsFor(d),
    quotaSecondsFor(trackDuration)
  );
}

// Shared with the backend
export { incrementTrackQuotaSeconds } from "@wavtopia/core-storage";
