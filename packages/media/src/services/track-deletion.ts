import { DeletionFailure, processBatchedDeletions } from "./storage/deletion";
import { isFileReferencedElsewhere } from "./storage/references";

/**
 * Delete all files associated with a track, except files that other tracks
 * (e.g. forks or the upstream track) still reference.
 */
export async function deleteTrackFiles(track: {
  id: string;
  originalUrl: string | null;
  fullTrackWavUrl?: string | null;
  fullTrackMp3Url?: string | null;
  fullTrackFlacUrl?: string | null;
  coverArt?: string | null;
  stems: {
    flacUrl: string | null;
    wavUrl: string | null;
    mp3Url: string | null;
  }[];
}): Promise<DeletionFailure[]> {
  // Collect all files to delete
  const trackFiles = [
    track.originalUrl,
    track.fullTrackWavUrl,
    track.fullTrackMp3Url,
    track.fullTrackFlacUrl,
    track.coverArt,
  ];

  const stemFiles = track.stems.flatMap((stem) => [
    stem.wavUrl,
    stem.mp3Url,
    stem.flacUrl,
  ]);

  const uniqueFiles = [
    ...new Set(
      [...trackFiles, ...stemFiles].filter((url): url is string => !!url)
    ),
  ];

  const filesToDelete: string[] = [];
  for (const url of uniqueFiles) {
    if (!(await isFileReferencedElsewhere(url, { trackId: track.id }))) {
      filesToDelete.push(url);
    }
  }

  // Process all files in batches and return any failures
  return processBatchedDeletions(filesToDelete);
}
