import { describe, expect, it } from "vitest";
import { NotificationType, TrackStatus } from "@wavtopia/core-storage";
import { prisma } from "../../src/services/queue/common";
import { stemProcessingProcessor } from "../../src/services/queue/stem-processing-queue";
import { trackDeletionProcessor } from "../../src/services/queue/track-deletion-queue";
import { createJob } from "../support/bullmq";
import { createWav, sine } from "../support/wav";
import { fakeConverters, fakeStorage } from "./fakes";
import { createStem, createTrack, createUpload, createUser } from "./factories";

// Explicit creation times, since "oldest" decides who inherits a charge
const at = (minutes: number) => new Date(Date.UTC(2026, 0, 1, 0, minutes));

const usage = async (id: string) =>
  (await prisma.user.findUniqueOrThrow({ where: { id } }))
    .currentUsedQuotaSeconds;
const stemQuota = async (id: string) =>
  (await prisma.stem.findUniqueOrThrow({ where: { id } })).quotaSeconds;
const track = (id: string) => prisma.track.findUniqueOrThrow({ where: { id } });
const notifications = (userId: string) =>
  prisma.notification.findMany({
    where: { userId, type: NotificationType.STORAGE_CHARGE_TRANSFERRED },
  });
const deleteTracks = (...trackIds: string[]) =>
  trackDeletionProcessor(createJob({ trackIds }) as any);

/**
 * An original track with two charged stems and a charged full track, forked
 * twice, with the forks sharing the original's audio. The original is
 * pending deletion.
 */
async function originalWithForks() {
  const owner = await createUser({ currentUsedQuotaSeconds: 100 });
  const original = await createTrack(owner, {
    createdAt: at(0),
    status: TrackStatus.PENDING_DELETION,
    fullTrackMp3Url: "tracks/original.mp3",
    duration: 50,
    fullTrackQuotaSeconds: 50,
    totalQuotaSeconds: 100,
  });
  const stems = [
    await createStem(original, {
      index: 0,
      mp3Url: "stems/a.mp3",
      duration: 30,
      quotaSeconds: 30,
    }),
    await createStem(original, {
      index: 1,
      mp3Url: "stems/b.mp3",
      duration: 20,
      quotaSeconds: 20,
    }),
  ];

  const forkers = [];
  const forks = [];
  const forkStems = [];
  // The second fork is created first, so is the oldest
  for (const minutes of [2, 1]) {
    const forker = await createUser({ currentUsedQuotaSeconds: 10 });
    const fork = await createTrack(forker, {
      createdAt: at(minutes),
      isFork: true,
      forkedFromId: original.id,
      fullTrackMp3Url: "tracks/original.mp3",
      duration: 50,
      totalQuotaSeconds: 0,
    });
    forkStems.push(
      await Promise.all(
        stems.map((stem) =>
          createStem(fork, { index: stem.index, mp3Url: stem.mp3Url })
        )
      )
    );
    forkers.push(forker);
    forks.push(fork);
  }

  return { owner, original, forkers, forks, forkStems };
}

