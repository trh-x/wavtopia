import { Router, Request, Response } from "express";
import { AppError } from "../../middleware/errorHandler";
import { getObject, getFileUrl } from "../../services/storage";
import { prisma } from "../../lib/prisma";
import { mediaServiceFetch } from "../../lib/mediaService";
import { authenticateTrackAccess } from "./middleware";
import {
  AudioFormat,
  TrackEventType,
  buildAttachmentContentDisposition,
} from "@wavtopia/core-storage";
import { z } from "zod";
import internal from "stream";

/**
 * Pipes a storage stream to the response, making sure a stream error ends the
 * response (rather than leaving it hanging or crashing the process).
 */
function pipeToResponse(
  fileStream: internal.Readable,
  res: Response,
  next: (err?: unknown) => void
) {
  fileStream.on("error", (error) => {
    console.error("Error streaming file:", error);
    if (res.headersSent) {
      res.destroy(error);
    } else {
      next(new AppError(502, "Failed to read file from storage"));
    }
  });
  fileStream.pipe(res);
}

/**
 * Calls the media service and relays its JSON response and status code.
 */
async function relayMediaServiceResponse(
  res: Response,
  path: string,
  init?: RequestInit
) {
  let response: globalThis.Response;
  try {
    response = await mediaServiceFetch(path, init);
  } catch (error) {
    console.error("Error calling media service:", error);
    throw new AppError(502, "Media service unavailable");
  }

  // The media service only refuses the backend itself (e.g. a wrong service
  // token). Relaying that 401/403 would make the client think its own login
  // had been rejected, and log the user out.
  if (response.status === 401 || response.status === 403) {
    console.error(
      "Media service refused the backend's request:",
      response.status,
      await response.text().catch(() => "")
    );
    throw new AppError(502, "Media service unavailable");
  }

  const data = await response.json().catch(() => undefined);
  if (data === undefined) {
    throw new AppError(502, "Invalid response from media service");
  }
  res.status(response.status).json(data);
}

const conversionFormatSchema = z.enum(["wav", "flac"]);

const convertAudioSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("full"), format: conversionFormatSchema }),
  z.object({
    type: z.literal("stem"),
    stemId: z.string().uuid(),
    format: conversionFormatSchema,
  }),
]);

// TODO: Extend Request type to include user property

const router = Router();

export const COVER_ART_CSP =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox";

// Get cover art file (before auth middleware)
router.get(
  "/:id/cover",
  authenticateTrackAccess,
  async (req: Request, res: Response, next) => {
    try {
      const track = (req as any).track; // TODO: Fix this `any`
      if (!track.coverArt) {
        throw new AppError(404, "Cover art not found");
      }

      // Get file extension and determine mime type
      const ext = track.coverArt.split(".").pop()?.toLowerCase();
      const mimeTypes: { [key: string]: string } = {
        png: "image/png",
        jpg: "image/jpeg",
        jpeg: "image/jpeg",
        gif: "image/gif",
        webp: "image/webp",
        svg: "image/svg+xml",
      };
      const contentType = mimeTypes[ext || ""] || "application/octet-stream";

      // Stream the file directly from MinIO
      const fileStream = await getObject(track.coverArt);
      res.setHeader("Content-Type", contentType);
      // Cover art is served from the app's origin. If an image (in particular
      // an SVG uploaded before SVGs were refused) is opened directly, the
      // sandbox stops any script in it from running with the app's origin.
      res.setHeader("Content-Security-Policy", COVER_ART_CSP);
      res.setHeader("X-Content-Type-Options", "nosniff");
      // Set cache control headers
      // Cache expiry set to 2 minutes, for testing. TODO: Increase expiry time
      res.setHeader("Cache-Control", "public, max-age=120");
      res.setHeader(
        "Expires",
        new Date(Date.now() + 2 * 60 * 1000).toUTCString()
      );
      pipeToResponse(fileStream, res, next);
    } catch (error) {
      next(error);
    }
  }
);

// Utility function to update last requested timestamp
async function updateLastRequestedAt(
  type: "full" | "stem",
  id: string,
  format: "wav" | "flac"
): Promise<void> {
  const timestampField =
    format === "wav" ? "wavLastRequestedAt" : "flacLastRequestedAt";

  if (type === "full") {
    await prisma.track.update({
      where: { id },
      data: { [timestampField]: new Date() },
    });
  } else {
    await prisma.stem.update({
      where: { id },
      data: { [timestampField]: new Date() },
    });
  }
}

