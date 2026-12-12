import { FileMatch } from "./types";
import { isCoverArtFile } from "@/utils/coverArt";

export const TRACK_EXTENSIONS = ["xm", "it", "s3m", "mod", "wav", "flac"];

// Substring matches of very short names (e.g. "1" in "track 10") are
// coincidental, so they need at least this many characters
const MIN_SUBSTRING_MATCH_LENGTH = 3;

const WORD_SEPARATORS = /[\s._-]+/;

/**
 * Splits a file name into its base name and lower case extension. Files
 * without an extension (or with only an extension, like ".png") have an
 * empty extension or base name respectively.
 */
export function splitFileName(name: string): { baseName: string; ext: string } {
  const dot = name.lastIndexOf(".");
  if (dot === -1) return { baseName: name, ext: "" };
  return { baseName: name.slice(0, dot), ext: name.slice(dot + 1).toLowerCase() };
}

/**
 * Scores how similar two names are, from 0 (unrelated) to 1 (identical,
 * ignoring case).
 */
export function fuzzyMatch(str1: string, str2: string): number {
  str1 = str1.trim().toLowerCase();
  str2 = str2.trim().toLowerCase();

  if (!str1 || !str2) return 0;
  if (str1 === str2) return 1;

  const [shorter, longer] =
    str1.length <= str2.length ? [str1, str2] : [str2, str1];
  if (
    shorter.length >= MIN_SUBSTRING_MATCH_LENGTH &&
    longer.includes(shorter)
  ) {
    return 0.9;
  }

  const words1 = str1.split(WORD_SEPARATORS).filter(Boolean);
  const words2 = str2.split(WORD_SEPARATORS).filter(Boolean);
  if (words1.length === 0 || words2.length === 0) return 0;

  // Score each word by its best match in the other name
  let score = 0;
  words1.forEach((word1) => {
    let best = 0;
    words2.forEach((word2) => {
      if (word1 === word2) {
        best = 1;
      } else if (
        Math.min(word1.length, word2.length) >= MIN_SUBSTRING_MATCH_LENGTH &&
        (word1.includes(word2) || word2.includes(word1))
      ) {
        best = Math.max(best, 0.5);
      }
    });
    score += best;
  });

  return Math.min(1, score / Math.max(words1.length, words2.length));
}

export function processFiles(
  files: File[],
  existingMatches: FileMatch[],
  existingArtPaths: Set<string>
): {
  newMatches: FileMatch[];
  unmatchedArt: File[];
} {
  // Keyed by the full file name, so that e.g. "song.xm" and "song.wav" are
  // both kept
  const trackFiles = new Map<string, File>();
  const artFiles: File[] = [];
  const existingPaths = new Set(existingMatches.map((m) => m.path));
  const seenArt = new Set(existingArtPaths);

  // Sort files into tracks and art
  files.forEach((file) => {
    const { baseName, ext } = splitFileName(file.name);

    if (TRACK_EXTENSIONS.includes(ext)) {
      // Skip tracks without a name, and ones that have already been added
      if (baseName && !existingPaths.has(file.name)) {
        trackFiles.set(file.name, file);
      }
    } else if (isCoverArtFile(file) && !seenArt.has(file.name)) {
      seenArt.add(file.name);
      artFiles.push(file);
    }
  });

  // Score every track/art pair, and assign the best matches first, so that a
  // track doesn't take art that is a better match for a later track
  const candidates: { trackName: string; art: File; score: number }[] = [];
  trackFiles.forEach((trackFile, trackName) => {
    const trackBaseName = splitFileName(trackFile.name).baseName;
    for (const artFile of artFiles) {
      const score = fuzzyMatch(trackBaseName, splitFileName(artFile.name).baseName);
      if (score > 0.7) {
        candidates.push({ trackName, art: artFile, score });
      }
    }
  });
  candidates.sort((a, b) => b.score - a.score);

  const artByTrack = new Map<string, File>();
  const usedArt = new Set<File>();
  for (const { trackName, art } of candidates) {
    if (!artByTrack.has(trackName) && !usedArt.has(art)) {
      artByTrack.set(trackName, art);
      usedArt.add(art);
    }
  }

  const newMatches: FileMatch[] = [];
  trackFiles.forEach((trackFile, trackName) => {
    newMatches.push({
      track: trackFile,
      coverArt: artByTrack.get(trackName),
      title: splitFileName(trackFile.name).baseName,
      path: trackFile.name,
    });
  });

  return {
    newMatches,
    unmatchedArt: artFiles.filter((file) => !usedArt.has(file)),
  };
}
