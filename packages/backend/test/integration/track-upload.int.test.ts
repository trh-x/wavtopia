import fs from "fs";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { DatePrecision, SourceFormat, TrackStatus } from "@wavtopia/core-storage";
import { createApp } from "../../src/app";
import { prisma } from "../../src/lib/prisma";
import {
  authHeader,
  createTrack,
  createUser,
  getLicense,
  mockMediaService,
} from "./factories";
import { fakeStorage } from "./fakeStorage";

const app = createApp();

function uploadsOnDisk() {
  return fs.readdirSync(process.env.UPLOAD_DIR!).sort();
}

async function trackData(overrides: Record<string, unknown> = {}) {
  const license = await getLicense();
  return {
    title: "My Song",
    primaryArtistName: "Me",
    originalFormat: "xm",
    licenseId: license.id,
    ...overrides,
  };
}

describe("POST /api/track", () => {
  it("creates a module track and queues conversion", async () => {
    const user = await createUser();
    const fetchMock = mockMediaService();

    const res = await request(app)
      .post("/api/track")
      .set(authHeader(user))
      .field(
        "data",
        JSON.stringify(
          await trackData({
            originalFormat: "XM",
            genreNames: ["Chiptune", " chiptune ", "Chiptune"],
          })
        )
      )
      .attach("original", Buffer.from("Extended Module"), "song.xm");

    expect(res.status).toBe(201);
    expect(res.body.track).toMatchObject({
      title: "My Song",
      originalFormat: SourceFormat.XM,
      userId: user.id,
      status: TrackStatus.ACTIVE,
    });
    expect(fetchMock.mock.calls[0][0]).toBe(
      "http://media.test/api/media/convert-module"
    );
    const genres = await prisma.trackGenre.findMany({
      where: { trackId: res.body.track.id },
      include: { genre: true },
    });
    expect(genres.map((g) => g.genre.name).sort()).toEqual([
      "Chiptune",
      "chiptune",
    ]);
  });

  it("creates an audio track with stems and queues audio processing", async () => {
    const user = await createUser();
    const fetchMock = mockMediaService();

    const res = await request(app)
      .post("/api/track")
      .set(authHeader(user))
      .field(
        "data",
        JSON.stringify(
          await trackData({
            originalFormat: "wav",
            stemMetadata: [{ name: "Drums" }],
          })
        )
      )
      .attach("original", Buffer.from("RIFF"), "song.wav")
      .attach("stems", Buffer.from("RIFF"), "drums.wav");

    expect(res.status).toBe(201);
    expect(fetchMock.mock.calls[0][0]).toBe(
      "http://media.test/api/media/process-audio"
    );
    const body = JSON.parse(fetchMock.mock.calls[0][1]!.body as string);
    expect(body.stemFiles).toEqual([
      expect.objectContaining({
        originalName: "drums.wav",
        metadata: { name: "Drums", type: "audio" },
      }),
    ]);
  });

  it("rounds the release date in UTC and defaults the precision to DAY", async () => {
    const user = await createUser();
    mockMediaService();
    const res = await request(app)
      .post("/api/track")
      .set(authHeader(user))
      .field(
        "data",
        JSON.stringify(
          await trackData({ releaseDate: "2024-05-17T23:30:00.000Z" })
        )
      )
      .attach("original", Buffer.from("xm"), "song.xm");

    expect(res.status).toBe(201);
    expect(res.body.track.releaseDate).toBe("2024-05-17T00:00:00.000Z");
    expect(res.body.track.releaseDatePrecision).toBe(DatePrecision.DAY);
  });

  it.each([
    ["missing data", async () => undefined],
    ["invalid JSON", async () => "{nope"],
    [
      "an unknown format",
      async () => JSON.stringify(await trackData({ originalFormat: "mp3" })),
    ],
    [
      "a prototype key as the format",
      async () =>
        JSON.stringify(await trackData({ originalFormat: "constructor" })),
    ],
  ])("returns 400 and removes uploads for %s", async (_, getData) => {
    const user = await createUser();
    mockMediaService();
    const before = uploadsOnDisk();
    const data = await getData();

    let req = request(app).post("/api/track").set(authHeader(user));
    if (data !== undefined) {
      req = req.field("data", data);
    }
    const res = await req.attach("original", Buffer.from("x"), "song.xm");

    expect(res.status).toBe(400);
    expect(uploadsOnDisk()).toEqual(before);
    expect(await prisma.track.count()).toBe(0);
  });

  it("rejects stems with module tracks and removes all uploads", async () => {
    const user = await createUser();
    mockMediaService();
    const before = uploadsOnDisk();

    const res = await request(app)
      .post("/api/track")
      .set(authHeader(user))
      .field("data", JSON.stringify(await trackData()))
      .attach("original", Buffer.from("xm"), "song.xm")
      .attach("stems", Buffer.from("RIFF"), "drums.wav");

    expect(res.status).toBe(400);
    expect(uploadsOnDisk()).toEqual(before);
  });

  it("returns 400 when no track file is provided", async () => {
    const user = await createUser();
    const res = await request(app)
      .post("/api/track")
      .set(authHeader(user))
      .field("data", JSON.stringify(await trackData()));
    expect(res.status).toBe(400);
  });

  it("returns 413 when the user is over quota", async () => {
    const user = await createUser({ isOverQuota: true });
    const res = await request(app)
      .post("/api/track")
      .set(authHeader(user))
      .field("data", JSON.stringify(await trackData()))
      .attach("original", Buffer.from("x"), "song.xm");
    expect(res.status).toBe(413);
  });

  it("rejects disallowed file types", async () => {
    const user = await createUser();
    const res = await request(app)
      .post("/api/track")
      .set(authHeader(user))
      .field("data", JSON.stringify(await trackData()))
      .attach("original", Buffer.from("x"), "song.mp3");
    expect(res.status).toBe(400);
  });

  it("refuses an image as the track's audio", async () => {
    const user = await createUser();
    const res = await request(app)
      .post("/api/track")
      .set(authHeader(user))
      .field("data", JSON.stringify(await trackData()))
      .attach("original", Buffer.from("png"), {
        filename: "song.png",
        contentType: "image/png",
      });
    expect(res.status).toBe(400);
  });

  it("returns 400 (not 500) for too many stem files", async () => {
    const user = await createUser();
    let req = request(app)
      .post("/api/track")
      .set(authHeader(user))
      .field("data", JSON.stringify(await trackData({ originalFormat: "wav" })))
      .attach("original", Buffer.from("RIFF"), "song.wav");
    for (let i = 0; i < 21; i++) {
      req = req.attach("stems", Buffer.from("RIFF"), `stem${i}.wav`);
    }
    const res = await req;
    expect(res.status).toBe(400);
  });

  it("does not leave an active track pointing at deleted files when the media service fails", async () => {
    const user = await createUser();
    mockMediaService(() => new Response("<html>bad gateway</html>", { status: 502 }));
    const before = uploadsOnDisk();

    const res = await request(app)
      .post("/api/track")
      .set(authHeader(user))
      .field("data", JSON.stringify(await trackData()))
      .attach("original", Buffer.from("x"), "song.xm");

    expect(res.status).toBe(502);
    expect(uploadsOnDisk()).toEqual(before);
    expect(
      await prisma.track.count({ where: { status: TrackStatus.ACTIVE } })
    ).toBe(0);
  });
});

