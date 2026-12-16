import { describe, expect, it } from "vitest";
import {
  AudioFileConversionStatus,
  SourceFormat,
} from "@wavtopia/core-storage";
import { prisma } from "../../src/services/queue/common";
import { rerenderTrack } from "../../src/services/rerender-track";
import { fakeConverters, fakeStorage, moduleFixture } from "./fakes";
import { createStem, createTrack, createUpload, createUser } from "./factories";

const ORIGINAL = "originals/1-four.mod";
// four.mod's length, which its full track and each stem render to
const SECONDS = 15.46;

/**
 * A converted module track rendered by the old tools, with stems for channels
 * 1 and 2 (four.mod also has sound on channel 4) and some cached WAV/FLAC
 * files. "Track 01" has no recorded channel, as stems rendered before
 * channels were recorded don't. Its owner was charged 19 seconds for it: less
 * than its parts' charges add up to (20), as older tracks charged with
 * different rounding are in production. totalQuotaSeconds is what deleting
 * the track refunds.
 */
async function createConvertedTrack(
  overrides: Parameters<typeof createTrack>[1] = {}
) {
  const user = await createUser({ currentUsedQuotaSeconds: 100 });
  fakeStorage.objects.set(ORIGINAL, moduleFixture("four.mod"));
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
    originalFormat: SourceFormat.MOD,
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
      channel: 1,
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
  it("replaces the audio in place with a libopenmpt render, matching stems by channel", async () => {
    const { user, track, stems } = await createConvertedTrack();

    const result = await rerenderTrack(track.id);

    expect(fakeConverters.convertModuleToWAV).toHaveBeenCalledWith(
      moduleFixture("four.mod")
    );

    const updated = await loadTrack(track.id);
    expect(updated.fullTrackMp3Url).not.toBe("tracks/old_full.mp3");
    expect(fakeStorage.objects.has(updated.fullTrackMp3Url!)).toBe(true);
    expect(updated.duration).toBeCloseTo(SECONDS, 1);
    expect(updated.waveformData.length).toBeGreaterThan(0);
    // How it was rendered, for the browser player
    expect(updated.renderEngine).toMatch(/^libopenmpt-/);
    expect(updated.seekCheckpoints).toEqual([
      { order: expect.any(Number), row: expect.any(Number), frame: expect.any(Number) },
    ]);
    // The cached FLAC was rendered from the previous audio
    expect(updated.fullTrackFlacUrl).toBeNull();
    expect(updated.flacConversionStatus).toBe(
      AudioFileConversionStatus.NOT_STARTED
    );

    // The same stems, with their names and stats, but new audio; and a new
    // stem for channel 4, which had none
    expect(updated.stems.map((stem) => stem.id).slice(0, 2)).toEqual(
      stems.map((stem) => stem.id)
    );
    expect(
      updated.stems.map((stem) => [stem.index, stem.name, stem.channel])
    ).toEqual([
      [0, "Track 01", 0],
      [1, "Track 02", 1],
      [2, "Track 04", 3],
    ]);
    expect(updated.stems[0].totalPlays).toBe(7);
    for (const stem of updated.stems) {
      expect(stem.mp3Url).toMatch(/^stems\//);
      expect(fakeStorage.objects.has(stem.mp3Url!)).toBe(true);
      expect(stem.wavUrl).toBeNull();
      expect(stem.wavConversionStatus).toBe(
        AudioFileConversionStatus.NOT_STARTED
      );
      expect(stem.duration).toBeCloseTo(SECONDS, 1);
    }
    expect(result).toMatchObject({
      stemsUpdated: 2,
      stemsAdded: ["Track 04"],
      stemsUnmatched: [],
    });

    // Charged for the new audio (16 seconds each for the full track and 3
    // stems) instead of what was charged for the old (19, its
    // totalQuotaSeconds)
    expect(updated.fullTrackQuotaSeconds).toBe(16);
    expect(updated.stems.map((stem) => stem.quotaSeconds)).toEqual([16, 16, 16]);
    expect(updated.totalQuotaSeconds).toBe(64);
    expect(result.quotaSecondsChange).toBe(45);
    const owner = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(owner.currentUsedQuotaSeconds).toBe(145);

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

    expect(result).toMatchObject({
      dryRun: true,
      stemsUpdated: 2,
      stemsAdded: ["Track 04"],
      stemsUnmatched: [],
    });
    expect(fakeConverters.convertModuleToWAV).toHaveBeenCalled();
    expect(await loadTrack(track.id)).toEqual(before);
    expect([...fakeStorage.objects.keys()].sort()).toEqual(objectsBefore);
    expect(fakeStorage.deleted).toEqual([]);
  });

  it("leaves a stem whose channel has no sound in the new render as it was", async () => {
    const { track } = await createConvertedTrack();
    fakeStorage.objects.set("stems/old_3.mp3", Buffer.from("old"));
    // four.mod's channel 3 is empty
    const silent = await createStem(track, {
      name: "Track 03",
      mp3Url: "stems/old_3.mp3",
      duration: 5,
      quotaSeconds: 5,
      totalPlays: 2,
    });

    const result = await rerenderTrack(track.id);

    expect(result.stemsUnmatched).toEqual(["Track 03"]);
    expect(result.stemsAdded).toEqual(["Track 04"]);
    const kept = await prisma.stem.findUniqueOrThrow({ where: { id: silent.id } });
    expect(kept).toMatchObject({
      mp3Url: "stems/old_3.mp3",
      quotaSeconds: 5,
      totalPlays: 2,
      channel: null,
    });
    expect(fakeStorage.objects.has("stems/old_3.mp3")).toBe(true);
    // Its charge stays in the track's total
    expect((await loadTrack(track.id)).totalQuotaSeconds).toBe(64 + 5);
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
      originalFormat: SourceFormat.MOD,
      originalUrl: ORIGINAL,
    });
    await expect(rerenderTrack(fork.id)).rejects.toThrow("fork");
    expect(fakeConverters.convertModuleToWAV).not.toHaveBeenCalled();
  });

  it("refuses a track with a stem whose channel it can't tell", async () => {
    const { track } = await createConvertedTrack();
    // It may be channel 4, which would then get a second stem
    const renamed = await createStem(track, {
      name: "Bass",
      mp3Url: "stems/old_4.mp3",
    });

    await expect(rerenderTrack(track.id)).rejects.toThrow('"Bass"');
    expect(fakeConverters.convertModuleToWAV).not.toHaveBeenCalled();

    // Its name doesn't matter once its channel is recorded
    await prisma.stem.update({
      where: { id: renamed.id },
      data: { channel: 3 },
    });
    expect(await rerenderTrack(track.id)).toMatchObject({
      stemsUpdated: 3,
      stemsAdded: [],
      stemsUnmatched: [],
    });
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
