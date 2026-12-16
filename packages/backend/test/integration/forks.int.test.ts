import fs from "fs";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { LicenseType } from "@wavtopia/core-storage";
import { createApp } from "../../src/app";
import { prisma } from "../../src/lib/prisma";
import {
  authHeader,
  createAdmin,
  createStem,
  createTrack,
  createUser,
  getLicense,
  mockMediaService,
} from "./factories";
import { fakeStorage } from "./fakeStorage";

const app = createApp();

function uploadsOnDisk() {
  return fs.readdirSync(process.env.UPLOAD_DIR!);
}

async function createFork(
  source: { id: string },
  user: { id: string },
  overrides: Parameters<typeof createTrack>[1] = {}
) {
  return createTrack(user, {
    isFork: true,
    forkedFromId: source.id,
    ...overrides,
  });
}

describe("POST /api/track/:id/fork", () => {
  it("forks a public track, copying stems without charging quota", async () => {
    const owner = await createUser();
    const forker = await createUser();
    const source = await createTrack(owner, {
      isPublic: true,
      totalQuotaSeconds: 300,
      duration: 120,
    });
    await createStem(source, { duration: 60 });
    await createStem(source, { duration: 60 });

    const res = await request(app)
      .post(`/api/track/${source.id}/fork`)
      .set(authHeader(forker))
      .send({});

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      isFork: true,
      forkedFromId: source.id,
      userId: forker.id,
      title: `${source.title} (Fork)`,
      isPublic: false,
      totalQuotaSeconds: 0,
    });
    expect(res.body.stems).toHaveLength(2);
    expect(
      (await prisma.track.findUniqueOrThrow({ where: { id: source.id } }))
        .forkCount
    ).toBe(1);
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: forker.id } }))
        .currentUsedQuotaSeconds
    ).toBe(0);
  });

  it("copies how a module track was rendered: engine, seek checkpoints and stem channels", async () => {
    const owner = await createUser();
    const forker = await createUser();
    const checkpoints = [{ order: 2, row: 16, frame: 441123 }];
    const source = await createTrack(owner, {
      isPublic: true,
      renderEngine: "libopenmpt-0.8.10+1",
      seekCheckpoints: checkpoints,
    });
    await createStem(source, { name: "Track 01", channel: 0 });
    await createStem(source, { name: "Track 03", channel: 2 });

    const res = await request(app)
      .post(`/api/track/${source.id}/fork`)
      .set(authHeader(forker))
      .send({});

    expect(res.status).toBe(201);
    const fork = await prisma.track.findUniqueOrThrow({
      where: { id: res.body.id },
      include: { stems: { orderBy: { index: "asc" } } },
    });
    expect(fork.renderEngine).toBe("libopenmpt-0.8.10+1");
    expect(fork.seekCheckpoints).toEqual(checkpoints);
    expect(fork.stems.map((stem) => stem.channel)).toEqual([0, 2]);
  });

  it("copies whether a FLAC is the source, so that it isn't cleaned up", async () => {
    const owner = await createUser();
    const source = await createTrack(owner, {
      isPublic: true,
      fullTrackFlacUrl: "tracks/mixed.flac",
      isFlacSource: true,
    });
    await createStem(source, { flacUrl: "stems/mine.flac", isFlacSource: true });
    await createStem(source, { flacUrl: "stems/converted.flac" });

    const res = await request(app)
      .post(`/api/track/${source.id}/fork`)
      .set(authHeader(await createUser()))
      .send({});

    expect(res.status).toBe(201);
    const fork = await prisma.track.findUniqueOrThrow({
      where: { id: res.body.id },
      include: { stems: { orderBy: { index: "asc" } } },
    });
    expect(fork.isFlacSource).toBe(true);
    expect(fork.stems.map((stem) => stem.isFlacSource)).toEqual([true, false]);
  });

  it("leaves the render fields empty when forking a track rendered before them", async () => {
    const owner = await createUser();
    const forker = await createUser();
    const source = await createTrack(owner, { isPublic: true });
    await createStem(source);

    const res = await request(app)
      .post(`/api/track/${source.id}/fork`)
      .set(authHeader(forker))
      .send({});

    expect(res.status).toBe(201);
    const fork = await prisma.track.findUniqueOrThrow({
      where: { id: res.body.id },
      include: { stems: true },
    });
    expect(fork.renderEngine).toBeNull();
    expect(fork.seekCheckpoints).toBeNull();
    expect(fork.stems[0].channel).toBeNull();
  });

  it("refuses to fork a private track the user can't access", async () => {
    const owner = await createUser();
    const forker = await createUser();
    const source = await createTrack(owner);
    const res = await request(app)
      .post(`/api/track/${source.id}/fork`)
      .set(authHeader(forker))
      .send({});
    expect(res.status).toBe(403);
  });

  it("allows forking a private track shared with the user", async () => {
    const owner = await createUser();
    const forker = await createUser();
    const source = await createTrack(owner);
    await prisma.trackShare.create({
      data: { trackId: source.id, userId: forker.id },
    });
    const res = await request(app)
      .post(`/api/track/${source.id}/fork`)
      .set(authHeader(forker))
      .send({});
    expect(res.status).toBe(201);
  });

  it.each([LicenseType.CC_BY_ND, LicenseType.ALL_RIGHTS_RESERVED])(
    "refuses to fork another user's track licensed %s",
    async (type) => {
      const owner = await createUser();
      const forker = await createUser();
      const license = await getLicense(type);
      const source = await createTrack(owner, {
        isPublic: true,
        licenseId: license.id,
      });
      const res = await request(app)
        .post(`/api/track/${source.id}/fork`)
        .set(authHeader(forker))
        .send({});
      expect(res.status).toBe(403);
      expect(res.body.message).toMatch(/license/i);
    }
  );

  it("lets the owner fork their own no-derivatives track", async () => {
    const owner = await createUser();
    const license = await getLicense(LicenseType.CC_BY_ND);
    const source = await createTrack(owner, { licenseId: license.id });
    const res = await request(app)
      .post(`/api/track/${source.id}/fork`)
      .set(authHeader(owner))
      .send({});
    expect(res.status).toBe(201);
  });

  it("returns 400 for invalid fork data", async () => {
    const owner = await createUser();
    const source = await createTrack(owner, { isPublic: true });
    const res = await request(app)
      .post(`/api/track/${source.id}/fork`)
      .set(authHeader(owner))
      .send({ title: "" });
    expect(res.status).toBe(400);
  });
});

