import request from "supertest";
import { describe, expect, it } from "vitest";
import { NotificationType } from "@wavtopia/core-storage";
import { createApp } from "../../src/app";
import { prisma } from "../../src/lib/prisma";
import {
  authHeader,
  createStem,
  createTrack,
  createUser,
  mockMediaService,
} from "./factories";
import { fakeStorage } from "./fakeStorage";

const app = createApp();

// Explicit creation times, since "oldest" decides who inherits a charge
const at = (minutes: number) => new Date(Date.UTC(2026, 0, 1, 0, minutes));

const usage = async (id: string) =>
  (await prisma.user.findUniqueOrThrow({ where: { id } }))
    .currentUsedQuotaSeconds;
const stemQuota = async (id: string) =>
  (await prisma.stem.findUniqueOrThrow({ where: { id } })).quotaSeconds;
const track = (id: string) => prisma.track.findUniqueOrThrow({ where: { id } });
// (Charges passed on when tracks are deleted are tested with the media
// service's deletion job.)
const notifications = (userId: string) =>
  prisma.notification.findMany({
    where: { userId, type: NotificationType.STORAGE_CHARGE_TRANSFERRED },
  });

describe("passing on the charge for a deleted stem's audio", () => {
  it("passes a deleted stem's charge to the oldest fork still using it", async () => {
    const owner = await createUser({ currentUsedQuotaSeconds: 100 });
    // The original here is itself a fork, so its stems can be deleted
    const upstream = await createTrack(owner, { createdAt: at(0) });
    const original = await createTrack(owner, {
      createdAt: at(1),
      isFork: true,
      forkedFromId: upstream.id,
      totalQuotaSeconds: 40,
    });
    const stem = await createStem(original, {
      index: 0,
      mp3Url: "stems/mine.mp3",
      duration: 40,
      quotaSeconds: 40,
    });
    await createStem(original, { index: 1 });
    const older = await createUser({ currentUsedQuotaSeconds: 10 });
    const newer = await createUser({ currentUsedQuotaSeconds: 10 });
    const newerFork = await createTrack(newer, {
      createdAt: at(3),
      isFork: true,
      forkedFromId: original.id,
    });
    const olderFork = await createTrack(older, {
      createdAt: at(2),
      isFork: true,
      forkedFromId: original.id,
    });
    const newerStem = await createStem(newerFork, { mp3Url: stem.mp3Url });
    const olderStem = await createStem(olderFork, { mp3Url: stem.mp3Url });
    mockMediaService();

    const res = await request(app)
      .delete(`/api/track/${original.id}/stem/${stem.id}`)
      .set(authHeader(owner));

    expect(res.status).toBe(200);
    // The owner is refunded, and the file stays for the forks
    expect(await usage(owner.id)).toBe(60);
    expect(fakeStorage.deleted).toEqual([]);
    // The oldest fork now pays for it
    expect(await stemQuota(olderStem.id)).toBe(40);
    expect((await track(olderFork.id)).totalQuotaSeconds).toBe(40);
    expect(await usage(older.id)).toBe(50);
    const [notification] = await notifications(older.id);
    expect(notification.metadata).toEqual({
      trackId: olderFork.id,
      seconds: 40,
    });
    // The other fork is unaffected
    expect(await stemQuota(newerStem.id)).toBe(0);
    expect(await usage(newer.id)).toBe(10);
    expect(await notifications(newer.id)).toEqual([]);
  });

  it("doesn't pass on anything when an uncharged copy of a stem is deleted", async () => {
    const owner = await createUser();
    const original = await createTrack(owner, { createdAt: at(0) });
    const stem = await createStem(original, {
      mp3Url: "stems/shared.mp3",
      quotaSeconds: 30,
    });
    const forker = await createUser({ currentUsedQuotaSeconds: 10 });
    const fork = await createTrack(forker, {
      createdAt: at(1),
      isFork: true,
      forkedFromId: original.id,
    });
    const forkStem = await createStem(fork, { index: 0, mp3Url: stem.mp3Url });
    await createStem(fork, { index: 1 });
    mockMediaService();

    const res = await request(app)
      .delete(`/api/track/${fork.id}/stem/${forkStem.id}`)
      .set(authHeader(forker));

    expect(res.status).toBe(200);
    expect(await usage(forker.id)).toBe(10);
    expect(await stemQuota(stem.id)).toBe(30);
    expect(await notifications(owner.id)).toEqual([]);
  });
});
