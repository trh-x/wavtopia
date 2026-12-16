import { Router } from "express";
import { AppError } from "../../middleware/errorHandler";
import { authenticate } from "../../middleware/auth";
import { z } from "zod";
import {
  Prisma,
  Role,
  Stem,
  TrackStatus,
  isFileReferencedElsewhere,
  runTransactionWithRetry,
  transferReleasedCharges,
  updateUserStorage,
} from "@wavtopia/core-storage";
import { prisma } from "../../lib/prisma";
import { authenticateTrackAccess } from "./middleware";
import {
  cleanupUploadedFiles,
  uploadAudioFile,
  assertNotOverQuota,
  checkStorageQuota,
} from "../../middleware/upload";
import { mediaServiceFetch } from "../../lib/mediaService";
import { deleteFile } from "../../services/storage";

const router = Router();

// Schema for track forking
const forkTrackSchema = z.object({
  title: z.string().min(1).optional(),
  description: z.string().optional(),
  isPublic: z.boolean().optional().default(false),
});

// Schema for stem update
const updateStemSchema = z.object({
  name: z.string().min(1).optional(),
  type: z.string().optional(),
});

// TODO: DRY this with duplicate functions in codebase
export function isAllowedAudioFormat(format: string | undefined): boolean {
  if (format === undefined) {
    return false;
  }
  return format === "wav" || format === "flac";
}

function getFileExtension(filename: string): string | undefined {
  const dot = filename.lastIndexOf(".");
  return dot === -1 ? undefined : filename.slice(dot + 1).toLowerCase();
}

function parseStemData(raw: unknown) {
  if (raw === undefined || raw === "") {
    return updateStemSchema.parse({});
  }
  if (typeof raw !== "string") {
    throw new AppError(400, "Invalid request data");
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new AppError(400, "Invalid request data");
  }
  return updateStemSchema.parse(json);
}

/**
 * Posts a job to the media service. Throws a 502 if it can't be queued.
 */
