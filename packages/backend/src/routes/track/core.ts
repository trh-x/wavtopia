import { Router } from "express";
import { AppError } from "../../middleware/errorHandler";
import { authenticate } from "../../middleware/auth";
import {
  checkStorageQuota,
  cleanupUploadedFiles,
  uploadTrackFiles,
} from "../../middleware/upload";
import { uploadFile } from "../../services/storage";
import { z } from "zod";
import {
  deleteLocalFile,
  Prisma,
  SourceFormat,
  TrackStatus,
  Genre,
  updateUserStorage,
} from "@wavtopia/core-storage";
import { prisma } from "../../lib/prisma";
import { config } from "../../config";
import { findOrCreateByName } from "../../utils/entityManagement";
import { authenticateTrackAccess, canManageTrack } from "./middleware";
import { DatePrecision } from "@wavtopia/core-storage";

// TODO: Extend Request type to include user property

const router = Router();

// Schema for stem metadata
const stemMetadataSchema = z.object({
  name: z.string().min(1),
  type: z.string().optional().default("audio"),
});

const SOURCE_FORMATS_BY_EXTENSION: Readonly<Record<string, SourceFormat>> = {
  xm: SourceFormat.XM,
  it: SourceFormat.IT,
  s3m: SourceFormat.S3M,
  mod: SourceFormat.MOD,
  wav: SourceFormat.WAV,
  flac: SourceFormat.FLAC,
};

/**
 * Maps a format string (e.g. "xm", "XM", ".wav") to a SourceFormat, or
 * returns undefined if it isn't a supported format.
 */
export function parseSourceFormat(format: string): SourceFormat | undefined {
  const key = format.trim().toLowerCase().replace(/^\./, "");
  return Object.prototype.hasOwnProperty.call(SOURCE_FORMATS_BY_EXTENSION, key)
    ? SOURCE_FORMATS_BY_EXTENSION[key]
    : undefined;
}