describe("GET /api/track/:id/forks", () => {
  it("never shows private forks to anonymous users", async () => {
    const owner = await createUser();
    const other = await createUser();
    const source = await createTrack(owner, { isPublic: true });
    const publicFork = await createFork(source, other, { isPublic: true });
    await createFork(source, other, { isPublic: false });

    const res = await request(app).get(`/api/track/${source.id}/forks`);

    expect(res.status).toBe(200);
    expect(res.body.forks.map((f: { id: string }) => f.id)).toEqual([
      publicFork.id,
    ]);
    expect(res.body.total).toBe(1);
  });

  it("shows logged-in users their own and shared private forks", async () => {
    const owner = await createUser();
    const viewer = await createUser();
    const other = await createUser();
    const source = await createTrack(owner, { isPublic: true });
    const mine = await createFork(source, viewer);
    const shared = await createFork(source, other);
    await prisma.trackShare.create({
      data: { trackId: shared.id, userId: viewer.id },
    });
    await createFork(source, other); // private, not shared

    const res = await request(app)
      .get(`/api/track/${source.id}/forks`)
      .set(authHeader(viewer));

    expect(res.body.forks.map((f: { id: string }) => f.id).sort()).toEqual(
      [mine.id, shared.id].sort()
    );
  });

  it("hides a private original track when listing from a public fork", async () => {
    const owner = await createUser();
    const other = await createUser();
    const source = await createTrack(owner, { isPublic: false });
    const fork = await createFork(source, other, { isPublic: true });

    const res = await request(app).get(`/api/track/${fork.id}/forks`);

    expect(res.status).toBe(200);
    expect(res.body.original).toBeNull();
    expect(res.body.forks.map((f: { id: string }) => f.id)).toEqual([fork.id]);
  });

  it("shows admins every fork", async () => {
    const owner = await createUser();
    const other = await createUser();
    const admin = await createAdmin();
    const source = await createTrack(owner, { isPublic: true });
    await createFork(source, other);
    await createFork(source, other, { isPublic: true });
    const res = await request(app)
      .get(`/api/track/${source.id}/forks`)
      .set(authHeader(admin));
    expect(res.body.total).toBe(2);
  });
});