async function queueMediaJob(path: string, body: unknown): Promise<void> {
  let response: globalThis.Response;
  try {
    response = await mediaServiceFetch(path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
  } catch (error) {
    console.error("Error calling media service:", error);
    throw new AppError(502, "Media service unavailable");
  }

  if (!response.ok) {
    console.error(
      `Media service rejected ${path}:`,
      response.status,
      await response.text().catch(() => "")
    );
    throw new AppError(502, "Failed to queue media processing");
  }
}

// Fork a track
router.post("/:id/fork", authenticate, async (req, res, next) => {
  try {
    const data = forkTrackSchema.parse(req.body);
    const sourceTrackId = req.params.id;

    // Get the source track with all its stems
    const sourceTrack = await prisma.track.findUnique({
      where: {
        id: sourceTrackId,
        status: TrackStatus.ACTIVE,
      },
      include: {
        stems: true,
        primaryArtist: true,
        license: { select: { allowsRemixing: true } },
        genres: {
          include: {
            genre: true,
          },
        },
        moods: {
          include: {
            mood: true,
          },
        },
        tags: {
          include: {
            tag: true,
          },
        },
      },
    });

    if (!sourceTrack) {
      throw new AppError(404, "Source track not found");
    }

    // Check if user has access to the source track
    if (!sourceTrack.isPublic && sourceTrack.userId !== req.user!.id) {
      // Check if track is shared with user
      const sharedTrack = await prisma.trackShare.findFirst({
        where: {
          trackId: sourceTrackId,
          userId: req.user!.id,
        },
      });

      if (!sharedTrack) {
        throw new AppError(403, "You don't have permission to fork this track");
      }
    }

    // Respect the track's license: only the owner may fork a track whose
    // license doesn't allow remixing (e.g. No Derivatives, All Rights Reserved).
    // Tracks without a license (which predate licenses) can still be forked.
    if (
      sourceTrack.userId !== req.user!.id &&
      sourceTrack.license &&
      !sourceTrack.license.allowsRemixing
    ) {
      throw new AppError(
        403,
        "This track's license doesn't allow it to be forked"
      );
    }

    // Create the forked track in a transaction
    const result = await prisma.$transaction(async (tx) => {
      // Create the forked track
      const forkedTrack = await tx.track.create({
        data: {
          title: data.title || `${sourceTrack.title} (Fork)`,
          primaryArtistId: sourceTrack.primaryArtistId,
          originalFormat: sourceTrack.originalFormat,
          originalUrl: sourceTrack.originalUrl,
          fullTrackWavUrl: sourceTrack.fullTrackWavUrl,
          fullTrackMp3Url: sourceTrack.fullTrackMp3Url,
          fullTrackFlacUrl: sourceTrack.fullTrackFlacUrl,
          // Keeps the FLAC from being cleaned up if it's the source
          isFlacSource: sourceTrack.isFlacSource,
          waveformData: sourceTrack.waveformData,
          duration: sourceTrack.duration,
          renderEngine: sourceTrack.renderEngine,
          seekCheckpoints: sourceTrack.seekCheckpoints ?? Prisma.DbNull,
          coverArt: sourceTrack.coverArt,
          metadata: sourceTrack.metadata as Prisma.InputJsonValue,
          isPublic: data.isPublic,
          userId: req.user!.id,
          description: data.description || sourceTrack.description,
          bpm: sourceTrack.bpm,
          key: sourceTrack.key,
          isExplicit: sourceTrack.isExplicit,
          releaseDate: sourceTrack.releaseDate,
          releaseDatePrecision: sourceTrack.releaseDatePrecision,
          licenseId: sourceTrack.licenseId,
          // Forking fields
          forkedFromId: sourceTrack.id,
          isFork: true,
          // Copy size tracking but reset conversion status
          originalSizeBytes: sourceTrack.originalSizeBytes,
          mp3SizeBytes: sourceTrack.mp3SizeBytes,
          wavSizeBytes: sourceTrack.wavSizeBytes,
          flacSizeBytes: sourceTrack.flacSizeBytes,
          coverArtSizeBytes: sourceTrack.coverArtSizeBytes,
          // The forking user isn't charged for the files shared with the
          // source track, so nothing must be refunded when the fork is deleted
          totalQuotaSeconds: 0,
        },
      });

      // Copy stems
      for (const stem of sourceTrack.stems) {
        await tx.stem.create({
          data: {
            index: stem.index,
            name: stem.name,
            type: stem.type,
            wavUrl: stem.wavUrl,
            mp3Url: stem.mp3Url,
            flacUrl: stem.flacUrl,
            isFlacSource: stem.isFlacSource,
            waveformData: stem.waveformData,
            duration: stem.duration,
            channel: stem.channel,
            trackId: forkedTrack.id,
            // Copy size tracking but reset conversion status
            mp3SizeBytes: stem.mp3SizeBytes,
            wavSizeBytes: stem.wavSizeBytes,
            flacSizeBytes: stem.flacSizeBytes,
          },
        });
      }

      // Copy genres
      if (sourceTrack.genres.length > 0) {
        await tx.trackGenre.createMany({
          data: sourceTrack.genres.map((tg) => ({
            trackId: forkedTrack.id,
            genreId: tg.genreId,
          })),
        });
      }

      // Copy moods
      if (sourceTrack.moods.length > 0) {
        await tx.trackMood.createMany({
          data: sourceTrack.moods.map((tm) => ({
            trackId: forkedTrack.id,
            moodId: tm.moodId,
          })),
        });
      }

      // Copy tags
      if (sourceTrack.tags.length > 0) {
        await tx.trackTag.createMany({
          data: sourceTrack.tags.map((tt) => ({
            trackId: forkedTrack.id,
            tagId: tt.tagId,
          })),
        });
      }

      // Update the original track's fork count
      await tx.track.update({
        where: { id: sourceTrackId },
        data: {
          forkCount: { increment: 1 },
        },
      });

      return forkedTrack;
    });

    // Note: For forks, we don't update storage usage since we're copying file references,
    // not creating new files. The user gets access to the same files.

    // Return the complete forked track
    const completeForkedTrack = await prisma.track.findUnique({
      where: { id: result.id },
      include: {
        stems: true,
        user: {
          select: {
            id: true,
            username: true,
            email: true,
          },
        },
        primaryArtist: true,
        forkedFrom: {
          select: {
            id: true,
            title: true,
            primaryArtistName: true,
            user: {
              select: {
                id: true,
                username: true,
              },
            },
          },
        },
      },
    });

    res.status(201).json(completeForkedTrack);
  } catch (error) {
    next(error);
  }
});

// Update stem in a forked track
router.patch(
  "/:id/stem/:stemId",
  authenticate,
  uploadAudioFile,
  async (req, res, next) => {
    try {
      const data = parseStemData(req.body.data);
      const { id: trackId, stemId } = req.params;

      // Verify track ownership and that it's a fork
      const track = await prisma.track.findUnique({
        where: {
          id: trackId,
          userId: req.user!.id,
          status: TrackStatus.ACTIVE,
          isFork: true,
        },
      });

      if (!track) {
        throw new AppError(
          404,
          "Forked track not found or you don't have permission"
        );
      }

      // Verify stem exists and belongs to track
      const stem = await prisma.stem.findUnique({
        where: {
          id: stemId,
          trackId: track.id,
        },
      });

      if (!stem) {
        throw new AppError(404, "Stem not found");
      }

      // Validate the replacement file, if provided
      const file = req.file;
      if (file && !isAllowedAudioFormat(getFileExtension(file.originalname))) {
        throw new AppError(
          400,
          "Only WAV and FLAC files are supported for stem replacement"
        );
      }

      // Renaming is allowed over quota, but replacing the audio is an upload
      if (file) {
        assertNotOverQuota(req);
      }

      if (
        (data.name && data.name !== stem.name) ||
        (data.type && data.type !== stem.type)
      ) {
        await prisma.stem.update({
          where: { id: stemId },
          data: {
            ...(data.name && { name: data.name }),
            ...(data.type && { type: data.type }),
          },
        });
      }

      if (file) {
        // Call media service to process the uploaded stem file
        await queueMediaJob("/api/media/process-stem", {
          stemId,
          stemFileUrl: "file://" + file.path,
          stemFileName: file.originalname,
          trackId: track.id,
          userId: req.user!.id,
          operation: "replace_stem",
        });
      }

      res.json({
        message: "Stem updated successfully",
      });
    } catch (error) {
      await cleanupUploadedFiles(req);
      next(error);
    }
  }
);

// Add new stem to a forked track
router.post(
  "/:id/stem",
  authenticate,
  checkStorageQuota,
  uploadAudioFile,
  async (req, res, next) => {
    try {
      const data = parseStemData(req.body.data);
      const { id: trackId } = req.params;

      // Verify track ownership and that it's a fork
      const track = await prisma.track.findUnique({
        where: {
          id: trackId,
          userId: req.user!.id,
          status: TrackStatus.ACTIVE,
          isFork: true,
        },
      });

      if (!track) {
        throw new AppError(
          404,
          "Forked track not found or you don't have permission"
        );
      }

      // Check if stem file was provided
      const stemFile = req.file;
      if (!stemFile) {
        throw new AppError(400, "No stem file provided");
      }

      if (!isAllowedAudioFormat(getFileExtension(stemFile.originalname))) {
        throw new AppError(400, "Only WAV and FLAC files are supported for stems");
      }

      // Create the new stem at the next free index. The index is unique per
      // track, so retry if a concurrent request takes the same index.
      let newStem: Stem | undefined;
      for (let attempt = 0; !newStem; attempt++) {
        const { _max } = await prisma.stem.aggregate({
          where: { trackId: track.id },
          _max: { index: true },
        });
        try {
          newStem = await prisma.stem.create({
            data: {
              index: (_max.index ?? -1) + 1,
              name: data.name || stemFile.originalname,
              type: data.type || "audio",
              trackId: track.id,
            },
          });
        } catch (error) {
          if (
            attempt < 2 &&
            error instanceof Prisma.PrismaClientKnownRequestError &&
            error.code === "P2002"
          ) {
            continue;
          }
          throw error;
        }
      }

      // Call media service to process the uploaded stem file
      try {
        await queueMediaJob("/api/media/process-stem", {
          stemId: newStem.id,
          stemFileUrl: "file://" + stemFile.path,
          stemFileName: stemFile.originalname,
          trackId: track.id,
          userId: req.user!.id,
          operation: "add_stem",
        });
      } catch (error) {
        // Don't leave behind a stem that will never have any audio
        await prisma.stem.delete({ where: { id: newStem.id } });
        throw error;
      }

      res.status(201).json(newStem);
    } catch (error) {
      await cleanupUploadedFiles(req);
      next(error);
    }
  }
);

// Replace the full track audio file for a forked track
router.patch(
  "/:id/audio",
  authenticate,
  checkStorageQuota,
  uploadAudioFile,
  async (req, res, next) => {
    try {
      const { id: trackId } = req.params;

      // Verify track ownership and that it's a fork
      const track = await prisma.track.findUnique({
        where: {
          id: trackId,
          userId: req.user!.id,
          status: TrackStatus.ACTIVE,
          isFork: true,
        },
      });

      if (!track) {
        throw new AppError(
          404,
          "Forked track not found or you don't have permission"
        );
      }

      // Check if audio file was provided
      const file = req.file as Express.Multer.File;
      if (!file) {
        throw new AppError(400, "No audio file provided");
      }

      const audioFileUrl = "file://" + file.path;

      if (!isAllowedAudioFormat(getFileExtension(file.originalname))) {
        throw new AppError(
          400,
          "Only WAV and FLAC files are supported for track audio replacement"
        );
      }

      // Call media service to process the new audio file
      await queueMediaJob("/api/media/replace-full-track", {
        trackId,
        audioFileUrl,
      });

      res.json({
        message: "Track audio replaced successfully",
      });
    } catch (error) {
      await cleanupUploadedFiles(req);
      next(error);
    }
  }
);

// Delete stem from a forked track
router.delete("/:id/stem/:stemId", authenticate, async (req, res, next) => {
  try {
    const { id: trackId, stemId } = req.params;

    // Verify track ownership and that it's a fork
    const track = await prisma.track.findUnique({
      where: {
        id: trackId,
        userId: req.user!.id,
        status: TrackStatus.ACTIVE,
        isFork: true,
      },
      include: {
        stems: true,
      },
    });

    if (!track) {
      throw new AppError(
        404,
        "Forked track not found or you don't have permission"
      );
    }

    // Verify stem exists and belongs to track
    const stem = await prisma.stem.findUnique({
      where: {
        id: stemId,
        trackId: track.id,
      },
    });

    if (!stem) {
      throw new AppError(404, "Stem not found");
    }

    // Don't allow deleting all stems
    if (track.stems.length <= 1) {
      throw new AppError(400, "Cannot delete the last stem from a track");
    }

    // Delete the stem, and refund whatever the user was charged for its audio
    // (nothing, if it was copied from the upstream track rather than uploaded
    // to the fork). The refund and the files to delete come from the deleted
    // row, rather than the one read above, in case a stem replacement
    // finished in between.
    const deletedStem = await runTransactionWithRetry(prisma, async (tx) => {
      const deleted = await tx.stem.delete({
        where: { id: stemId },
      });

      if (deleted.quotaSeconds > 0) {
        await tx.track.update({
          where: { id: track.id },
          data: { totalQuotaSeconds: { decrement: deleted.quotaSeconds } },
        });
        await updateUserStorage(
          {
            userId: req.user!.id,
            secondsChange: -deleted.quotaSeconds,
          },
          tx
        );
      }

      // If other tracks still use the stem's audio, and this stem paid for
      // it, the charge passes on to one of them
      await transferReleasedCharges(tx, { stems: [deleted] });

      return deleted;
    });

    // Delete the stem's files, unless another track or stem (e.g. the
    // upstream track, or a fork of this track) still uses them
    const urls = [
      ...new Set(
        [deletedStem.mp3Url, deletedStem.flacUrl, deletedStem.wavUrl].filter(
          Boolean
        )
      ),
    ] as string[];
    for (const url of urls) {
      try {
        if (!(await isFileReferencedElsewhere(prisma, url))) {
          await deleteFile(url);
        }
      } catch (error) {
        console.error(
          `Error deleting stem audio file ${url} for stem ${stemId}:`,
          error
        );
      }
    }

    // Queue track regeneration after stem deletion
    try {
      const regenerationResponse = await mediaServiceFetch(
        "/api/media/regenerate-track",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            trackId: track.id,
            reason: "stem_deleted",
          }),
        }
      );

      if (!regenerationResponse.ok) {
        console.error(
          "Failed to queue track regeneration:",
          await regenerationResponse.text()
        );
      } else {
        console.log(
          "Track regeneration queued successfully after stem deletion"
        );
      }
    } catch (error) {
      console.error("Error calling track regeneration service:", error);
    }

    res.json({ message: "Stem deleted successfully" });
  } catch (error) {
    next(error);
  }
});

