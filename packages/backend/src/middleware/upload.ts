import multer from "multer";
import { AppError } from "./errorHandler";
import path from "path";
import { Request, Response, NextFunction } from "express";
import { deleteLocalFile } from "@wavtopia/core-storage";
import { config } from "../config";

// Configure multer for disk storage
const storage = multer.diskStorage({
  destination: config.server.uploadDir,
  filename: (req: Request, file: Express.Multer.File, cb) => {
    const uniqueSuffix = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
    cb(
      null,
      `${file.fieldname}-${uniqueSuffix}${path.extname(file.originalname)}`
    );
  },
});

const AUDIO_UPLOAD_EXTENSIONS = [".xm", ".it", ".s3m", ".mod", ".wav", ".flac"];

// Raster formats only. SVG is refused, as an SVG can contain scripts that
// would run if someone opened the cover art URL directly.
export const COVER_ART_EXTENSIONS = [".png", ".jpg", ".jpeg", ".gif", ".webp"];

/**
 * Returns an error message if the file isn't allowed in this upload field.
 * Cover art must be a raster image; every other field takes audio files.
 */
export function getUploadFileError(
  fieldname: string,
  originalname: string
): string | undefined {
  // Not path.extname, which treats ".png" as a name without an extension
  const dot = originalname.lastIndexOf(".");
  const ext = dot === -1 ? "" : originalname.slice(dot).toLowerCase();
  if (fieldname === "coverArt") {
    return COVER_ART_EXTENSIONS.includes(ext)
      ? undefined
      : "Cover art must be a PNG, JPEG, GIF or WebP image";
  }
  return AUDIO_UPLOAD_EXTENSIONS.includes(ext)
    ? undefined
    : "Only .xm, .it, .s3m, .mod, .wav and .flac files are allowed";
}

const upload = multer({
  storage,
  limits: {
    fileSize: 500 * 1024 * 1024, // 500MB limit for large audio files
  },
  fileFilter: (req, file, cb) => {
    const error = getUploadFileError(file.fieldname, file.originalname);
    if (error) {
      cb(new AppError(400, error));
    } else {
      cb(null, true);
    }
  },
});

/**
 * Throws a 413 if the user is over their storage quota.
 */
export function assertNotOverQuota(req: Request) {
  if (req.user?.isOverQuota) {
    throw new AppError(
      413,
      "You have exceeded your storage quota. Please free up some space before uploading more."
    );
  }
}

// Middleware to check if user is over quota before allowing new uploads
export function checkStorageQuota(
  req: Request,
  res: Response,
  next: NextFunction
) {
  if (!req.user?.id) {
    return next(new AppError(401, "Authentication required"));
  }

  try {
    assertNotOverQuota(req);
  } catch (error) {
    return next(error);
  }

  next();
}

export const uploadTrackFiles = upload.fields([
  { name: "original", maxCount: 1 },
  { name: "coverArt", maxCount: 1 },
  { name: "stems", maxCount: 20 }, // Allow up to 20 stem files
]);

export const uploadAudioFile = upload.single("audioFile");

/**
 * Returns every file multer stored on disk for this request.
 */
export function getUploadedFiles(req: Request): Express.Multer.File[] {
  const files: Express.Multer.File[] = [];
  if (req.file) files.push(req.file);
  if (Array.isArray(req.files)) {
    files.push(...req.files);
  } else if (req.files) {
    for (const fieldFiles of Object.values(req.files)) {
      files.push(...fieldFiles);
    }
  }
  return files;
}

/**
 * Deletes every uploaded file for this request from local disk. Used when a
 * request fails before the files have been handed over to the media service,
 * so that rejected uploads don't accumulate on disk.
 */
export async function cleanupUploadedFiles(req: Request): Promise<void> {
  await Promise.all(
    getUploadedFiles(req).map((file) =>
      deleteLocalFile(file.path).catch((error) => {
        console.error(`Failed to clean up upload ${file.path}:`, error);
      })
    )
  );
}

/**
 * Error-handling middleware that removes any uploaded files before passing
 * the error on. Mount it after routes that accept uploads.
 */
export function cleanupUploadsOnError(
  err: unknown,
  req: Request,
  res: Response,
  next: NextFunction
) {
  cleanupUploadedFiles(req).finally(() => next(err));
}
