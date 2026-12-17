import { beforeEach, describe, expect, it, vi } from "vitest";

const coreStorage = vi.hoisted(() => ({
  updateUserStorage: vi.fn(),
  actualUpdateUserStorage: undefined as any,
}));
vi.mock("@wavtopia/core-storage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@wavtopia/core-storage")>();
  coreStorage.actualUpdateUserStorage = actual.updateUserStorage;
  return { ...actual, updateUserStorage: coreStorage.updateUserStorage };
});

beforeEach(() => {
  coreStorage.updateUserStorage.mockImplementation(
    coreStorage.actualUpdateUserStorage
  );
});
import {
  AudioFileConversionStatus,
  NotificationType,
  SourceFormat,
  TrackStatus,
} from "@wavtopia/core-storage";
import { prisma } from "../../src/services/queue/common";
import { trackConversionProcessor } from "../../src/services/queue/track-conversion-queue";
import { audioProcessingProcessor } from "../../src/services/queue/audio-processing-queue";
import { stemProcessingProcessor } from "../../src/services/queue/stem-processing-queue";
import { fullTrackReplacementProcessor } from "../../src/services/queue/full-track-replacement-queue";
import { trackRegenerationProcessor } from "../../src/services/queue/track-regeneration-queue";
import { audioFileConversionProcessor } from "../../src/services/queue/audio-file-conversion-queue";
import { trackDeletionProcessor } from "../../src/services/queue/track-deletion-queue";
import { fileCleanupProcessor } from "../../src/services/queue/file-cleanup-queue";
import { createJob } from "../support/bullmq";
import { createWav, sine } from "../support/wav";
import { fakeConverters, fakeStorage, moduleFixture } from "./fakes";
import { convertModuleChannelToWAV } from "../../src/services/module-converter";
import {
  createStem,
  createTrack,
  createUpload,
  createUser,
  uploadExists,
} from "./factories";

async function getUser(id: string) {
  return prisma.user.findUniqueOrThrow({ where: { id } });
}

async function getTrack(id: string) {
  return prisma.track.findUniqueOrThrow({
    where: { id },
    include: { stems: { orderBy: { index: "asc" } } },
  });
}