describe("trackDeletionProcessor quota", () => {
  it("refunds the owner when the track is deleted (not when it's marked)", async () => {
    const owner = await createUser({ currentUsedQuotaSeconds: 300 });
    const a = await createTrack(owner, {
      status: TrackStatus.PENDING_DELETION,
      totalQuotaSeconds: 100,
    });
    const b = await createTrack(owner, {
      status: TrackStatus.PENDING_DELETION,
      totalQuotaSeconds: 150,
    });

    await deleteTracks(a.id, b.id);

    expect(await usage(owner.id)).toBe(50);
  });

  it("doesn't push usage below zero", async () => {
    const owner = await createUser({ currentUsedQuotaSeconds: 50 });
    const a = await createTrack(owner, {
      status: TrackStatus.PENDING_DELETION,
      totalQuotaSeconds: 100,
    });

    await deleteTracks(a.id);

    expect(await usage(owner.id)).toBe(0);
  });

  it("doesn't refund a track that couldn't be deleted", async () => {
    const owner = await createUser({ currentUsedQuotaSeconds: 300 });
    const a = await createTrack(owner, {
      status: TrackStatus.PENDING_DELETION,
      fullTrackMp3Url: "tracks/stuck.mp3",
      totalQuotaSeconds: 100,
    });
    const { fakeStorageModule } = await import("./fakes");
    fakeStorageModule.deleteFile.mockRejectedValue(new Error("minio down"));

    try {
      await expect(deleteTracks(a.id)).rejects.toThrow(
        /Failed to delete files/
      );
    } finally {
      fakeStorageModule.deleteFile.mockReset();
      fakeStorageModule.deleteFile.mockImplementation(async (key: string) => {
        fakeStorage.objects.delete(key);
        fakeStorage.deleted.push(key);
      });
    }

    expect(await usage(owner.id)).toBe(300);
    expect((await track(a.id)).status).toBe(TrackStatus.PENDING_DELETION);
  }, 30000);

  it("passes the track's charges to the oldest fork, notifying once", async () => {
    const { owner, original, forkers, forks, forkStems } =
      await originalWithForks();

    await deleteTracks(original.id);

    expect(await usage(owner.id)).toBe(0);
    // The files stay for the forks
    expect(fakeStorage.deleted).toEqual([]);
    // The oldest fork inherits both stems and the full track
    expect(await stemQuota(forkStems[1][0].id)).toBe(30);
    expect(await stemQuota(forkStems[1][1].id)).toBe(20);
    expect((await track(forks[1].id)).fullTrackQuotaSeconds).toBe(50);
    expect((await track(forks[1].id)).totalQuotaSeconds).toBe(100);
    expect(await usage(forkers[1].id)).toBe(110);
    const sent = await notifications(forkers[1].id);
    expect(sent).toHaveLength(1);
    expect(sent[0].metadata).toEqual({ trackId: forks[1].id, seconds: 100 });
    // The other fork is unaffected
    expect(await stemQuota(forkStems[0][0].id)).toBe(0);
    expect((await track(forks[0].id)).totalQuotaSeconds).toBe(0);
    expect(await usage(forkers[0].id)).toBe(10);
    expect(await notifications(forkers[0].id)).toEqual([]);
  });

  it("passes charges to a fork that is itself pending deletion, which still stores the audio", async () => {
    const { original, forkers, forks } = await originalWithForks();
    await prisma.track.update({
      where: { id: forks[1].id },
      data: { status: TrackStatus.PENDING_DELETION },
    });

    await deleteTracks(original.id);

    expect((await track(forks[1].id)).totalQuotaSeconds).toBe(100);
    expect(await usage(forkers[1].id)).toBe(110);

    // ...and are refunded (and passed on again) when it's deleted
    await deleteTracks(forks[1].id);

    expect(await usage(forkers[1].id)).toBe(10);
    expect((await track(forks[0].id)).totalQuotaSeconds).toBe(100);
    expect(await usage(forkers[0].id)).toBe(110);
  });

  it("doesn't pass charges between tracks deleted together", async () => {
    const { owner, original, forkers, forks } = await originalWithForks();
    await prisma.track.updateMany({
      where: { id: { in: forks.map((fork) => fork.id) } },
      data: { status: TrackStatus.PENDING_DELETION },
    });

    await deleteTracks(original.id, forks[0].id, forks[1].id);

    expect(await usage(owner.id)).toBe(0);
    expect(await usage(forkers[0].id)).toBe(10);
    expect(await usage(forkers[1].id)).toBe(10);
    expect(await notifications(forkers[0].id)).toEqual([]);
    expect(await notifications(forkers[1].id)).toEqual([]);
    expect(fakeStorage.deleted.sort()).toEqual([
      "stems/a.mp3",
      "stems/b.mp3",
      "tracks/original.mp3",
    ]);
  });

  it("doesn't pass on a charge when another track already pays for the audio", async () => {
    const { original, forks, forkers, forkStems } = await originalWithForks();
    // The newer fork already pays for the first stem (e.g. legacy data)
    await prisma.stem.update({
      where: { id: forkStems[0][0].id },
      data: { quotaSeconds: 30 },
    });

    await deleteTracks(original.id);

    expect(await stemQuota(forkStems[1][0].id)).toBe(0);
    // The oldest fork still inherits the other stem and the full track
    expect((await track(forks[1].id)).totalQuotaSeconds).toBe(70);
    expect(await usage(forkers[1].id)).toBe(80);
  });

  it("finds tracks sharing the audio through any of its files, e.g. only a WAV", async () => {
    const owner = await createUser({ currentUsedQuotaSeconds: 30 });
    const original = await createTrack(owner, {
      createdAt: at(0),
      status: TrackStatus.PENDING_DELETION,
      totalQuotaSeconds: 30,
    });
    await createStem(original, {
      mp3Url: null,
      wavUrl: "stems/legacy.wav",
      quotaSeconds: 30,
    });
    const forker = await createUser();
    const fork = await createTrack(forker, {
      createdAt: at(1),
      isFork: true,
      forkedFromId: original.id,
    });
    const forkStem = await createStem(fork, {
      mp3Url: null,
      wavUrl: "stems/legacy.wav",
    });

    await deleteTracks(original.id);

    expect(await stemQuota(forkStem.id)).toBe(30);
    expect(await usage(forker.id)).toBe(30);
  });
});

describe("stemProcessingProcessor quota", () => {
  it("uses the stem's current charge, which may have changed since the job started", async () => {
    const owner = await createUser();
    const original = await createTrack(owner, { createdAt: at(0) });
    // The original still uses the shared audio, but (as if the charge had
    // just been passed on from it) no longer pays for it
    const originalStem = await createStem(original, {
      mp3Url: "stems/shared.mp3",
      quotaSeconds: 0,
    });
    const forker = await createUser({ currentUsedQuotaSeconds: 100 });
    const fork = await createTrack(forker, {
      createdAt: at(1),
      isFork: true,
      forkedFromId: original.id,
    });
    const stem = await createStem(fork, {
      mp3Url: "stems/shared.mp3",
      duration: 10,
    });
    const upload = createUpload("new.wav", createWav({ samples: sine(4) }));

    // While the new audio is being converted, the charge for the shared
    // audio is passed on to the stem being replaced
    fakeConverters.convertWAVToMP3.mockImplementationOnce(
      async (_wav: Buffer, kbps: number) => {
        await prisma.stem.update({
          where: { id: stem.id },
          data: { quotaSeconds: 10 },
        });
        await prisma.track.update({
          where: { id: fork.id },
          data: { totalQuotaSeconds: 10 },
        });
        await prisma.user.update({
          where: { id: forker.id },
          data: { currentUsedQuotaSeconds: 110 },
        });
        return Buffer.from(`mp3@${kbps}`);
      }
    );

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

    // The forker is refunded the inherited charge and charged for the new
    // audio, and the inherited charge passes on to the oldest track still
    // using the shared audio
    expect(await usage(forker.id)).toBe(104);
    expect((await track(fork.id)).totalQuotaSeconds).toBe(4);
    expect(await stemQuota(originalStem.id)).toBe(10);
    expect(await usage(owner.id)).toBe(10);
  });
});