describe("PATCH /api/track/:id", () => {
  it("updates track details with a JSON body", async () => {
    const user = await createUser();
    const track = await createTrack(user);
    const res = await request(app)
      .patch(`/api/track/${track.id}`)
      .set(authHeader(user))
      .send({
        title: "Renamed",
        isPublic: true,
        bpm: 128,
        genreNames: ["House"],
      });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ title: "Renamed", isPublic: true, bpm: 128 });
  });

  it("keeps the existing precision when only the release date changes", async () => {
    const user = await createUser();
    const track = await createTrack(user, {
      releaseDate: new Date("2020-01-01T00:00:00Z"),
      releaseDatePrecision: DatePrecision.YEAR,
    });
    const res = await request(app)
      .patch(`/api/track/${track.id}`)
      .set(authHeader(user))
      .send({ releaseDate: "2023-07-15T12:00:00.000Z" });
    expect(res.status).toBe(200);
    expect(res.body.releaseDate).toBe("2023-01-01T00:00:00.000Z");
    expect(res.body.releaseDatePrecision).toBe(DatePrecision.YEAR);
  });

  it("accepts a multipart body with cover art and records its size", async () => {
    const user = await createUser();
    const track = await createTrack(user);
    const before = uploadsOnDisk();
    const res = await request(app)
      .patch(`/api/track/${track.id}`)
      .set(authHeader(user))
      .field("data", JSON.stringify({ title: "With Cover", isPublic: true }))
      .attach("coverArt", Buffer.from("png-bytes"), {
        filename: "cover.png",
        contentType: "image/png",
      });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      title: "With Cover",
      isPublic: true,
      coverArtSizeBytes: 9,
    });
    expect(res.body.coverArt).toMatch(/^covers\//);
    expect(fakeStorage.objects.has(res.body.coverArt)).toBe(true);
    expect(uploadsOnDisk()).toEqual(before);
  });

  it("refuses SVG cover art, which could contain scripts, and removes the upload", async () => {
    const user = await createUser();
    const track = await createTrack(user);
    const before = uploadsOnDisk();
    const res = await request(app)
      .patch(`/api/track/${track.id}`)
      .set(authHeader(user))
      .attach("coverArt", Buffer.from("<svg/>"), {
        filename: "cover.svg",
        contentType: "image/svg+xml",
      });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/PNG, JPEG, GIF or WebP/);
    expect(uploadsOnDisk()).toEqual(before);
    const unchanged = await prisma.track.findUniqueOrThrow({ where: { id: track.id } });
    expect(unchanged.coverArt).toBe(track.coverArt);
  });

  it("rejects audio files in an update", async () => {
    const user = await createUser();
    const track = await createTrack(user);
    const before = uploadsOnDisk();
    const res = await request(app)
      .patch(`/api/track/${track.id}`)
      .set(authHeader(user))
      .attach("original", Buffer.from("x"), "song.xm");
    expect(res.status).toBe(400);
    expect(uploadsOnDisk()).toEqual(before);
  });

  it("returns 404 for another user's track", async () => {
    const user = await createUser();
    const other = await createUser();
    const track = await createTrack(other, { isPublic: true });
    const res = await request(app)
      .patch(`/api/track/${track.id}`)
      .set(authHeader(user))
      .send({ title: "Hijacked" });
    expect(res.status).toBe(404);
  });

  it("returns 400 for invalid data", async () => {
    const user = await createUser();
    const track = await createTrack(user);
    const res = await request(app)
      .patch(`/api/track/${track.id}`)
      .set(authHeader(user))
      .send({ bpm: "fast" });
    expect(res.status).toBe(400);
  });
});