describe("fork stem and audio uploads", () => {
  it("adds a stem to a fork and queues processing", async () => {
    const owner = await createUser();
    const source = await createTrack(owner, { isPublic: true });
    const fork = await createFork(source, owner);
    await createStem(fork);
    const fetchMock = mockMediaService();

    const res = await request(app)
      .post(`/api/track/${fork.id}/stem`)
      .set(authHeader(owner))
      .field("data", JSON.stringify({ name: "Bass" }))
      .attach("audioFile", Buffer.from("RIFF"), "bass.WAV");

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ name: "Bass", index: 1 });
    expect(fetchMock).toHaveBeenCalledWith(
      "http://media.test/api/media/process-stem",
      expect.objectContaining({ method: "POST" })
    );
    const body = JSON.parse(fetchMock.mock.calls[0][1]!.body as string);
    expect(body).toMatchObject({
      stemId: res.body.id,
      operation: "add_stem",
      stemFileName: "bass.WAV",
    });
    // The file is handed over to the media service, so it stays on disk
    expect(body.stemFileUrl).toMatch(/^file:\/\//);
    expect(fs.existsSync(body.stemFileUrl.slice("file://".length))).toBe(true);
  });

  it("rejects non-audio stems and removes the upload", async () => {
    const owner = await createUser();
    const source = await createTrack(owner, { isPublic: true });
    const fork = await createFork(source, owner);
    mockMediaService();
    const before = uploadsOnDisk();

    const res = await request(app)
      .post(`/api/track/${fork.id}/stem`)
      .set(authHeader(owner))
      .attach("audioFile", Buffer.from("xm"), "song.xm");

    expect(res.status).toBe(400);
    expect(uploadsOnDisk()).toEqual(before);
    expect(await prisma.stem.count({ where: { trackId: fork.id } })).toBe(0);
  });

  it("removes the new stem and upload if the media service fails", async () => {
    const owner = await createUser();
    const source = await createTrack(owner, { isPublic: true });
    const fork = await createFork(source, owner);
    mockMediaService(() => new Response("down", { status: 503 }));
    const before = uploadsOnDisk();

    const res = await request(app)
      .post(`/api/track/${fork.id}/stem`)
      .set(authHeader(owner))
      .attach("audioFile", Buffer.from("RIFF"), "bass.wav");

    expect(res.status).toBe(502);
    expect(await prisma.stem.count({ where: { trackId: fork.id } })).toBe(0);
    expect(uploadsOnDisk()).toEqual(before);
  });

  it("doesn't accept uploads to another user's fork, and removes the file", async () => {
    const owner = await createUser();
    const other = await createUser();
    const source = await createTrack(owner, { isPublic: true });
    const fork = await createFork(source, owner, { isPublic: true });
    mockMediaService();
    const before = uploadsOnDisk();

    const res = await request(app)
      .patch(`/api/track/${fork.id}/audio`)
      .set(authHeader(other))
      .attach("audioFile", Buffer.from("RIFF"), "new.wav");

    expect(res.status).toBe(404);
    expect(uploadsOnDisk()).toEqual(before);
  });

  it("returns 502 when full track replacement can't be queued", async () => {
    const owner = await createUser();
    const source = await createTrack(owner, { isPublic: true });
    const fork = await createFork(source, owner);
    mockMediaService(() => {
      throw new TypeError("fetch failed");
    });
    const res = await request(app)
      .patch(`/api/track/${fork.id}/audio`)
      .set(authHeader(owner))
      .attach("audioFile", Buffer.from("fLaC"), "new.flac");
    expect(res.status).toBe(502);
  });

  it("refuses to add a stem when the user is over quota", async () => {
    const owner = await createUser({ isOverQuota: true });
    const source = await createTrack(owner, { isPublic: true });
    const fork = await createFork(source, owner);
    const fetchMock = mockMediaService();
    const before = uploadsOnDisk();

    const res = await request(app)
      .post(`/api/track/${fork.id}/stem`)
      .set(authHeader(owner))
      .field("data", JSON.stringify({ name: "Bass" }))
      .attach("audioFile", Buffer.from("RIFF"), "bass.wav");

    expect(res.status).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await prisma.stem.count({ where: { trackId: fork.id } })).toBe(0);
    expect(uploadsOnDisk()).toEqual(before);
  });

  it("refuses to replace the full track when the user is over quota", async () => {
    const owner = await createUser({ isOverQuota: true });
    const source = await createTrack(owner, { isPublic: true });
    const fork = await createFork(source, owner);
    const fetchMock = mockMediaService();

    const res = await request(app)
      .patch(`/api/track/${fork.id}/audio`)
      .set(authHeader(owner))
      .attach("audioFile", Buffer.from("fLaC"), "new.flac");

    expect(res.status).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses to replace a stem's audio over quota, but still allows renaming it", async () => {
    const owner = await createUser({ isOverQuota: true });
    const source = await createTrack(owner, { isPublic: true });
    const fork = await createFork(source, owner);
    const stem = await createStem(fork, { name: "Drums" });
    const fetchMock = mockMediaService();
    const before = uploadsOnDisk();

    const replace = await request(app)
      .patch(`/api/track/${fork.id}/stem/${stem.id}`)
      .set(authHeader(owner))
      .field("data", JSON.stringify({ name: "Replaced" }))
      .attach("audioFile", Buffer.from("RIFF"), "drums.wav");
    expect(replace.status).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(uploadsOnDisk()).toEqual(before);
    // The rejected request changes nothing, including the name
    expect(
      (await prisma.stem.findUniqueOrThrow({ where: { id: stem.id } })).name
    ).toBe("Drums");

    const rename = await request(app)
      .patch(`/api/track/${fork.id}/stem/${stem.id}`)
      .set(authHeader(owner))
      .field("data", JSON.stringify({ name: "Beats" }));
    expect(rename.status).toBe(200);
    expect(
      (await prisma.stem.findUniqueOrThrow({ where: { id: stem.id } })).name
    ).toBe("Beats");
  });

  it("returns 400 for invalid stem data JSON", async () => {
    const owner = await createUser();
    const source = await createTrack(owner, { isPublic: true });
    const fork = await createFork(source, owner);
    const stem = await createStem(fork);
    const res = await request(app)
      .patch(`/api/track/${fork.id}/stem/${stem.id}`)
      .set(authHeader(owner))
      .field("data", "{not json");
    expect(res.status).toBe(400);
  });
});

