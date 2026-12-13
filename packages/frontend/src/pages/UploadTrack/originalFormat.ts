// Formats a track's original file can have, by file extension. The backend
// stores this as the track's original format, and the media service picks the
// converter from it, so it must match the file.
const ORIGINAL_FORMATS = ["xm", "it", "s3m", "mod", "wav", "flac"];

/**
 * Returns the original format for a track file from its extension (e.g. "s3m"
 * for "song.S3M"), or undefined if it isn't a supported track file.
 */
export function getOriginalFormat(fileName: string): string | undefined {
  const dot = fileName.lastIndexOf(".");
  if (dot === -1) return undefined;
  const ext = fileName.slice(dot + 1).toLowerCase();
  return ORIGINAL_FORMATS.includes(ext) ? ext : undefined;
}
