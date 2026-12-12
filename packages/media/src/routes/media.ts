import { Router } from "express";
import { AppError } from "../middleware/errorHandler";
import {
  queueTrackConversion,
  trackConversionQueue,
  queueAudioFileConversion,
  audioFileConversionQueue,
  audioProcessingQueue,
  queueAudioProcessing,
  queueStemProcessing,
  stemProcessingQueue,
  fileCleanupQueue,
  trackRegenerationQueue,
  trackDeletionQueue,
  fullTrackReplacementQueue,
} from "../services/queue";
import path from "path";
import { Job } from "bullmq";
import { config as mediaConfig } from "../config";
import { queueTrackDeletion } from "../services/queue/track-deletion-queue";
import { getAudioFileConversionJobId } from "../services/queue/audio-file-conversion-queue";
import { queueTrackRegeneration } from "../services/queue/track-regeneration-queue";
import { runCleanupJobNow } from "../services/queue/file-cleanup-queue";
import { z } from "zod";
import {
  AudioFileConversionStatus,
  normalizeFilePath,
} from "@wavtopia/core-storage";
import { prisma } from "../services/queue/common";
import { queueFullTrackReplacement } from "../services/queue/full-track-replacement-queue";

export const router = Router();

/**
 * Returns true if the URL is a file:// URL (or path) of a file inside the
 * upload directory. Requests may only refer to uploaded files, as the workers
 * read the files and then delete them.
 */
export function isUploadFileUrl(
  url: string,
  uploadDir: string = mediaConfig.server.uploadDir
): boolean {
  if (!url.startsWith("file://")) {
    return false;
  }
  const filePath = path.resolve(normalizeFilePath(url));
  const relative = path.relative(path.resolve(uploadDir), filePath);
  return (
    relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative)
  );
}

const uploadFileUrlSchema = z
  .string()
  .refine((url) => isUploadFileUrl(url), {
    message: "Must be a file in the upload directory",
  });

const conversionOptionsSchema = z.object({
  trackId: z.string().uuid(),
});

const audioProcessingOptionsSchema = z.object({
  trackId: z.string().uuid(),
  stemFiles: z
    .array(
      z.object({
        url: uploadFileUrlSchema,
        size: z.number(),
        originalName: z.string(),
        metadata: z.object({
          name: z.string(),
          type: z.string().optional().default("audio"),
        }),
      })
    )
    .optional(),
});

const fullTrackReplacementOptionsSchema = z.object({
  trackId: z.string().uuid(),
  audioFileUrl: uploadFileUrlSchema,
});

const conversionFormatSchema = z.enum(["wav", "flac"]);

const audioFileConversionOptionsSchema = z
  .object({
    trackId: z.string().uuid(),
    type: z.enum(["full", "stem"]),
    stemId: z.string().uuid().optional(),
    format: conversionFormatSchema,
  })
  .refine((options) => options.type !== "stem" || !!options.stemId, {
    message: "stemId is required for stem conversions",
    path: ["stemId"],
  })
  .transform((options) =>
    // A stem ID is meaningless for a full track conversion
    options.type === "full" ? { ...options, stemId: undefined } : options
  );

const conversionStatusQuerySchema = z.object({
  format: conversionFormatSchema,
});

const cleanupTimeframeSchema = z.object({
  timeframe: z
    .object({
      value: z.number().positive(),
      unit: z.enum(["days", "hours", "minutes", "seconds"]),
    })
    .optional(),
});

const trackDeletionSchema = z.object({
  trackIds: z.array(z.string().uuid()).min(1),
});

const stemProcessingOptionsSchema = z.object({
  stemId: z.string().uuid(),
  stemFileUrl: uploadFileUrlSchema,
  stemFileName: z.string(),
  trackId: z.string().uuid(),
  userId: z.string().uuid(),
  operation: z.enum(["add_stem", "replace_stem"]),
});