// Get track stem file
router.get(
  "/:id/stem/:stemId.:format",
  authenticateTrackAccess,
  async (req: Request, res: Response, next) => {
    try {
      const track = (req as any).track; // TODO: Fix this `any`
      const stem = await prisma.stem.findUnique({
        where: { id: req.params.stemId, trackId: track.id },
      });
      if (!stem) {
        throw new AppError(404, "Stem not found");
      }

      const format = req.params.format.toLowerCase();

      let filePath: string;
      if (format === "mp3") {
        if (!stem.mp3Url) {
          throw new AppError(404, "MP3 file not found");
        }
        filePath = stem.mp3Url;
      } else if (format === "wav") {
        if (!stem.wavUrl) {
          throw new AppError(404, "WAV file not found");
        }
        filePath = stem.wavUrl;
        await updateLastRequestedAt("stem", stem.id, "wav");
      } else if (format === "flac") {
        if (!stem.flacUrl) {
          throw new AppError(404, "FLAC file not found");
        }
        filePath = stem.flacUrl;
        await updateLastRequestedAt("stem", stem.id, "flac");
      } else {
        throw new AppError(400, "Invalid format");
      }

      const isAttachment = Object.prototype.hasOwnProperty.call(req.query, "attachment");

      // Generate a presigned URL instead of streaming
      const presignedUrl = await getFileUrl(filePath, {
        // Expiry set to 2 minutes, for testing. TODO: Set to 7 days
        urlExpiryInSeconds: 2 * 60,
        cacheExpiryInSeconds: 2 * 60,
        isAttachment,
      });

      // Track download event if attachment is requested
      if (isAttachment) {
        try {
          await prisma.stemEvent.create({
            data: {
              stemId: stem.id,
              userId: req.user?.id,
              eventType: TrackEventType.DOWNLOAD,
              format: format.toUpperCase() as AudioFormat,
            },
          });
        } catch (error) {
          console.error("Error creating stem event:", error);
        }
      }

      // Set cache control headers
      // Cache expiry set to 1 minute, for testing. TODO: Set to 3.5 days
      res.setHeader("Cache-Control", "public, max-age=60");
      res.setHeader("Expires", new Date(Date.now() + 60 * 1000).toUTCString());

      res.json({ url: presignedUrl });
    } catch (error) {
      next(error);
    }
  }
);

// Get full track file
router.get(
  "/:id/full.:format",
  authenticateTrackAccess,
  async (req: Request, res: Response, next) => {
    try {
      const track = (req as any).track; // TODO: Fix this `any`
      const format = req.params.format.toLowerCase();

      const fullTrackUrls: Record<string, string | null | undefined> = {
        mp3: track.fullTrackMp3Url,
        wav: track.fullTrackWavUrl,
        flac: track.fullTrackFlacUrl,
      };

      if (!Object.prototype.hasOwnProperty.call(fullTrackUrls, format)) {
        throw new AppError(400, "Invalid format");
      }

      const filePath = fullTrackUrls[format];
      if (!filePath) {
        throw new AppError(404, `${format.toUpperCase()} file not found`);
      }

      if (format === "wav" || format === "flac") {
        await updateLastRequestedAt("full", track.id, format);
      }

      const isAttachment = Object.prototype.hasOwnProperty.call(req.query, "attachment");

      // Generate a presigned URL instead of streaming
      const presignedUrl = await getFileUrl(filePath, {
        // Expiry set to 2 minutes, for testing. TODO: Set to 7 days
        urlExpiryInSeconds: 2 * 60,
        cacheExpiryInSeconds: 2 * 60,
        isAttachment,
      });

      // Track download event if attachment is requested
      if (isAttachment) {
        try {
          await prisma.trackEvent.create({
            data: {
              trackId: track.id,
              userId: req.user?.id,
              eventType: TrackEventType.DOWNLOAD,
              format: format.toUpperCase() as AudioFormat,
            },
          });
        } catch (error) {
          console.error("Error creating track event:", error);
        }
      }

      // Set cache control headers
      // Cache expiry set to 1 minute, for testing. TODO: Set to 3.5 days
      res.setHeader("Cache-Control", "public, max-age=60");
      res.setHeader("Expires", new Date(Date.now() + 60 * 1000).toUTCString());

      res.json({ url: presignedUrl });
    } catch (error) {
      next(error);
    }
  }
);

