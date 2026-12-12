import { cleanup as cleanupTrackConversion } from "./track-conversion-queue";
import { cleanup as cleanupAudioFileConversion } from "./audio-file-conversion-queue";
import { cleanup as cleanupAudioProcessing } from "./audio-processing-queue";
import { cleanup as cleanupStemProcessing } from "./stem-processing-queue";
import { cleanup as cleanupTrackRegeneration } from "./track-regeneration-queue";
import {
  cleanup as cleanupFileCleanup,
  scheduleCleanupJob,
} from "./file-cleanup-queue";
import { cleanup as cleanupTrackDeletion } from "./track-deletion-queue";
import { cleanup as cleanupFullTrackReplacement } from "./full-track-replacement-queue";

export {
  queueTrackConversion,
  trackConversionQueue,
  worker as trackConversionWorker,
} from "./track-conversion-queue";

export {
  queueAudioFileConversion,
  audioFileConversionQueue,
  worker as audioFileConversionWorker,
} from "./audio-file-conversion-queue";

export {
  queueAudioProcessing,
  audioProcessingQueue,
  worker as audioProcessingWorker,
} from "./audio-processing-queue";

export {
  queueStemProcessing,
  stemProcessingQueue,
  worker as stemProcessingWorker,
} from "./stem-processing-queue";

export {
  trackDeletionQueue,
  queueTrackDeletion,
} from "./track-deletion-queue";

export {
  fullTrackReplacementQueue,
  queueFullTrackReplacement,
} from "./full-track-replacement-queue";

export {
  fileCleanupQueue,
  worker as fileCleanupWorker,
} from "./file-cleanup-queue";

export {
  queueTrackRegeneration,
  trackRegenerationQueue,
  worker as trackRegenerationWorker,
} from "./track-regeneration-queue";

// Initialize scheduled jobs
export async function initializeScheduledJobs(): Promise<void> {
  await scheduleCleanupJob();
}

// Cleanup function for graceful shutdown of all workers
export async function cleanupAllWorkers(): Promise<void> {
  await Promise.all([
    cleanupAudioFileConversion(),
    cleanupTrackConversion(),
    cleanupAudioProcessing(),
    cleanupStemProcessing(),
    cleanupTrackRegeneration(),
    cleanupFileCleanup(),
    cleanupTrackDeletion(),
    cleanupFullTrackReplacement(),
  ]);
}