const trackRegenerationOptionsSchema = z.object({
  trackId: z.string().uuid(),
  reason: z.enum(["stem_updated", "stem_deleted", "stem_added"]),
  updatedStemId: z.string().uuid().optional(),
});

// Convert track module file to MP3/FLAC format
router.post("/convert-module", async (req, res, next) => {
  try {
    // Parse conversion options
    const options = conversionOptionsSchema.parse(req.body);

    const jobId = await queueTrackConversion(options.trackId);

    res.json({
      status: "success",
      data: {
        jobId,
        message: "Track conversion has been queued",
      },
    });
  } catch (error) {
    next(error);
  }
});

// Process uploaded audio files (WAV/FLAC) - generates MP3 and waveform data
router.post("/process-audio", async (req, res, next) => {
  try {
    // Parse options
    const options = audioProcessingOptionsSchema.parse(req.body);

    const jobId = await queueAudioProcessing(
      options.trackId,
      options.stemFiles
    );

    res.json({
      status: "success",
      data: {
        jobId,
        message: "Audio processing has been queued",
      },
    });
  } catch (error) {
    next(error);
  }
});

// Process uploaded audio files (WAV/FLAC) - generates MP3 and waveform data
router.post("/replace-full-track", async (req, res, next) => {
  try {
    // Parse options
    const options = fullTrackReplacementOptionsSchema.parse(req.body);

    const jobId = await queueFullTrackReplacement(
      options.trackId,
      options.audioFileUrl
    );

    res.json({
      status: "success",
      data: {
        jobId,
        message: "Full track replacement has been queued",
      },
    });
  } catch (error) {
    next(error);
  }
});

const JOB_QUEUES = [
  trackConversionQueue,
  audioProcessingQueue,
  audioFileConversionQueue,
  stemProcessingQueue,
  trackRegenerationQueue,
  fullTrackReplacementQueue,
  trackDeletionQueue,
  fileCleanupQueue,
] as const;

// Get conversion status
router.get("/status/:jobId", async (req, res, next) => {
  try {
    const { jobId } = req.params;

    // Job IDs are only unique per queue, so look in each queue in turn
    let job: Job | undefined;
    for (const queue of JOB_QUEUES) {
      job = (await queue.getJob(jobId)) as Job | undefined;
      if (job) break;
    }

    if (!job) {
      throw new AppError(404, "Job not found");
    }

    const state = await job.getState();
    const progress = job.progress;
    const result = job.returnvalue;

    res.json({
      status: "success",
      data: {
        jobId,
        state,
        progress,
        result,
      },
    });
  } catch (error) {
    next(error);
  }
});

// Request audio file conversion
router.post("/convert-audio", async (req, res, next) => {
  try {
    const options = audioFileConversionOptionsSchema.parse(req.body);

    const statusProperty =
      options.format === "wav" ? "wavConversionStatus" : "flacConversionStatus";

    // Check the track (or stem) exists and get its current status
    let conversionStatus: AudioFileConversionStatus;
    const statusSelect = { wavConversionStatus: true, flacConversionStatus: true };
    if (options.type === "stem") {
      const stem = await prisma.stem.findUnique({
        where: { id: options.stemId, trackId: options.trackId },
        select: statusSelect,
      });
      if (!stem) {
        throw new AppError(404, "Stem not found");
      }
      conversionStatus = stem[statusProperty];
    } else {
      const track = await prisma.track.findUnique({
        where: { id: options.trackId },
        select: statusSelect,
      });
      if (!track) {
        throw new AppError(404, "Track not found");
      }
      conversionStatus = track[statusProperty];
    }

    // If conversion is already in progress, return existing status
    if (conversionStatus === AudioFileConversionStatus.IN_PROGRESS) {
      return res.json({
        status: "in_progress",
        message: `${options.format} conversion is already in progress`,
      });
    }

    // Check for an existing job for the same conversion (including one
    // that's waiting to be retried)
    const existingJob = await audioFileConversionQueue.getJob(
      getAudioFileConversionJobId(options)
    );

    if (existingJob) {
      const state = await existingJob.getState();
      return res.json({
        status: "in_progress",
        message: `${options.format} conversion job is already ${
          state === "waiting" ? "queued" : state
        }`,
      });
    }

    const jobId = await queueAudioFileConversion(
      options.trackId,
      options.type,
      options.format,
      options.stemId
    );

    res.json({
      status: "success",
      data: {
        jobId,
        message: `${options.format} conversion has been queued`,
      },
    });
  } catch (error) {
    next(error);
  }
});

