import { describe, expect, it } from "vitest";
import {
  AudioFileConversionStatus,
  SourceFormat,
} from "@wavtopia/core-storage";
import { prisma } from "../../src/services/queue/common";
import { rerenderTrack } from "../../src/services/rerender-track";
import { fakeConverters, fakeStorage } from "./fakes";
import { createStem, createTrack, createUpload, createUser } from "./factories";

const ORIGINAL = "originals/1-song.S3M";

/**
 * A converted S3M track, mislabelled as it was before its format was fixed,
 * with two stems (the fake converter renders two) and some cached WAV/FLAC
 * files. Its owner was charged 19 seconds for it: less than its parts' charges
 * add up to (20), as older tracks charged with different rounding are in
 * production. totalQuotaSeconds is what deleting the track refunds.
 */
async function createConvertedTrack(
  overrides: Parameters<typeof createTrack>[1] = {}
) {
  const user = await createUser({ currentUsedQuotaSeconds: 100 });
  fakeStorage.objects.set(ORIGINAL, Buffer.from("SCRM module"));
  for (const key of [
    "tracks/old_full.mp3",
    "tracks/old_full.flac",
    "stems/old_1.mp3",
    "stems/old_1.wav",
    "stems/old_2.mp3",
  ]) {
    fakeStorage.objects.set(key, Buffer.from("old"));
  }
  const track = await createTrack(user, {
    originalFormat: SourceFormat.S3M,
    originalUrl: ORIGINAL,
    fullTrackMp3Url: "tracks/old_full.mp3",
    fullTrackFlacUrl: "tracks/old_full.flac",
    flacConversionStatus: AudioFileConversionStatus.COMPLETED,
    flacSizeBytes: 3,
    duration: 10,
    fullTrackQuotaSeconds: 10,
    totalQuotaSeconds: 19,
    ...overrides,
  });
  const stems = [
    await createStem(track, {
      name: "Track 01",
      mp3Url: "stems/old_1.mp3",
      wavUrl: "stems/old_1.wav",
      wavConversionStatus: AudioFileConversionStatus.COMPLETED,
      duration: 5,
      quotaSeconds: 5,
      totalPlays: 7,
    }),
    await createStem(track, {
      name: "Track 02",
      mp3Url: "stems/old_2.mp3",
      duration: 5,
      quotaSeconds: 5,
    }),
  ];
  return { user, track, stems };
}

async function loadTrack(trackId: string) {
  return prisma.track.findUniqueOrThrow({
    where: { id: trackId },
    include: { stems: { orderBy: { index: "asc" } } },
  });
}

