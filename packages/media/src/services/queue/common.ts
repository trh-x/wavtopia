import { Queue, Job, QueueEvents } from "bullmq";
import { Prisma, PrismaService, config } from "@wavtopia/core-storage";

export const prisma = new PrismaService(config.database).db;

// Standard job options for all queues
export const standardJobOptions = {
  attempts: 3,
  backoff: {
    type: "exponential" as const,
    delay: 1000,
  },
};

// Utility function to create a queue with standard configuration
export function createQueue<T>(name: string): Queue<T> {
  return new Queue<T>(name, {
    connection: config.redis,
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

/**
 * Adds to a track's totalQuotaSeconds atomically. Tracks created before
 * totalQuotaSeconds was tracked have NULL, which is treated as 0 (incrementing
 * NULL would leave it NULL).
 */
export async function incrementTrackQuotaSeconds(
  tx: Prisma.TransactionClient,
  trackId: string,
  secondsChange: number
): Promise<void> {
  if (secondsChange === 0) return;
  await tx.track.updateMany({
    where: { id: trackId, totalQuotaSeconds: null },
    data: { totalQuotaSeconds: 0 },
  });
  await tx.track.update({
    where: { id: trackId },
    data: { totalQuotaSeconds: { increment: secondsChange } },
  });
}