// Get track audio file conversion status
router.get("/audio-conversion-status/:trackId", async (req, res, next) => {
  try {
    const trackId = z.string().uuid().parse(req.params.trackId);
    const { format } = conversionStatusQuerySchema.parse(req.query);
    const statusProperty =
      format === "wav" ? "wavConversionStatus" : "flacConversionStatus";

    const track = await prisma.track.findUnique({
      where: { id: trackId },
      select: { [statusProperty]: true },
    });

    if (!track) {
      throw new AppError(404, "Track not found");
    }

    res.json({
      status: "success",
      data: {
        conversionStatus: track[statusProperty],
      },
    });
  } catch (error) {
    next(error);
  }
});

// Get stem audio file conversion status
router.get("/stem/:stemId/audio-conversion-status", async (req, res, next) => {
  try {
    const stemId = z.string().uuid().parse(req.params.stemId);
    const { format } = conversionStatusQuerySchema.parse(req.query);

    const conversionStatusProperty =
      format === "wav" ? "wavConversionStatus" : "flacConversionStatus";

    const stem = await prisma.stem.findUnique({
      where: { id: stemId },
      select: { [conversionStatusProperty]: true },
    });

    if (!stem) {
      throw new AppError(404, "Stem not found");
    }

    res.json({
      status: "success",
      data: {
        conversionStatus: stem[conversionStatusProperty],
      },
    });
  } catch (error) {
    next(error);
  }
});

// Trigger file cleanup job on demand
router.post("/trigger-cleanup", async (req, res, next) => {
  try {
    const { timeframe } = cleanupTimeframeSchema.parse(req.body ?? {});

    const jobId = await runCleanupJobNow(timeframe);

    res.json({
      status: "success",
      data: {
        jobId,
        message: `File cleanup job has been queued${
          timeframe
            ? ` (cleaning files older than ${timeframe.value} ${timeframe.unit})`
            : ""
        }`,
      },
    });
  } catch (error) {
    next(error);
  }
});

// Process individual stem file
router.post("/process-stem", async (req, res, next) => {
  try {
    const options = stemProcessingOptionsSchema.parse(req.body);

    const jobId = await queueStemProcessing(
      options.stemId,
      options.stemFileUrl,
      options.stemFileName,
      options.trackId,
      options.userId,
      options.operation
    );

    res.json({
      status: "success",
      data: {
        jobId,
        message: "Stem processing has been queued",
      },
    });
  } catch (error) {
    next(error);
  }
});

// Queue tracks for deletion
router.post("/tracks/delete", async (req, res, next) => {
  try {
    const { trackIds } = trackDeletionSchema.parse(req.body);

    const jobId = await queueTrackDeletion(trackIds);
    res.status(202).json({ jobId });
  } catch (error) {
    next(error);
  }
});

// Regenerate track audio files from stems
router.post("/regenerate-track", async (req, res, next) => {
  try {
    const options = trackRegenerationOptionsSchema.parse(req.body);

    const jobId = await queueTrackRegeneration(options.trackId, options.reason);

    res.json({
      status: "success",
      data: {
        jobId,
        message: "Track regeneration has been queued",
      },
    });
  } catch (error) {
    next(error);
  }
});
