import { TrackStatus } from "@wavtopia/core-storage";
import { prisma } from "../queue/common";

/**
 * Returns true if a track or stem (other than those excluded) still
 * references the file, in which case the file must not be deleted. Forks
 * share their files with their upstream track until they're replaced, and
 * vice versa.
 *
 * Deleted tracks (and their stems) don't count as references.
 */
export async function isFileReferencedElsewhere(
  fileUrl: string,
  exclude: { trackId?: string; stemId?: string } = {}
): Promise<boolean> {
  const notDeleted = { not: TrackStatus.DELETED };

  const [tracks, stems] = await Promise.all([
    prisma.track.count({
      where: {
        status: notDeleted,
        ...(exclude.trackId && { id: { not: exclude.trackId } }),
        OR: [
          { originalUrl: fileUrl },
          { fullTrackWavUrl: fileUrl },
          { fullTrackFlacUrl: fileUrl },
          { fullTrackMp3Url: fileUrl },
          { coverArt: fileUrl },
        ],
      },
    }),
    prisma.stem.count({
      where: {
        ...(exclude.stemId && { id: { not: exclude.stemId } }),
        track: {
          status: notDeleted,
          ...(exclude.trackId && { id: { not: exclude.trackId } }),
        },
        OR: [{ wavUrl: fileUrl }, { flacUrl: fileUrl }, { mp3Url: fileUrl }],
      },
    }),
  ]);

  return tracks + stems > 0;
}