describe("rerenderTrack", () => {
  it("replaces the full track and stems' audio in place, rendered with the track's format", async () => {
    const { user, track, stems } = await createConvertedTrack();

    const result = await rerenderTrack(track.id);

    // Rendered from the original, with the converter for its format
    expect(fakeConverters.convertModuleToWAV).toHaveBeenCalledWith(
      Buffer.from("SCRM module"),
      SourceFormat.S3M
    );

    const updated = await loadTrack(track.id);
    expect(updated.fullTrackMp3Url).not.toBe("tracks/old_full.mp3");
    expect(fakeStorage.objects.has(updated.fullTrackMp3Url!)).toBe(true);
    expect(updated.duration).toBeCloseTo(3.5, 1);
    expect(updated.waveformData.length).toBeGreaterThan(0);
    // The cached FLAC was rendered from the previous audio
    expect(updated.fullTrackFlacUrl).toBeNull();
    expect(updated.flacConversionStatus).toBe(
      AudioFileConversionStatus.NOT_STARTED
    );

    // The same stems, with their names and stats, but new audio
    expect(updated.stems.map((stem) => stem.id)).toEqual(
      stems.map((stem) => stem.id)
    );
    expect(updated.stems.map((stem) => stem.name)).toEqual([
      "Track 01",
      "Track 02",
    ]);
    expect(updated.stems[0].totalPlays).toBe(7);
    for (const stem of updated.stems) {
      expect(stem.mp3Url).toMatch(/^stems\//);
      expect(fakeStorage.objects.has(stem.mp3Url!)).toBe(true);
      expect(stem.wavUrl).toBeNull();
      expect(stem.wavConversionStatus).toBe(
        AudioFileConversionStatus.NOT_STARTED
      );
    }
    expect(updated.stems.map((stem) => stem.duration)).toEqual([
      expect.closeTo(3.5, 1),
      expect.closeTo(3.2, 1),
    ]);

    // Charged for the new audio (4 + 4 + 4 seconds) instead of what was
    // charged for the old (19, its totalQuotaSeconds)
    expect(updated.fullTrackQuotaSeconds).toBe(4);
    expect(updated.stems.map((stem) => stem.quotaSeconds)).toEqual([4, 4]);
    expect(updated.totalQuotaSeconds).toBe(12);
    expect(result.quotaSecondsChange).toBe(-7);
    const owner = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(owner.currentUsedQuotaSeconds).toBe(93);

    // The previous audio is deleted, and the original kept
    expect(fakeStorage.deleted.sort()).toEqual([
      "stems/old_1.mp3",
      "stems/old_1.wav",
      "stems/old_2.mp3",
      "tracks/old_full.flac",
      "tracks/old_full.mp3",
    ]);
    expect(fakeStorage.objects.has(ORIGINAL)).toBe(true);
  });

  it("changes and uploads nothing on a dry run", async () => {
    const { track } = await createConvertedTrack();
    const before = await loadTrack(track.id);
    const objectsBefore = [...fakeStorage.objects.keys()].sort();

    const result = await rerenderTrack(track.id, { dryRun: true });

    expect(result).toMatchObject({ dryRun: true, stemCount: 2 });
    expect(fakeConverters.convertModuleToWAV).toHaveBeenCalled();
    expect(await loadTrack(track.id)).toEqual(before);
    expect([...fakeStorage.objects.keys()].sort()).toEqual(objectsBefore);
    expect(fakeStorage.deleted).toEqual([]);
  });

  it("refuses a render whose stem count differs from the track's", async () => {
    const { track } = await createConvertedTrack();
    await createStem(track, { name: "Track 03", mp3Url: "stems/old_3.mp3" });
    const before = await loadTrack(track.id);

    await expect(rerenderTrack(track.id)).rejects.toThrow(
      "The render has 2 stems, but track"
    );

    expect(await loadTrack(track.id)).toEqual(before);
    expect(fakeConverters.convertWAVToMP3).not.toHaveBeenCalled();
  });

  it("removes what it uploaded and keeps the previous audio if it fails", async () => {
    const { track } = await createConvertedTrack();
    const before = await loadTrack(track.id);
    // The full track and first stem upload; the second stem fails
    fakeConverters.convertWAVToMP3
      .mockImplementationOnce(async () => Buffer.from("mp3"))
      .mockImplementationOnce(async () => Buffer.from("mp3"))
      .mockRejectedValueOnce(new Error("lame failed"));

    await expect(rerenderTrack(track.id)).rejects.toThrow("lame failed");

    expect(await loadTrack(track.id)).toEqual(before);
    expect(fakeStorage.deleted).toHaveLength(2);
    expect(fakeStorage.deleted.every((key) => !key.includes("old"))).toBe(true);
    expect(fakeStorage.objects.has("tracks/old_full.mp3")).toBe(true);
  });

  it("refuses tracks that are forks or have forks, as their audio may be shared", async () => {
    const { user, track } = await createConvertedTrack();
    await createTrack(user, {
      isFork: true,
      forkedFromId: track.id,
      originalUrl: ORIGINAL,
    });

    await expect(rerenderTrack(track.id)).rejects.toThrow("fork");

    const fork = await createTrack(user, {
      isFork: true,
      originalFormat: SourceFormat.S3M,
      originalUrl: ORIGINAL,
    });
    await expect(rerenderTrack(fork.id)).rejects.toThrow("fork");
    expect(fakeConverters.convertModuleToWAV).not.toHaveBeenCalled();
  });

  it("refuses tracks that aren't converted modules", async () => {
    const user = await createUser();
    const unconverted = await createTrack(user, {
      originalUrl: createUpload("song.xm"),
    });
    const wav = await createTrack(user, {
      originalFormat: SourceFormat.WAV,
      originalUrl: "originals/1-song.wav",
    });

    await expect(rerenderTrack(unconverted.id)).rejects.toThrow(
      "hasn't been converted"
    );
    await expect(rerenderTrack(wav.id)).rejects.toThrow("not a module format");
    await expect(rerenderTrack("no-such-track")).rejects.toThrow("not found");
    expect(fakeConverters.convertModuleToWAV).not.toHaveBeenCalled();
  });
});
