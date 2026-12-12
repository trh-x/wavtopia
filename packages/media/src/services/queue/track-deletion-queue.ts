import { Job, Worker } from "bullmq";
import {
  config,
  lockTrackCharge,
  runTransactionWithRetry,
  transferReleasedCharges,
  updateUserStorage,
} from "@wavtopia/core-storage";
import { deleteTrackFiles } from "../track-deletion";
import { FileCleanupError } from "../storage/deletion";
import {
  createQueue,
  prisma,
  setupQueueMonitoring,
  standardJobOptions,
} from "./common";

interface TrackDeletionJob {
  trackIds: string[];
}

// Create queue
export const trackDeletionQueue =
  createQueue<TrackDeletionJob>("track-deletion");

// Set up monitoring
setupQueueMonitoring(trackDeletionQueue, "Track Deletion");

export async function trackDeletionProcessor(job: Job<TrackDeletionJob>) {
  console.log(
    `Processing track deletion job ${
      job.id
    } for tracks: ${job.data.trackIds.join(", ")}`
  );

  try {
    const { trackIds } = job.data;

    // Find all tracks to delete
    const tracks = await prisma.track.findMany({
      where: {
        id: { in: trackIds },
        status: "PENDING_DELETION", // Only delete tracks that are still pending deletion
      },
      include: { stems: true },
    });

    if (tracks.length === 0) {
      console.log(
        "No tracks found for deletion, they may have already been deleted"
      );
      return;
    }

    const failures: {
      trackId: string;
      failures: { fileUrl: string; error: Error }[];
    }[] = [];

    // Process tracks sequentially to maintain file deletion concurrency limits
    for (const track of tracks) {
      console.log(
        `Processing track ${track.id} - Deleting files and cleaning up metadata`
      );

      // Delete all associated files for the track. This is done before (and
      // outside of) the metadata transaction, as file deletions with retries
      // could outlast the transaction's timeout.
      console.log(
        `Deleting files for track ${track.id} and its ${track.stems.length} stems`
      );
      const trackFailures = await deleteTrackFiles(track);
      if (trackFailures.length > 0) {
        failures.push({ trackId: track.id, failures: trackFailures });
        console.log(
          `Skipping metadata cleanup for track ${track.id} due to file deletion failures`
        );
        continue; // Skip metadata cleanup if any files failed
      }

      await runTransactionWithRetry(prisma, async (tx) => {
        // Lock the track while its charges are refunded, so that they can't
        // change (e.g. by a charge being passed on to it) in the meantime
        const charge = await lockTrackCharge(tx, track.id);
        if (!charge) {
          throw new Error(`Track ${track.id} not found`);
        }

        // Delete organizational metadata sequentially
        console.log(`Cleaning up metadata for track ${track.id}`);

        const shares = await tx.trackShare.deleteMany({
          where: { trackId: track.id },
        });
        const genres = await tx.trackGenre.deleteMany({
          where: { trackId: track.id },
        });
        const albums = await tx.trackAlbum.deleteMany({
          where: { trackId: track.id },
        });
        const credits = await tx.trackCredit.deleteMany({
          where: { trackId: track.id },
        });
        const moods = await tx.trackMood.deleteMany({
          where: { trackId: track.id },
        });
        const tags = await tx.trackTag.deleteMany({
          where: { trackId: track.id },
        });

        console.log(`Metadata cleanup results for track ${track.id}:`, {
          shares: shares.count,
          genres: genres.count,
          albums: albums.count,
          credits: credits.count,
          moods: moods.count,
          tags: tags.count,
        });

        // Mark track as deleted rather than removing the record
        console.log(`Marking track ${track.id} as deleted`);
        await tx.track.update({
          where: { id: track.id },
          data: {
            status: "DELETED",
            deletedAt: new Date(),
          },
        });

        // Refund the owner for the track's audio. Audio that other tracks
        // still use stays stored, so whatever this track paid for it passes
        // on to one of them (other than tracks being deleted along with it).
        if (charge.totalQuotaSeconds > 0) {
          await updateUserStorage(
            { userId: charge.userId, secondsChange: -charge.totalQuotaSeconds },
            tx
          );
        }
        const chargedStems = await tx.stem.findMany({
          where: { trackId: track.id, quotaSeconds: { gt: 0 } },
          select: {
            id: true,
            mp3Url: true,
            flacUrl: true,
            wavUrl: true,
            quotaSeconds: true,
          },
        });
        await transferReleasedCharges(
          tx,
          { stems: chargedStems, fullTracks: [charge] },
          { excludeTrackIds: trackIds }
        );
      });

      console.log(
        `Successfully completed deletion process for track ${track.id}`
      );
    }

    if (failures.length > 0) {
      console.error(
        `File deletion failures occurred for ${failures.length} tracks:`,
        failures.map((f) => ({
          trackId: f.trackId,
          failedFiles: f.failures.map((fail) => fail.fileUrl),
          errors: f.failures.map((fail) => fail.error.message),
        }))
      );

      // Fail the job so that it's retried. Tracks that were deleted
      // successfully are no longer PENDING_DELETION, so only the failed
      // tracks are processed again. Tracks that still fail after the last
      // attempt stay PENDING_DELETION (visible to admins).
      throw new FileCleanupError(
        `Failed to delete files for ${failures.length} track(s): ${failures
          .map((f) => f.trackId)
          .join(", ")}`
      );
    }

    console.log(
      `Track deletion job ${job.id} completed. Processed ${tracks.length} tracks with ${failures.length} failures`
    );
  } catch (error) {
    console.error(`Error processing job ${job.id}:`, error);
    throw error;
  }
}

// Process track deletion jobs
export const worker = new Worker<TrackDeletionJob>(
  "track-deletion",
  trackDeletionProcessor,
  {
    connection: config.redis,
  }
);

// Cleanup function for graceful shutdown
export async function cleanup(): Promise<void> {
  await worker.close();
}

// Add job to queue
export async function queueTrackDeletion(trackIds: string[]) {
  // Then add to queue
  const job = await trackDeletionQueue.add(
    "delete-tracks",
    { trackIds },
    standardJobOptions
  );

  return job.id;
}