describe("trackConversionProcessor", () => {
  it("converts a module, charges whole seconds of quota and removes the local upload", async () => {
    const user = await createUser();
    const original = createUpload("song.mod", moduleFixture("four.mod"));
    const track = await createTrack(user, {
      originalFormat: SourceFormat.MOD,
      originalUrl: original,
    });

    await trackConversionProcessor(createJob({ trackId: track.id }) as any);

    const updated = await getTrack(track.id);
    expect(updated.originalUrl).toMatch(/^originals\//);
    expect(updated.fullTrackMp3Url).toMatch(/^tracks\//);
    expect(updated.duration).toBeCloseTo(15.46, 1);
    // A stem for each channel with sound: four.mod's third is empty
    expect(
      updated.stems.map((stem) => [stem.index, stem.name, stem.channel])
    ).toEqual([
      [0, "Track 01", 0],
      [1, "Track 02", 1],
      [2, "Track 04", 3],
    ]);
    // 15.46 seconds is rounded up (the quota columns are integers), for the
    // full track and each stem
    expect(updated.totalQuotaSeconds).toBe(64);
    expect(updated.fullTrackQuotaSeconds).toBe(16);
    expect(updated.stems.map((stem) => stem.quotaSeconds)).toEqual([16, 16, 16]);
    expect((await getUser(user.id)).currentUsedQuotaSeconds).toBe(64);
    expect(uploadExists(original)).toBe(false);
  });

  it("records how the module was rendered, for the browser player", async () => {
    const user = await createUser();
    const original = createUpload("song.mod", moduleFixture("four.mod"));
    const track = await createTrack(user, {
      originalFormat: SourceFormat.MOD,
      originalUrl: original,
    });

    await trackConversionProcessor(createJob({ trackId: track.id }) as any);

    const updated = await getTrack(track.id);
    expect(updated.renderEngine).toMatch(/^libopenmpt-0\.8\.10\+/);
    // A checkpoint about every 10 seconds, at the start of a row
    const checkpoints = updated.seekCheckpoints as {
      order: number;
      row: number;
      frame: number;
    }[];
    expect(checkpoints).toHaveLength(1);
    expect(checkpoints[0].frame).toBeGreaterThanOrEqual(441000);
    expect(checkpoints[0].frame).toBeLessThan(441000 + 0.12 * 44100);
  });

  it("renders a mono module's audio in mono", async () => {
    const user = await createUser();
    const original = createUpload("song.s3m", moduleFixture("mono.s3m"));
    const track = await createTrack(user, {
      originalFormat: SourceFormat.S3M,
      originalUrl: original,
    });

    await trackConversionProcessor(createJob({ trackId: track.id }) as any);

    // The WAVs encoded as MP3s (the full track, then each stem) have one
    // channel
    const wavChannels = fakeConverters.convertWAVToMP3.mock.calls.map(
      ([wav]) => (wav as Buffer).readUInt16LE(22)
    );
    expect(wavChannels).toEqual([1, 1, 1, 1]);
    expect((await getTrack(track.id)).stems).toHaveLength(3);
  });

  it("keeps the local upload and removes partial uploads when it fails, so it can be retried", async () => {
    const user = await createUser();
    const original = createUpload("song.mod", moduleFixture("four.mod"));
    const track = await createTrack(user, {
      originalFormat: SourceFormat.MOD,
      originalUrl: original,
    });
    fakeConverters.convertModuleToWAV.mockRejectedValueOnce(
      new Error("conversion failed")
    );

    await expect(
      trackConversionProcessor(createJob({ trackId: track.id }) as any)
    ).rejects.toThrow("conversion failed");

    expect(uploadExists(original)).toBe(true);
    expect(fakeStorage.objects.size).toBe(0);
    expect((await getTrack(track.id)).originalUrl).toBe(original);

    // A retry succeeds
    await trackConversionProcessor(createJob({ trackId: track.id }) as any);
    expect((await getTrack(track.id)).fullTrackMp3Url).toMatch(/^tracks\//);
  });

  it("rolls back the track update if the quota update fails", async () => {
    const user = await createUser();
    const original = createUpload("song.mod", moduleFixture("four.mod"));
    const track = await createTrack(user, {
      originalFormat: SourceFormat.MOD,
      originalUrl: original,
    });
    coreStorage.updateUserStorage.mockRejectedValueOnce(new Error("db error"));

    await expect(
      trackConversionProcessor(createJob({ trackId: track.id }) as any)
    ).rejects.toThrow("db error");

    const unchanged = await getTrack(track.id);
    expect(unchanged.originalUrl).toBe(original);
    expect(unchanged.fullTrackMp3Url).toBeNull();
    expect(unchanged.stems).toHaveLength(0);
    expect(fakeStorage.objects.size).toBe(0);
  });

  it("only uploads the original when the user is over quota", async () => {
    const user = await createUser({ isOverQuota: true });
    const original = createUpload("song.xm");
    const track = await createTrack(user, { originalUrl: original });

    await trackConversionProcessor(createJob({ trackId: track.id }) as any);

    const updated = await getTrack(track.id);
    expect(updated.originalUrl).toMatch(/^originals\//);
    expect(updated.fullTrackMp3Url).toBeNull();
    expect(fakeConverters.convertModuleToWAV).not.toHaveBeenCalled();
    expect(uploadExists(original)).toBe(false);
  });
});

describe("audioProcessingProcessor", () => {
  it("processes a WAV track and its stems in one go, setting totalQuotaSeconds", async () => {
    const user = await createUser();
    const original = createUpload("song.wav", createWav({ samples: sine(4) }));
    const stemUpload = createUpload("drums.wav", createWav({ samples: sine(1.5) }));
    const cover = createUpload("cover.png", "png");
    const track = await createTrack(user, {
      originalFormat: SourceFormat.WAV,
      originalUrl: original,
      coverArt: cover,
    });

    await audioProcessingProcessor(
      createJob({
        trackId: track.id,
        stemFiles: [
          {
            url: stemUpload,
            size: 1,
            originalName: "drums.wav",
            metadata: { name: "Drums", type: "audio" },
          },
        ],
      }) as any
    );

    const updated = await getTrack(track.id);
    expect(updated.originalUrl).toBeNull();
    expect(updated.fullTrackFlacUrl).toMatch(/^tracks\//);
    expect(updated.coverArt).toMatch(/^covers\//);
    expect(updated.isFlacSource).toBe(true);
    expect(updated.duration).toBeCloseTo(4);
    expect(updated.stems.map((s) => s.name)).toEqual(["Drums"]);
    expect(updated.totalQuotaSeconds).toBe(6); // ceil(4 + 1.5)
    expect((await getUser(user.id)).currentUsedQuotaSeconds).toBe(6);
    // All local uploads are removed once processed
    for (const url of [original, stemUpload, cover]) {
      expect(uploadExists(url)).toBe(false);
    }
  });

  it("skips a stem that fails, removing its upload, and charges only for what was processed", async () => {
    const user = await createUser();
    const original = createUpload("song.wav", createWav({ samples: sine(4) }));
    const badStem = createUpload("bad.wav", "not a wav");
    const track = await createTrack(user, {
      originalFormat: SourceFormat.WAV,
      originalUrl: original,
    });

    await audioProcessingProcessor(
      createJob({
        trackId: track.id,
        stemFiles: [
          {
            url: badStem,
            size: 1,
            originalName: "bad.wav",
            metadata: { name: "Bad", type: "audio" },
          },
        ],
      }) as any
    );

    const updated = await getTrack(track.id);
    expect(updated.stems).toHaveLength(0);
    expect(updated.totalQuotaSeconds).toBe(4);
    expect(uploadExists(badStem)).toBe(false);
  });

  it("removes all local uploads, including stems, when the user is over quota", async () => {
    const user = await createUser({ isOverQuota: true });
    const original = createUpload("song.wav");
    const stemUpload = createUpload("drums.wav");
    const track = await createTrack(user, {
      originalFormat: SourceFormat.WAV,
      originalUrl: original,
    });

    await audioProcessingProcessor(
      createJob({
        trackId: track.id,
        stemFiles: [
          {
            url: stemUpload,
            size: 1,
            originalName: "drums.wav",
            metadata: { name: "Drums", type: "audio" },
          },
        ],
      }) as any
    );

    expect(uploadExists(original)).toBe(false);
    expect(uploadExists(stemUpload)).toBe(false);
  });

  it("keeps the uploads for a retry if processing fails", async () => {
    const user = await createUser();
    const original = createUpload("song.wav", createWav({ samples: sine(1) }));
    const track = await createTrack(user, {
      originalFormat: SourceFormat.WAV,
      originalUrl: original,
    });
    fakeConverters.convertWAVToMP3.mockRejectedValueOnce(new Error("lame failed"));

    await expect(
      audioProcessingProcessor(createJob({ trackId: track.id }) as any)
    ).rejects.toThrow("lame failed");

    expect(uploadExists(original)).toBe(true);
    expect(fakeStorage.objects.size).toBe(0);
    expect((await getTrack(track.id)).originalUrl).toBe(original);
  });
});

describe("stemProcessingProcessor", () => {
  async function forkWithStem(stemOverrides = {}) {
    const owner = await createUser();
    const forker = await createUser({ currentUsedQuotaSeconds: 100 });
    const source = await createTrack(owner);
    const upstreamStem = await createStem(source, {
      mp3Url: "stems/upstream.mp3",
      flacUrl: "stems/upstream.flac",
      duration: 10,
    });
    const fork = await createTrack(forker, {
      isFork: true,
      forkedFromId: source.id,
      totalQuotaSeconds: 0,
    });
    const stem = await createStem(fork, {
      index: upstreamStem.index,
      mp3Url: "stems/upstream.mp3",
      flacUrl: "stems/upstream.flac",
      duration: 10,
      ...stemOverrides,
    });
    return { forker, fork, stem };
  }

  it("charges the full new duration when replacing a stem shared with upstream, without deleting upstream files", async () => {
    const { forker, fork, stem } = await forkWithStem();
    const upload = createUpload("new.wav", createWav({ samples: sine(2.5) }));

    await stemProcessingProcessor(
      createJob({
        stemId: stem.id,
        stemFileUrl: upload,
        stemFileName: "new.wav",
        trackId: fork.id,
        userId: forker.id,
        operation: "replace_stem",
      }) as any
    );

    expect(fakeStorage.deleted).toEqual([]);
    expect((await getUser(forker.id)).currentUsedQuotaSeconds).toBe(103);
    expect((await getTrack(fork.id)).totalQuotaSeconds).toBe(3);
    expect(
      (await prisma.stem.findUniqueOrThrow({ where: { id: stem.id } }))
        .quotaSeconds
    ).toBe(3);
    expect(uploadExists(upload)).toBe(false);
  });

  it("no longer treats a replaced stem as a channel of the module", async () => {
    const { forker, fork, stem } = await forkWithStem({ channel: 2 });

    await stemProcessingProcessor(
      createJob({
        stemId: stem.id,
        stemFileUrl: createUpload("new.wav", createWav({ samples: sine(1) })),
        stemFileName: "new.wav",
        trackId: fork.id,
        userId: forker.id,
        operation: "replace_stem",
      }) as any
    );

    const replaced = await prisma.stem.findUniqueOrThrow({
      where: { id: stem.id },
    });
    expect(replaced.channel).toBeNull();
    expect(replaced.flacUrl).not.toBeNull();
  });

  it("doesn't refund a shared stem that has its own WAV from a conversion", async () => {
    const { forker, fork, stem } = await forkWithStem({
      wavUrl: "stems/fork-conversion.wav",
    });
    const upload = createUpload("new.wav", createWav({ samples: sine(2.5) }));

    await stemProcessingProcessor(
      createJob({
        stemId: stem.id,
        stemFileUrl: upload,
        stemFileName: "new.wav",
        trackId: fork.id,
        userId: forker.id,
        operation: "replace_stem",
      }) as any
    );

    // Charged for the new audio, with nothing refunded for the shared stem
    expect((await getUser(forker.id)).currentUsedQuotaSeconds).toBe(103);
    // Only the fork's own WAV is deleted
    expect(fakeStorage.deleted).toEqual(["stems/fork-conversion.wav"]);
  });

  it("converts the WAV (not the FLAC) to MP3", async () => {
    const { forker, fork, stem } = await forkWithStem();
    const wav = createWav({ samples: sine(1) });
    const upload = createUpload("new.wav", wav);

    await stemProcessingProcessor(
      createJob({
        stemId: stem.id,
        stemFileUrl: upload,
        stemFileName: "new.wav",
        trackId: fork.id,
        userId: forker.id,
        operation: "replace_stem",
      }) as any
    );

    expect(fakeConverters.convertWAVToMP3).toHaveBeenCalledWith(wav, 192);
  });

  it("refunds the previous duration and deletes the previous files when replacing the user's own stem", async () => {
    const { forker, fork, stem } = await forkWithStem({
      mp3Url: "stems/mine.mp3",
      flacUrl: "stems/mine.flac",
      duration: 10,
      quotaSeconds: 10,
    });
    await prisma.track.update({
      where: { id: fork.id },
      data: { totalQuotaSeconds: 10 },
    });
    const upload = createUpload("shorter.wav", createWav({ samples: sine(4) }));

    await stemProcessingProcessor(
      createJob({
        stemId: stem.id,
        stemFileUrl: upload,
        stemFileName: "shorter.wav",
        trackId: fork.id,
        userId: forker.id,
        operation: "replace_stem",
      }) as any
    );

    // A shorter replacement reduces usage
    expect((await getUser(forker.id)).currentUsedQuotaSeconds).toBe(94);
    expect((await getTrack(fork.id)).totalQuotaSeconds).toBe(4);
    expect(fakeStorage.deleted.sort()).toEqual(["stems/mine.flac", "stems/mine.mp3"]);
  });

  it("passes the previous audio's charge to the oldest fork still using it", async () => {
    const owner = await createUser({ currentUsedQuotaSeconds: 100 });
    const original = await createTrack(owner, {
      createdAt: new Date("2026-01-01T00:00:00Z"),
      totalQuotaSeconds: 10,
    });
    const stem = await createStem(original, {
      mp3Url: "stems/orig.mp3",
      flacUrl: "stems/orig.flac",
      duration: 10,
      quotaSeconds: 10,
    });
    const forker = await createUser({ currentUsedQuotaSeconds: 5 });
    const fork = await createTrack(forker, {
      createdAt: new Date("2026-01-01T00:01:00Z"),
      isFork: true,
      forkedFromId: original.id,
    });
    const forkStem = await createStem(fork, {
      mp3Url: "stems/orig.mp3",
      flacUrl: "stems/orig.flac",
      duration: 10,
    });
    const upload = createUpload("new.wav", createWav({ samples: sine(4) }));

    await stemProcessingProcessor(
      createJob({
        stemId: stem.id,
        stemFileUrl: upload,
        stemFileName: "new.wav",
        trackId: original.id,
        userId: owner.id,
        operation: "replace_stem",
      }) as any
    );

    // The owner pays for the new audio instead of the old
    expect((await getUser(owner.id)).currentUsedQuotaSeconds).toBe(94);
    expect((await getTrack(original.id)).totalQuotaSeconds).toBe(4);
    // The fork, which still uses the old audio, now pays for it
    expect(
      (await prisma.stem.findUniqueOrThrow({ where: { id: forkStem.id } }))
        .quotaSeconds
    ).toBe(10);
    expect((await getTrack(fork.id)).totalQuotaSeconds).toBe(10);
    expect((await getUser(forker.id)).currentUsedQuotaSeconds).toBe(15);
    expect(
      await prisma.notification.count({
        where: {
          userId: forker.id,
          type: NotificationType.STORAGE_CHARGE_TRANSFERRED,
        },
      })
    ).toBe(1);
    expect(fakeStorage.deleted).toEqual([]);
  });

  it("queues a track regeneration", async () => {
    const { forker, fork, stem } = await forkWithStem();
    const upload = createUpload("new.wav", createWav({ samples: sine(1) }));
    const result = await stemProcessingProcessor(
      createJob({
        stemId: stem.id,
        stemFileUrl: upload,
        stemFileName: "new.wav",
        trackId: fork.id,
        userId: forker.id,
        operation: "add_stem",
      }) as any
    );
    expect(result.trackRegenerationJobId).toEqual(expect.any(String));
  });

  it("fails before uploading anything if the stem doesn't exist, keeping the upload", async () => {
    const user = await createUser();
    const track = await createTrack(user);
    const upload = createUpload("new.wav", createWav({ samples: sine(1) }));
    await expect(
      stemProcessingProcessor(
        createJob({
          stemId: "00000000-0000-0000-0000-000000000000",
          stemFileUrl: upload,
          stemFileName: "new.wav",
          trackId: track.id,
          userId: user.id,
          operation: "replace_stem",
        }) as any
      )
    ).rejects.toThrow(/not found/);
    expect(fakeStorage.objects.size).toBe(0);
    expect(uploadExists(upload)).toBe(true);
  });
});

describe("fullTrackReplacementProcessor", () => {
  it("rejects a replacement that would exceed the user's quota and notifies them", async () => {
    const user = await createUser({
      freeQuotaSeconds: 10,
      currentUsedQuotaSeconds: 9,
    });
    const track = await createTrack(user, {
      isFork: true,
      fullTrackMp3Url: "tracks/old.mp3",
    });
    const upload = createUpload("long.wav", createWav({ samples: sine(5) }));

    const result = await fullTrackReplacementProcessor(
      createJob({ trackId: track.id, audioFileUrl: upload }) as any
    );

    expect(result).toMatchObject({ status: "rejected_over_quota" });
    expect((await getTrack(track.id)).fullTrackMp3Url).toBe("tracks/old.mp3");
    expect(fakeStorage.objects.size).toBe(0);
    expect(uploadExists(upload)).toBe(false);
    const notifications = await prisma.notification.findMany({
      where: { userId: user.id },
    });
    expect(notifications).toEqual([
      expect.objectContaining({ type: NotificationType.STORAGE_QUOTA_WARNING }),
    ]);
  });

  it("replaces the audio, applying negative quota changes and keeping upstream files", async () => {
    const owner = await createUser();
    const forker = await createUser({ currentUsedQuotaSeconds: 50 });
    const source = await createTrack(owner, {
      fullTrackMp3Url: "tracks/upstream.mp3",
    });
    const fork = await createTrack(forker, {
      isFork: true,
      forkedFromId: source.id,
      fullTrackMp3Url: "tracks/mine.mp3",
      fullTrackFlacUrl: "tracks/mine.flac",
      duration: 20,
      totalQuotaSeconds: 20,
      fullTrackQuotaSeconds: 20,
    });
    const upload = createUpload("new.wav", createWav({ samples: sine(5) }));

    await fullTrackReplacementProcessor(
      createJob({ trackId: fork.id, audioFileUrl: upload }) as any
    );

    const updated = await getTrack(fork.id);
    expect(updated.fullTrackMp3Url).not.toBe("tracks/mine.mp3");
    expect(updated.totalQuotaSeconds).toBe(5);
    expect(updated.fullTrackQuotaSeconds).toBe(5);
    expect((await getUser(forker.id)).currentUsedQuotaSeconds).toBe(35);
    expect(fakeStorage.deleted.sort()).toEqual(["tracks/mine.flac", "tracks/mine.mp3"]);
    expect(uploadExists(upload)).toBe(false);
  });

  it("keeps the upload for a retry if processing fails", async () => {
    const user = await createUser();
    const track = await createTrack(user, { isFork: true });
    const upload = createUpload("new.wav", "not a wav");
    await expect(
      fullTrackReplacementProcessor(
        createJob({ trackId: track.id, audioFileUrl: upload }) as any
      )
    ).rejects.toThrow();
    expect(uploadExists(upload)).toBe(true);
  });
});

describe("trackRegenerationProcessor", () => {
  it("never deletes the upstream track's files when regenerating a fork", async () => {
    const owner = await createUser();
    const forker = await createUser();
    const source = await createTrack(owner, {
      fullTrackMp3Url: "tracks/upstream.mp3",
      fullTrackFlacUrl: "tracks/upstream.flac",
    });
    const fork = await createTrack(forker, {
      isFork: true,
      forkedFromId: source.id,
      fullTrackMp3Url: "tracks/upstream.mp3",
      fullTrackFlacUrl: "tracks/upstream.flac",
      duration: 3,
    });
    fakeStorage.objects.set("stems/a.flac", Buffer.from("flac"));
    await createStem(fork, { flacUrl: "stems/a.flac" });

    await trackRegenerationProcessor(
      createJob({ trackId: fork.id, reason: "stem_deleted" }) as any
    );

    expect(fakeStorage.deleted).toEqual([]);
    const updated = await getTrack(fork.id);
    expect(updated.fullTrackFlacUrl).not.toBe("tracks/upstream.flac");
    // The regenerated audio is the fork owner's
    expect(updated.totalQuotaSeconds).toBe(2);
    expect((await getUser(forker.id)).currentUsedQuotaSeconds).toBe(2);
  });

  it("deletes the fork's own previous files once replaced", async () => {
    const user = await createUser();
    const fork = await createTrack(user, {
      isFork: true,
      fullTrackMp3Url: "tracks/mine.mp3",
      fullTrackFlacUrl: "tracks/mine.flac",
    });
    fakeStorage.objects.set("stems/a.flac", Buffer.from("flac"));
    await createStem(fork, { flacUrl: "stems/a.flac" });

    await trackRegenerationProcessor(
      createJob({ trackId: fork.id, reason: "stem_updated" }) as any
    );

    expect(fakeStorage.deleted.sort()).toEqual(["tracks/mine.flac", "tracks/mine.mp3"]);
  });

  it("keeps previous files that a fork of the track still uses", async () => {
    const user = await createUser();
    // Only forks are regenerated
    const track = await createTrack(user, {
      isFork: true,
      fullTrackMp3Url: "tracks/mine.mp3",
      fullTrackFlacUrl: "tracks/mine.flac",
    });
    await createTrack(await createUser(), {
      isFork: true,
      forkedFromId: track.id,
      fullTrackMp3Url: "tracks/mine.mp3",
      fullTrackFlacUrl: "tracks/mine.flac",
    });
    fakeStorage.objects.set("stems/a.flac", Buffer.from("flac"));
    await createStem(track, { flacUrl: "stems/a.flac" });

    await trackRegenerationProcessor(
      createJob({ trackId: track.id, reason: "stem_updated" }) as any
    );

    expect(fakeStorage.deleted).toEqual([]);
  });

  it("passes the previous full track's charge to a fork still using it", async () => {
    const owner = await createUser({ currentUsedQuotaSeconds: 100 });
    // Only forks are regenerated, so this is a fork with its own full track
    const original = await createTrack(owner, {
      isFork: true,
      fullTrackMp3Url: "tracks/orig.mp3",
      fullTrackFlacUrl: "tracks/orig.flac",
      duration: 30,
      fullTrackQuotaSeconds: 30,
      totalQuotaSeconds: 30,
    });
    const forker = await createUser();
    const fork = await createTrack(forker, {
      isFork: true,
      forkedFromId: original.id,
      fullTrackMp3Url: "tracks/orig.mp3",
      fullTrackFlacUrl: "tracks/orig.flac",
      duration: 30,
    });
    fakeStorage.objects.set("stems/a.flac", Buffer.from("flac"));
    await createStem(original, { flacUrl: "stems/a.flac" });

    await trackRegenerationProcessor(
      createJob({ trackId: original.id, reason: "stem_updated" }) as any
    );

    expect(fakeStorage.deleted).toEqual([]);
    const updated = await getTrack(fork.id);
    expect(updated.fullTrackQuotaSeconds).toBe(30);
    expect(updated.totalQuotaSeconds).toBe(30);
    expect((await getUser(forker.id)).currentUsedQuotaSeconds).toBe(30);
    // The owner was refunded the old full track, and charged the new one
    expect((await getTrack(original.id)).fullTrackQuotaSeconds).toBe(2);
    expect((await getUser(owner.id)).currentUsedQuotaSeconds).toBe(72);
  });

  it("detects the source format from the extension, not a substring", async () => {
    const user = await createUser();
    const fork = await createTrack(user, { isFork: true });
    // A FLAC whose name contains ".wav"
    fakeStorage.objects.set("stems/1-my.wav_mix.flac", Buffer.from("flac"));
    await createStem(fork, { flacUrl: "stems/1-my.wav_mix.flac" });

    await trackRegenerationProcessor(
      createJob({ trackId: fork.id, reason: "stem_updated" }) as any
    );

    expect(fakeConverters.convertAudioToFormat).toHaveBeenCalledWith(
      Buffer.from("flac"),
      "wav"
    );
  });
});

describe("audioFileConversionProcessor", () => {
  it("converts to FLAC from the WAV source", async () => {
    const user = await createUser();
    const wav = createWav({ samples: sine(1) });
    fakeStorage.objects.set("tracks/full.wav", wav);
    const track = await createTrack(user, {
      originalFormat: SourceFormat.WAV,
      fullTrackWavUrl: "tracks/full.wav",
      fullTrackFlacUrl: null,
    });

    await audioFileConversionProcessor(
      createJob({ trackId: track.id, type: "full", format: "flac" }) as any
    );

    expect(fakeConverters.convertAudioToFormat).toHaveBeenCalledWith(wav, "flac");
    const updated = await getTrack(track.id);
    expect(updated.flacConversionStatus).toBe(AudioFileConversionStatus.COMPLETED);
    expect(updated.fullTrackFlacUrl).toMatch(/^tracks\//);
  });

  it("converts S3M modules", async () => {
    const user = await createUser();
    fakeStorage.objects.set("originals/song.s3m", moduleFixture("mono.s3m"));
    const track = await createTrack(user, {
      originalFormat: SourceFormat.S3M,
      originalUrl: "originals/song.s3m",
    });

    await audioFileConversionProcessor(
      createJob({ trackId: track.id, type: "full", format: "wav" }) as any
    );

    expect(fakeConverters.convertModuleToWAV).toHaveBeenCalled();
    expect((await getTrack(track.id)).wavConversionStatus).toBe(
      AudioFileConversionStatus.COMPLETED
    );
  });

  it("renders a module stem from its channel", async () => {
    const user = await createUser();
    const module = moduleFixture("four.mod");
    fakeStorage.objects.set("originals/song.mod", module);
    const track = await createTrack(user, {
      originalFormat: SourceFormat.MOD,
      originalUrl: "originals/song.mod",
    });
    // A stem with its channel recorded, and one from before channels were,
    // which is matched by its name
    const recorded = await createStem(track, { name: "Track 04", channel: 3 });
    const named = await createStem(track, { name: "Track 02" });

    for (const stem of [recorded, named]) {
      await audioFileConversionProcessor(
        createJob({
          trackId: track.id,
          type: "stem",
          stemId: stem.id,
          format: "wav",
        }) as any
      );
    }

    expect(fakeConverters.convertModuleToWAV).not.toHaveBeenCalled();
    expect(fakeConverters.convertAudioToFormat.mock.calls).toEqual([
      [await convertModuleChannelToWAV(module, 3), "wav"],
      [await convertModuleChannelToWAV(module, 1), "wav"],
    ]);
    const stems = await prisma.stem.findMany({
      where: { trackId: track.id },
      orderBy: { index: "asc" },
    });
    expect(stems.map((stem) => stem.wavConversionStatus)).toEqual([
      AudioFileConversionStatus.COMPLETED,
      AudioFileConversionStatus.COMPLETED,
    ]);
  });

  it("renders a fork's renamed stem from the channel of the stem it was copied from", async () => {
    const user = await createUser();
    const module = moduleFixture("four.mod");
    fakeStorage.objects.set("originals/song.mod", module);
    const overrides = {
      originalFormat: SourceFormat.MOD,
      originalUrl: "originals/song.mod",
    };
    const source = await createTrack(user, overrides);
    await createStem(source, { name: "Track 02", mp3Url: "stems/2.mp3" });
    await createStem(source, { name: "Track 04", mp3Url: "stems/4.mp3" });
    const fork = await createTrack(user, {
      ...overrides,
      isFork: true,
      forkedFromId: source.id,
    });
    // Renamed, one of them to a name that looks like another channel's
    const lead = await createStem(fork, { name: "Lead", mp3Url: "stems/4.mp3" });
    const misleading = await createStem(fork, {
      name: "Track 01",
      mp3Url: "stems/2.mp3",
    });

    for (const stem of [lead, misleading]) {
      await audioFileConversionProcessor(
        createJob({
          trackId: fork.id,
          type: "stem",
          stemId: stem.id,
          format: "flac",
        }) as any
      );
    }

    expect(fakeConverters.convertAudioToFormat.mock.calls).toEqual([
      [await convertModuleChannelToWAV(module, 3), "flac"],
      [await convertModuleChannelToWAV(module, 1), "flac"],
    ]);
  });

  it("fails rather than guess the channel of a module stem", async () => {
    const user = await createUser();
    fakeStorage.objects.set("originals/song.mod", moduleFixture("four.mod"));
    const track = await createTrack(user, {
      originalFormat: SourceFormat.MOD,
      originalUrl: "originals/song.mod",
      isFork: true,
    });
    // The track it was copied from is gone, and the name may have been changed
    const stem = await createStem(track, {
      name: "Track 01",
      mp3Url: "stems/4.mp3",
    });

    await expect(
      audioFileConversionProcessor(
        createJob({
          trackId: track.id,
          type: "stem",
          stemId: stem.id,
          format: "wav",
        }) as any
      )
    ).rejects.toThrow("Can't tell which module channel");
    expect(fakeConverters.convertAudioToFormat).not.toHaveBeenCalled();
  });

  it("finds a renamed stem's channel from its MP3 when the source track is gone", async () => {
    const user = await createUser();
    const module = moduleFixture("four.mod");
    fakeStorage.objects.set("originals/song.mod", module);
    const fork = await createTrack(user, {
      originalFormat: SourceFormat.MOD,
      originalUrl: "originals/song.mod",
      isFork: true,
    });
    const stem = await createStem(fork, {
      name: "Track 01",
      mp3Url: "stems/1765000000000-Song_Track_04.mp3",
    });

    await audioFileConversionProcessor(
      createJob({
        trackId: fork.id,
        type: "stem",
        stemId: stem.id,
        format: "wav",
      }) as any
    );

    expect(fakeConverters.convertAudioToFormat.mock.calls).toEqual([
      [await convertModuleChannelToWAV(module, 3), "wav"],
    ]);
  });

  it("never replaces a FLAC that's already there, such as an uploaded stem's", async () => {
    const user = await createUser();
    fakeStorage.objects.set("originals/song.mod", moduleFixture("four.mod"));
    const fork = await createTrack(user, {
      originalFormat: SourceFormat.MOD,
      originalUrl: "originals/song.mod",
      isFork: true,
      fullTrackFlacUrl: "tracks/mixed.flac",
      isFlacSource: true,
    });
    const stem = await createStem(fork, {
      name: "Track 04",
      mp3Url: "stems/mine.mp3",
      flacUrl: "stems/mine.flac",
      isFlacSource: true,
    });

    for (const target of [
      { type: "stem", stemId: stem.id },
      { type: "full" },
    ]) {
      await audioFileConversionProcessor(
        createJob({ trackId: fork.id, format: "flac", ...target }) as any
      );
    }

    expect(fakeConverters.convertAudioToFormat).not.toHaveBeenCalled();
    const track = await getTrack(fork.id);
    expect(track.fullTrackFlacUrl).toBe("tracks/mixed.flac");
    expect(track.flacConversionStatus).toBe(AudioFileConversionStatus.COMPLETED);
    expect(
      await prisma.stem.findUniqueOrThrow({ where: { id: stem.id } })
    ).toMatchObject({
      flacUrl: "stems/mine.flac",
      flacConversionStatus: AudioFileConversionStatus.COMPLETED,
    });
  });

  it.each(["stem", "full"] as const)(
    "doesn't replace new audio (%s) uploaded while it was converting",
    async (type) => {
      const user = await createUser();
      fakeStorage.objects.set("originals/song.mod", moduleFixture("four.mod"));
      const track = await createTrack(user, {
        originalFormat: SourceFormat.MOD,
        originalUrl: "originals/song.mod",
        fullTrackMp3Url: "tracks/old.mp3",
        isFork: true,
      });
      const stem = await createStem(track, { channel: 3, mp3Url: "stems/old.mp3" });
      const getTarget = async () => {
        if (type === "full") {
          const { fullTrackFlacUrl, flacConversionStatus } = await getTrack(track.id);
          return { flacUrl: fullTrackFlacUrl, flacConversionStatus };
        }
        const { flacUrl, flacConversionStatus } =
          await prisma.stem.findUniqueOrThrow({ where: { id: stem.id } });
        return { flacUrl, flacConversionStatus };
      };
      fakeConverters.convertAudioToFormat.mockImplementationOnce(async () => {
        const reset = {
          isFlacSource: true,
          flacConversionStatus: AudioFileConversionStatus.NOT_STARTED,
        };
        if (type === "full") {
          await prisma.track.update({
            where: { id: track.id },
            data: {
              ...reset,
              fullTrackMp3Url: "tracks/new.mp3",
              fullTrackFlacUrl: "tracks/new.flac",
            },
          });
        } else {
          await prisma.stem.update({
            where: { id: stem.id },
            data: {
              ...reset,
              channel: null,
              mp3Url: "stems/new.mp3",
              flacUrl: "stems/new.flac",
            },
          });
        }
        return Buffer.from("converted from the old audio");
      });
      const newFlac = type === "full" ? "tracks/new.flac" : "stems/new.flac";
      const run = () =>
        audioFileConversionProcessor(
          createJob(
            {
              trackId: track.id,
              type,
              stemId: type === "stem" ? stem.id : undefined,
              format: "flac",
            },
            { attempts: 3 }
          ) as any
        );

      await expect(run()).rejects.toThrow("audio was replaced");
      expect(await getTarget()).toEqual({
        flacUrl: newFlac,
        flacConversionStatus: AudioFileConversionStatus.NOT_STARTED,
      });
      // What it converted is removed
      expect(fakeStorage.deleted).toHaveLength(1);
      expect([...fakeStorage.objects.keys()]).toEqual(["originals/song.mod"]);

      // The retry finds the new audio
      await run();
      expect(await getTarget()).toEqual({
        flacUrl: newFlac,
        flacConversionStatus: AudioFileConversionStatus.COMPLETED,
      });
    }
  );

  it("doesn't render uploaded audio from the module if its FLAC is missing", async () => {
    const user = await createUser();
    fakeStorage.objects.set("originals/song.mod", moduleFixture("four.mod"));
    const fields = {
      originalFormat: SourceFormat.MOD,
      originalUrl: "originals/song.mod",
      isFork: true,
    };
    const fork = await createTrack(user, {
      ...fields,
      fullTrackMp3Url: "tracks/mixed.mp3",
      isFlacSource: true,
    });
    const uploaded = await createStem(fork, {
      name: "Track 04",
      mp3Url: "stems/1765000000000-My_Track_04.mp3",
      isFlacSource: true,
    });
    // A fork of it from before isFlacSource was copied
    const olderFork = await createTrack(user, {
      ...fields,
      fullTrackMp3Url: "tracks/mixed.mp3",
    });
    const copied = await createStem(olderFork, {
      name: "Track 04",
      mp3Url: uploaded.mp3Url,
    });

    for (const data of [
      { trackId: fork.id, type: "full" },
      { trackId: fork.id, type: "stem", stemId: uploaded.id },
      { trackId: olderFork.id, type: "full" },
      { trackId: olderFork.id, type: "stem", stemId: copied.id },
    ]) {
      await expect(
        audioFileConversionProcessor(
          createJob({ ...data, format: "wav" }) as any
        )
      ).rejects.toThrow(/source FLAC file is missing|is uploaded audio/);
    }
    expect(fakeConverters.convertAudioToFormat).not.toHaveBeenCalled();
  });

  it("only marks the conversion as failed on the final attempt", async () => {
    const user = await createUser();
    const track = await createTrack(user, {
      originalFormat: SourceFormat.XM,
      originalUrl: "originals/missing.xm",
    });

    await expect(
      audioFileConversionProcessor(
        createJob(
          { trackId: track.id, type: "full", format: "wav" },
          { attemptsMade: 0 }
        ) as any
      )
    ).rejects.toThrow();
    expect((await getTrack(track.id)).wavConversionStatus).toBe(
      AudioFileConversionStatus.IN_PROGRESS
    );

    await expect(
      audioFileConversionProcessor(
        createJob(
          { trackId: track.id, type: "full", format: "wav" },
          { attemptsMade: 2 }
        ) as any
      )
    ).rejects.toThrow();
    expect((await getTrack(track.id)).wavConversionStatus).toBe(
      AudioFileConversionStatus.FAILED
    );
  });

  it("fails a stem conversion without a stem ID", async () => {
    const user = await createUser();
    const track = await createTrack(user);
    await expect(
      audioFileConversionProcessor(
        createJob({ trackId: track.id, type: "stem", format: "wav" }) as any
      )
    ).rejects.toThrow(/stem ID/);
  });
});

describe("trackDeletionProcessor", () => {
  it("deletes a track's files, except those shared with active tracks", async () => {
    const owner = await createUser();
    const other = await createUser();
    const source = await createTrack(owner, {
      status: TrackStatus.PENDING_DELETION,
      fullTrackMp3Url: "tracks/shared.mp3",
      fullTrackFlacUrl: "tracks/own.flac",
    });
    await createStem(source, { mp3Url: "stems/shared.mp3" });
    const fork = await createTrack(other, {
      forkedFromId: source.id,
      isFork: true,
      fullTrackMp3Url: "tracks/shared.mp3",
    });
    await createStem(fork, { mp3Url: "stems/shared.mp3" });

    await trackDeletionProcessor(createJob({ trackIds: [source.id] }) as any);

    expect(fakeStorage.deleted).toEqual(["tracks/own.flac"]);
    const deleted = await getTrack(source.id);
    expect(deleted.status).toBe(TrackStatus.DELETED);
  });

  it("deletes shared files once every track using them is deleted", async () => {
    const owner = await createUser();
    const a = await createTrack(owner, {
      status: TrackStatus.PENDING_DELETION,
      fullTrackMp3Url: "tracks/shared.mp3",
    });
    const b = await createTrack(owner, {
      status: TrackStatus.PENDING_DELETION,
      fullTrackMp3Url: "tracks/shared.mp3",
    });

    await trackDeletionProcessor(createJob({ trackIds: [a.id, b.id] }) as any);

    expect(fakeStorage.deleted).toEqual(["tracks/shared.mp3"]);
  });

  it("fails the job (so it's retried) when files can't be deleted, leaving the track pending", async () => {
    const owner = await createUser();
    const track = await createTrack(owner, {
      status: TrackStatus.PENDING_DELETION,
      fullTrackMp3Url: "tracks/a.mp3",
    });
    const { fakeStorageModule } = await import("./fakes");
    fakeStorageModule.deleteFile.mockRejectedValue(new Error("minio down"));

    try {
      const run = trackDeletionProcessor(createJob({ trackIds: [track.id] }) as any);
      await expect(run).rejects.toThrow(/Failed to delete files/);
    } finally {
      fakeStorageModule.deleteFile.mockReset();
      fakeStorageModule.deleteFile.mockImplementation(async (key: string) => {
        fakeStorage.objects.delete(key);
        fakeStorage.deleted.push(key);
      });
    }

    expect((await getTrack(track.id)).status).toBe(TrackStatus.PENDING_DELETION);
  }, 30000);
});

describe("fileCleanupProcessor", () => {
  const old = new Date(Date.now() - 30 * 24 * 3600 * 1000);

  it("removes old generated WAV/FLAC files but never a FLAC source", async () => {
    const user = await createUser();
    const generated = await createTrack(user, {
      fullTrackWavUrl: "tracks/gen.wav",
      wavLastRequestedAt: old,
      fullTrackFlacUrl: "tracks/gen.flac",
      flacLastRequestedAt: old,
    });
    const regenerated = await createTrack(user, {
      isFlacSource: true,
      fullTrackFlacUrl: "tracks/source.flac",
      flacLastRequestedAt: old,
    });

    await fileCleanupProcessor(createJob({ type: "scheduled-cleanup" }) as any);

    expect(fakeStorage.deleted.sort()).toEqual(["tracks/gen.flac", "tracks/gen.wav"]);
    expect((await getTrack(generated.id)).fullTrackWavUrl).toBeNull();
    expect((await getTrack(regenerated.id)).fullTrackFlacUrl).toBe(
      "tracks/source.flac"
    );
  });

  it("keeps files that are still used by another track", async () => {
    const user = await createUser();
    const a = await createTrack(user, {
      fullTrackWavUrl: "tracks/shared.wav",
      wavLastRequestedAt: old,
    });
    await createTrack(user, {
      isFork: true,
      forkedFromId: a.id,
      fullTrackWavUrl: "tracks/shared.wav",
      wavLastRequestedAt: new Date(),
    });

    await fileCleanupProcessor(createJob({ type: "scheduled-cleanup" }) as any);

    expect(fakeStorage.deleted).toEqual([]);
    expect((await getTrack(a.id)).fullTrackWavUrl).toBeNull();
  });

  it("does not delete recently requested files", async () => {
    const user = await createUser();
    await createTrack(user, {
      fullTrackWavUrl: "tracks/recent.wav",
      wavLastRequestedAt: new Date(),
    });
    await fileCleanupProcessor(createJob({ type: "scheduled-cleanup" }) as any);
    expect(fakeStorage.deleted).toEqual([]);
  });

  it("queues the next batch after the last processed track", async () => {
    const user = await createUser();
    for (let i = 0; i < 51; i++) {
      await createTrack(user, {
        fullTrackWavUrl: `tracks/${i}.wav`,
        wavLastRequestedAt: old,
      });
    }
    const { fileCleanupQueue } = await import(
      "../../src/services/queue/file-cleanup-queue"
    );

    const result = await fileCleanupProcessor(
      createJob({ type: "scheduled-cleanup" }) as any
    );

    expect(result).toMatchObject({ fullTrackWav: 50, hasMoreTracks: true });
    const queued = (fileCleanupQueue as any).jobs;
    expect(queued).toHaveLength(1);
    const ids = (await prisma.track.findMany({ orderBy: { id: "asc" } })).map(
      (t) => t.id
    );
    expect(queued[0].data.afterTrackId).toBe(ids[49]);
    expect(queued[0].data.thresholdDate).toEqual(expect.any(String));

    // The next batch picks up the remaining track
    const next = await fileCleanupProcessor(
      createJob(queued[0].data) as any
    );
    expect(next).toMatchObject({ fullTrackWav: 1, hasMoreTracks: false });
  });

  it("reports failures without failing the job, leaving the file reference in place", async () => {
    const user = await createUser();
    const track = await createTrack(user, {
      fullTrackWavUrl: "tracks/a.wav",
      wavLastRequestedAt: old,
    });
    const { fakeStorageModule } = await import("./fakes");
    fakeStorageModule.deleteFile.mockRejectedValue(new Error("minio down"));

    let result;
    try {
      result = await fileCleanupProcessor(
        createJob({ type: "scheduled-cleanup" }) as any
      );
    } finally {
      fakeStorageModule.deleteFile.mockReset();
      fakeStorageModule.deleteFile.mockImplementation(async (key: string) => {
        fakeStorage.objects.delete(key);
        fakeStorage.deleted.push(key);
      });
    }

    expect(result).toMatchObject({ failures: 1 });
    expect((await getTrack(track.id)).fullTrackWavUrl).toBe("tracks/a.wav");
  }, 30000);
});