// Get fork tree (original track and its forks)
router.get("/:id/forks", authenticateTrackAccess, async (req, res, next) => {
  try {
    const trackId = req.params.id;

    // Get the track and determine if it's a fork or original
    const track = (req as any).track;

    // If it's a fork, get the original track ID
    const originalTrackId = track.forkedFromId || trackId;

    // Tracks the requester may see: public ones, plus (when logged in) their
    // own and those shared with them. The user-specific conditions must only
    // be added when there is a user, as Prisma ignores `undefined` filters,
    // which would otherwise match every track.
    const userId = req.user?.id;
    const visibleTo: Prisma.TrackWhereInput =
      req.user?.role === Role.ADMIN
        ? {}
        : {
            OR: [
              { isPublic: true },
              ...(userId
                ? [
                    { userId },
                    { sharedWith: { some: { userId } } },
                  ]
                : []),
            ],
          };

    // Get the original track (if the requester may see it) and all its forks
    const originalTrack = await prisma.track.findFirst({
      where: {
        id: originalTrackId,
        status: TrackStatus.ACTIVE,
        ...visibleTo,
      },
      select: {
        id: true,
        title: true,
        primaryArtistName: true,
        createdAt: true,
        isPublic: true,
        forkCount: true,
        user: {
          select: {
            id: true,
            username: true,
          },
        },
      },
    });

    const forks = await prisma.track.findMany({
      where: {
        forkedFromId: originalTrackId,
        status: TrackStatus.ACTIVE,
        ...visibleTo,
      },
      select: {
        id: true,
        title: true,
        primaryArtistName: true,
        createdAt: true,
        isPublic: true,
        forkCount: true,
        user: {
          select: {
            id: true,
            username: true,
          },
        },
      },
      orderBy: {
        createdAt: "desc",
      },
    });

    res.json({
      original: originalTrack,
      forks,
      total: forks.length,
    });
  } catch (error) {
    next(error);
  }
});

export { router as trackForkRoutes };