// Get original track file
router.get(
  "/:id/original",
  authenticateTrackAccess,
  async (req: Request, res: Response, next) => {
    try {
      const track = (req as any).track; // TODO: Fix this `any`

      if (!track.originalUrl) {
        throw new AppError(404, "Original file not found");
      }

      // Stream the file directly from MinIO
      const fileStream = await getObject(track.originalUrl);

      try {
        // Track download event (original is always a download)
        await prisma.trackEvent.create({
          data: {
            trackId: track.id,
            userId: req.user?.id,
            eventType: TrackEventType.DOWNLOAD,
            format: "ORIGINAL" as AudioFormat,
          },
        });
      } catch (error) {
        console.error("Error creating track event:", error);
      }

      // Set appropriate content type for tracker files
      const extension = track.originalFormat.toLowerCase();
      const mimeTypes: { [key: string]: string } = {
        xm: "audio/x-xm",
        it: "audio/x-it",
        s3m: "audio/x-s3m",
        mod: "audio/x-mod",
        wav: "audio/wav",
        flac: "audio/flac",
      };
      const contentType = mimeTypes[extension] || "application/octet-stream";

      res.setHeader("Content-Type", contentType);
      res.setHeader(
        "Content-Disposition",
        buildAttachmentContentDisposition(`${track.title}.${extension}`)
      );
      // Set cache control headers
      // Cache expiry set to 2 minutes, for testing. TODO: Increase expiry time
      res.setHeader("Cache-Control", "public, max-age=120");
      res.setHeader(
        "Expires",
        new Date(Date.now() + 2 * 60 * 1000).toUTCString()
      );
      pipeToResponse(fileStream, res, next);
    } catch (error) {
      next(error);
    }
  }
);

const MODULE_FORMATS = new Set(["xm", "it", "s3m", "mod"]);

// The module, for the browser player. Unlike /original, fetching it for
// playback isn't a download, so it records no event and isn't an attachment.
router.get(
  "/:id/module",
  authenticateTrackAccess,
  async (req: Request, res: Response, next) => {
    try {
      const { track } = req as Request & {
        track: { originalFormat: string; originalUrl: string | null };
      };

      if (
        !MODULE_FORMATS.has(String(track.originalFormat).toLowerCase()) ||
        !track.originalUrl ||
        track.originalUrl.startsWith("file://")
      ) {
        throw new AppError(404, "Module not found");
      }

      const fileStream = await getObject(track.originalUrl);
      res.setHeader("Content-Type", "application/octet-stream");
      // Private, as the track may be; an original never changes. Browsers
      // must not reuse it for another user, or after logging out, as the
      // access check would be skipped.
      res.setHeader("Cache-Control", "private, max-age=3600");
      res.vary("Authorization");
      pipeToResponse(fileStream, res, next);
    } catch (error) {
      next(error);
    }
  }
);

// Request audio file generation
router.post(
  "/:id/convert-audio",
  authenticateTrackAccess,
  async (req: Request, res: Response, next) => {
    try {
      const body = convertAudioSchema.parse(req.body);
      // A stem conversion may only be requested for a stem of this track
      if (body.type === "stem") {
        const stem = await prisma.stem.findUnique({
          where: { id: body.stemId, trackId: req.params.id },
          select: { id: true },
        });
        if (!stem) {
          throw new AppError(404, "Stem not found");
        }
      }

      await relayMediaServiceResponse(
        res,
        "/api/media/convert-audio",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            trackId: req.params.id,
            ...body,
          }),
        }
      );
    } catch (error) {
      next(error);
    }
  }
);

// Get track audio file conversion status
router.get(
  "/:id/audio-conversion-status",
  authenticateTrackAccess,
  async (req, res, next) => {
    try {
      const format = conversionFormatSchema.parse(req.query.format);
      const params = new URLSearchParams({ format });
      await relayMediaServiceResponse(
        res,
        `/api/media/audio-conversion-status/${encodeURIComponent(
          req.params.id
        )}?${params}`
      );
    } catch (error) {
      next(error);
    }
  }
);

// Get stem audio file conversion status
router.get(
  "/:id/stem/:stemId/audio-conversion-status",
  authenticateTrackAccess,
  async (req: Request, res: Response, next) => {
    try {
      // Only allow status requests for stems of this track
      const stem = await prisma.stem.findUnique({
        where: { id: req.params.stemId, trackId: req.params.id },
        select: { id: true },
      });
      if (!stem) {
        throw new AppError(404, "Stem not found");
      }

      // The format must be passed on, otherwise the status of the wrong
      // format would be returned
      const format = conversionFormatSchema.parse(req.query.format);
      const params = new URLSearchParams({ format });
      await relayMediaServiceResponse(
        res,
        `/api/media/stem/${encodeURIComponent(
          stem.id
        )}/audio-conversion-status?${params}`
      );
    } catch (error) {
      next(error);
    }
  }
);

export { router as trackMediaRoutes };