// Schema for track creation/update
export const trackSchema = z.object({
  title: z.string().trim().min(1),
  primaryArtistName: z.string().trim().min(1),
  originalFormat: z
    .string()
    .min(1)
    .transform((format, ctx) => {
      const sourceFormat = parseSourceFormat(format);
      if (!sourceFormat) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Invalid original format: ${format}`,
        });
        return z.NEVER;
      }
      return sourceFormat;
    }),
  metadata: z.record(z.unknown()).optional(),
  isPublic: z.boolean().optional(),
  // Musical Information
  bpm: z.number().optional(),
  key: z.string().optional(),
  isExplicit: z.boolean().optional(),
  // Release Information
  releaseDate: z.string().datetime().optional(),
  releaseDatePrecision: z.nativeEnum(DatePrecision).optional(),
  // Metadata
  description: z.string().optional(),
  // Classification/Taxonomy
  genreNames: z.array(z.string().trim().min(1)).optional(),
  // License
  licenseId: z.string().uuid("License ID must be a valid UUID"),
  // Stem metadata (for WAV/FLAC uploads with stems)
  stemMetadata: z.array(stemMetadataSchema).optional(),
});

// Get single track
router.get("/:id", authenticateTrackAccess, async (req, res, next) => {
  try {
    const baseTrack = (req as any).track;

    // Only the owner (or an admin) may see who the track is shared with, and
    // email addresses are never exposed to other users.
    const canManage = canManageTrack(req.user, baseTrack);
    const trackUser = req.user?.id === baseTrack.userId && req.user;

    // Execute all queries as a single transaction without referencing the tracks table
    // This sends all queries to the database in a single round trip
    const [stems, sharedUsers, owner] = await prisma.$transaction([
      // Get stems directly by trackId
      prisma.stem.findMany({
        where: { trackId: baseTrack.id },
        orderBy: { index: "asc" },
      }),

      // Get shared users directly by trackId
      // TODO: Modify the UI so shared users are retrieved on demand
      prisma.trackShare.findMany({
        where: canManage ? { trackId: baseTrack.id } : { id: { in: [] } },
        select: {
          id: true,
          userId: true,
          user: {
            select: {
              id: true,
              username: true,
              email: true,
            },
          },
        },
      }),

      prisma.user.findUnique({
        where: { id: baseTrack.userId },
        select: {
          id: true,
          username: true,
          email: true,
        },
      }),
    ]);

    if (!owner) {
      return next(new AppError(404, "Track owner not found"));
    }

    const user = trackUser
      ? owner
      : { id: owner.id, username: owner.username };

    // Combine everything into the final response
    const fullTrack = {
      ...baseTrack,
      user,
      stems,
      ...(canManage && { sharedWith: sharedUsers }),
    };

    res.json(fullTrack);
  } catch (error) {
    next(error);
  }
});

// Function to efficiently find or create multiple genres
async function findOrCreateGenres(genreNames: string[]) {
  if (!genreNames.length) return [];

  // Normalise and deduplicate input array
  const uniqueGenres = [
    ...new Set(genreNames.map((name) => name.trim()).filter(Boolean)),
  ];
  if (!uniqueGenres.length) return [];

  // First, find all existing genres in a single query
  const existingGenres = await prisma.genre.findMany({
    where: {
      name: {
        in: uniqueGenres,
      },
    },
  });

  // Determine which genres don't exist yet
  const existingGenreNames = existingGenres.map((genre) => genre.name);
  const genresToCreate = uniqueGenres.filter(
    (name) => !existingGenreNames.includes(name)
  );

  // Create missing genres. skipDuplicates handles a concurrent request
  // creating the same genre, after which we re-read them.
  let newGenres: Genre[] = [];
  if (genresToCreate.length > 0) {
    await prisma.genre.createMany({
      data: genresToCreate.map((name) => ({ name })),
      skipDuplicates: true,
    });
    newGenres = await prisma.genre.findMany({
      where: { name: { in: genresToCreate } },
    });
  }

  // Return combined results
  return [...existingGenres, ...newGenres];
}

/**
 * Rounds a date down to the start of its year/month/day (in UTC) according to
 * the precision. Dates are stored as UTC midnight so that they don't depend on
 * the server's timezone.
 */
export function roundDateByPrecision(
  date: Date | undefined,
  precision: DatePrecision | undefined
): Date | undefined {
  if (!date) return date;

  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const day = date.getUTCDate();

  switch (precision ?? DatePrecision.DAY) {
    case DatePrecision.YEAR:
      return new Date(Date.UTC(year, 0, 1));
    case DatePrecision.MONTH:
      return new Date(Date.UTC(year, month, 1));
    case DatePrecision.DAY:
    default:
      return new Date(Date.UTC(year, month, day));
  }
}

export function isAudioFormat(originalFormat: SourceFormat) {
  return (
    originalFormat === SourceFormat.WAV || originalFormat === SourceFormat.FLAC
  );
}

/**
 * Parses the JSON-encoded `data` field of a multipart upload. Returns a 400
 * if it is missing or isn't valid JSON.
 */
function parseMultipartData(raw: unknown): unknown {
  if (typeof raw !== "string") {
    throw new AppError(400, "Missing track data");
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new AppError(400, "Track data must be valid JSON");
  }
}

function toFileUrl(file: Express.Multer.File): string {
  return "file://" + file.path;
}

// Create track with files
router.post(
  "/",
  authenticate,
  checkStorageQuota,
  uploadTrackFiles,
  async (req, res, next) => {
    // Until the files have been handed over to the media service, any failure
    // must remove the uploaded files from disk.
    let filesHandedOver = false;

    try {
      const data = trackSchema.parse(parseMultipartData(req.body.data));
      const files = (req.files ?? {}) as {
        [fieldname: string]: Express.Multer.File[];
      };

      const originalFile = files.original?.[0];
      if (!originalFile) {
        throw new AppError(400, "No track file provided");
      }

      const originalFormat = data.originalFormat;
      const originalFileUrl = toFileUrl(originalFile);

      // Cover art if provided (stored on disk at this point)
      const coverArtFile = files.coverArt?.[0];
      const coverArtUrl = coverArtFile ? toFileUrl(coverArtFile) : undefined;
      const coverArtSizeBytes = coverArtFile?.size;

      // Stem files if provided (for WAV/FLAC uploads)
      const stemFiles = (files.stems ?? []).map((stemFile) => ({
        url: toFileUrl(stemFile),
        size: stemFile.size,
        originalName: stemFile.originalname,
      }));

      // Validate stem files are only provided for WAV/FLAC tracks
      if (stemFiles.length > 0) {
        if (!isAudioFormat(originalFormat)) {
          throw new AppError(
            400,
            "Stem files can only be uploaded with audio tracks"
          );
        }

        // Validate stem metadata matches stem files
        if (
          data.stemMetadata &&
          data.stemMetadata.length !== stemFiles.length
        ) {
          throw new AppError(
            400,
            "Number of stem files must match stem metadata entries"
          );
        }
      }

      const mediaServiceUrl = config.services.mediaServiceUrl;
      if (!mediaServiceUrl) {
        throw new AppError(500, "Media service URL not configured");
      }

      const primaryArtist = await findOrCreateByName(
        "artist",
        data.primaryArtistName
      );

      const genres = await findOrCreateGenres(data.genreNames || []);

      const releaseDatePrecision = data.releaseDate
        ? data.releaseDatePrecision ?? DatePrecision.DAY
        : undefined;

      let track;
      try {
        track = await prisma.track.create({
          data: {
            title: data.title,
            primaryArtistId: primaryArtist.id,
            originalFormat,
            originalUrl: originalFileUrl,
            originalSizeBytes: originalFile.size,
            coverArt: coverArtUrl,
            coverArtSizeBytes,
            metadata: data.metadata as Prisma.InputJsonValue,
            userId: req.user!.id,
            bpm: data.bpm,
            key: data.key,
            isExplicit: data.isExplicit,
            isPublic: data.isPublic,
            description: data.description,
            licenseId: data.licenseId,
            ...(data.releaseDate
              ? {
                  releaseDate: roundDateByPrecision(
                    new Date(data.releaseDate),
                    releaseDatePrecision
                  ),
                  releaseDatePrecision,
                }
              : {}),
            ...(genres.length > 0
              ? {
                  genres: {
                    create: genres.map((genre) => ({
                      genre: {
                        connect: {
                          id: genre.id,
                        },
                      },
                    })),
                  },
                }
              : {}),
          },
        });
      } catch (dbError) {
        // Check for disk space error
        if (
          typeof dbError === "object" &&
          dbError !== null &&
          "code" in dbError &&
          dbError.code === "53100"
        ) {
          throw new AppError(
            507,
            "Insufficient storage space. Please contact support."
          );
        }
        throw dbError;
      }

      console.log("Track created successfully:", track.id);

      // Now POST to the media service to process the track
      const endpoint = isAudioFormat(originalFormat)
        ? "/api/media/process-audio"
        : "/api/media/convert-module";
      const body = isAudioFormat(originalFormat)
        ? {
            trackId: track.id,
            stemFiles: stemFiles.map((stem, index) => ({
              url: stem.url,
              size: stem.size,
              originalName: stem.originalName,
              metadata: data.stemMetadata?.[index] || {
                name: stem.originalName,
                type: "audio",
              },
            })),
          }
        : { trackId: track.id };

      let queued = false;
      try {
        const response = await fetch(mediaServiceUrl + endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify(body),
        });
        queued = response.ok;
        if (!response.ok) {
          console.error(
            "Media service rejected track processing:",
            response.status,
            await response.text().catch(() => "")
          );
        }
      } catch (error) {
        console.error("Error calling media service:", error);
      }

      if (!queued) {
        // The track row references the uploaded files, which are about to be
        // removed, so mark it as deleted rather than leaving an active track
        // pointing at missing files. (There is no separate "failed" status.)
        await prisma.track.update({
          where: { id: track.id },
          data: { status: TrackStatus.DELETED },
        });
        throw new AppError(502, "Failed to start processing the track");
      }

      filesHandedOver = true;

      // TODO: Return `track` directly, rather than in a container object.
      res.status(201).json({ track });
    } catch (error) {
      if (!filesHandedOver) {
        await cleanupUploadedFiles(req);
      }
      next(error);
    }
  }
);

// Update track
// TODO: Add support for updating additional fields/metadata
router.patch("/:id", authenticate, uploadTrackFiles, async (req, res, next) => {
  try {
    // Check if track belongs to user
    const existingTrack = await prisma.track.findUnique({
      where: {
        id: req.params.id,
        userId: req.user!.id,
        status: TrackStatus.ACTIVE,
      },
    });

    if (!existingTrack) {
      throw new AppError(404, "Track not found");
    }

    // Accept either a JSON body, or a multipart body (when uploading cover
    // art) with the JSON-encoded fields in `data`.
    const body = req.is("multipart/form-data")
      ? req.body.data !== undefined
        ? parseMultipartData(req.body.data)
        : {}
      : req.body;
    const data = trackSchema.partial().parse(body);
    const files = req.files as
      | { [fieldname: string]: Express.Multer.File[] }
      | undefined;

    if (files?.original?.length || files?.stems?.length) {
      throw new AppError(
        400,
        "Track audio and stems can't be replaced when updating track details"
      );
    }

    // Handle file updates if provided
    let coverArtUrl: string | undefined;
    let coverArtSizeBytes: number | undefined;
    const coverArtFile = files?.coverArt?.[0];
    if (coverArtFile) {
      coverArtUrl = await uploadFile(coverArtFile, "covers/");
      coverArtSizeBytes = coverArtFile.size;
      await cleanupUploadedFiles(req);
    }

    const originalFormat = data.originalFormat;

    // Keep the existing precision if only the date is changed
    const releaseDatePrecision = data.releaseDate
      ? data.releaseDatePrecision ??
        existingTrack.releaseDatePrecision ??
        DatePrecision.DAY
      : data.releaseDatePrecision;

    const primaryArtist = data.primaryArtistName
      ? await findOrCreateByName("artist", data.primaryArtistName)
      : undefined;

    // Handle genres if they're provided (including empty array)
    const genres =
      data.genreNames !== undefined
        ? await findOrCreateGenres(data.genreNames)
        : undefined;

    const track = await prisma.$transaction(async (tx) => {
      // If updating genres, first get existing genres
      const existingGenreIds =
        genres !== undefined
          ? (
              await tx.trackGenre.findMany({
                where: { trackId: req.params.id },
                select: { genreId: true },
              })
            ).map((g) => g.genreId)
          : undefined;

      return tx.track.update({
        where: { id: req.params.id },
        data: {
          title: data.title,
          primaryArtistId: primaryArtist?.id,
          originalFormat,
          coverArt: coverArtUrl,
          coverArtSizeBytes,
          metadata: data.metadata as Prisma.InputJsonValue,
          // Musical Information
          bpm: data.bpm,
          key: data.key,
          isExplicit: data.isExplicit,
          // Release Information
          releaseDate: data.releaseDate
            ? roundDateByPrecision(
                new Date(data.releaseDate),
                releaseDatePrecision
              )
            : undefined,
          releaseDatePrecision,
          // Metadata
          description: data.description,
          // License
          licenseId: data.licenseId,
          // Public status
          isPublic: data.isPublic,
          // Update genres if provided (including removal of all genres)
          ...(genres !== undefined
            ? {
                genres: {
                  // Remove genres that are no longer in the list
                  deleteMany:
                    genres.length > 0
                      ? {
                          genreId: {
                            notIn: genres.map((g) => g.id),
                          },
                        }
                      : {},
                  // Add only new genres that aren't already associated
                  create: genres
                    .filter((g) => !existingGenreIds?.includes(g.id))
                    .map((genre) => ({
                      genre: {
                        connect: { id: genre.id },
                      },
                    })),
                },
              }
            : {}),
        },
        include: {
          stems: true,
        },
      });
    });

    res.json(track);
  } catch (error) {
    await cleanupUploadedFiles(req);
    next(error);
  }
});

export { router as trackCoreRoutes };