describe("DELETE /api/track/:id/stem/:stemId", () => {
  it("does not refund quota or delete files for stems shared with the upstream track", async () => {
    const owner = await createUser();
    const forker = await createUser({ currentUsedQuotaSeconds: 100 });
    const source = await createTrack(owner, { isPublic: true });
    const upstreamStem = await createStem(source, { duration: 60 });
    await createStem(source, { duration: 60 });
    const fork = await createFork(source, forker);
    const forkStem = await createStem(fork, {
      index: upstreamStem.index,
      mp3Url: upstreamStem.mp3Url,
      duration: 60,
    });
    await createStem(fork, { index: 1 });
    mockMediaService();

    const res = await request(app)
      .delete(`/api/track/${fork.id}/stem/${forkStem.id}`)
      .set(authHeader(forker));

    expect(res.status).toBe(200);
    expect(fakeStorage.deleted).toEqual([]);
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: forker.id } }))
        .currentUsedQuotaSeconds
    ).toBe(100);
  });

  it("refunds quota and deletes files for the user's own stems", async () => {
    const owner = await createUser();
    const forker = await createUser({ currentUsedQuotaSeconds: 100 });
    const source = await createTrack(owner, { isPublic: true });
    await createStem(source);
    const fork = await createFork(source, forker, { totalQuotaSeconds: 40 });
    await createStem(fork, { index: 0 });
    const ownStem = await createStem(fork, {
      index: 1,
      duration: 39.2,
      quotaSeconds: 40,
    });
    const fetchMock = mockMediaService();

    const res = await request(app)
      .delete(`/api/track/${fork.id}/stem/${ownStem.id}`)
      .set(authHeader(forker));

    expect(res.status).toBe(200);
    expect(fakeStorage.deleted).toEqual([ownStem.mp3Url]);
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: forker.id } }))
        .currentUsedQuotaSeconds
    ).toBe(60);
    expect(
      (await prisma.track.findUniqueOrThrow({ where: { id: fork.id } }))
        .totalQuotaSeconds
    ).toBe(0);
    expect(fetchMock.mock.calls[0][0]).toBe(
      "http://media.test/api/media/regenerate-track"
    );
  });

  it("does not refund quota for a shared stem that was converted to WAV on the fork", async () => {
    const owner = await createUser();
    const forker = await createUser({ currentUsedQuotaSeconds: 100 });
    const source = await createTrack(owner, { isPublic: true });
    const upstreamStem = await createStem(source, { duration: 60 });
    await createStem(source, { index: 1 });
    const fork = await createFork(source, forker);
    // The fork's copy of the stem has its own WAV, from a conversion
    const forkStem = await createStem(fork, {
      index: upstreamStem.index,
      mp3Url: upstreamStem.mp3Url,
      wavUrl: "stems/fork-conversion.wav",
      duration: 60,
    });
    await createStem(fork, { index: 1 });
    mockMediaService();

    const res = await request(app)
      .delete(`/api/track/${fork.id}/stem/${forkStem.id}`)
      .set(authHeader(forker));

    expect(res.status).toBe(200);
    // The fork's own WAV is deleted, but the shared MP3 is kept
    expect(fakeStorage.deleted).toEqual(["stems/fork-conversion.wav"]);
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: forker.id } }))
        .currentUsedQuotaSeconds
    ).toBe(100);
  });

  it("keeps files that a fork of the track still uses", async () => {
    const owner = await createUser({ currentUsedQuotaSeconds: 100 });
    const source = await createTrack(owner, { isPublic: true });
    await createStem(source, { index: 0 });
    const fork = await createFork(source, owner, { totalQuotaSeconds: 40 });
    await createStem(fork, { index: 0 });
    const ownStem = await createStem(fork, {
      index: 1,
      duration: 40,
      quotaSeconds: 40,
    });
    // Someone forked the fork, copying the stem
    const forker = await createUser();
    const forkOfFork = await createFork(fork, forker);
    await createStem(forkOfFork, { index: 1, mp3Url: ownStem.mp3Url });
    mockMediaService();

    const res = await request(app)
      .delete(`/api/track/${fork.id}/stem/${ownStem.id}`)
      .set(authHeader(owner));

    expect(res.status).toBe(200);
    expect(fakeStorage.deleted).toEqual([]);
    // The owner was charged for the stem, so is refunded even though the
    // file lives on in the fork of the fork
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: owner.id } }))
        .currentUsedQuotaSeconds
    ).toBe(60);
  });

  it("refuses to delete the last stem", async () => {
    const owner = await createUser();
    const source = await createTrack(owner, { isPublic: true });
    const fork = await createFork(source, owner);
    const stem = await createStem(fork);
    const res = await request(app)
      .delete(`/api/track/${fork.id}/stem/${stem.id}`)
      .set(authHeader(owner));
    expect(res.status).toBe(400);
  });
});

