import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { SourceFormat, TrackEventType } from "@wavtopia/core-storage";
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

describe("GET /api/track/:id/full.:format", () => {
  it("returns a URL for an existing format and records downloads", async () => {
    const user = await createUser();
    const track = await createTrack(user, {
      isPublic: true,
      fullTrackWavUrl: "tracks/full.wav",
    });

    const res = await request(app)
      .get(`/api/track/${track.id}/full.wav`)
      .query({ attachment: "" })
      .set(authHeader(user));

    expect(res.status).toBe(200);
    expect(res.body.url).toContain(encodeURIComponent("tracks/full.wav"));
    const updated = await prisma.track.findUniqueOrThrow({
      where: { id: track.id },
    });
    expect(updated.wavLastRequestedAt).not.toBeNull();
    expect(
      await prisma.trackEvent.count({
        where: { trackId: track.id, eventType: TrackEventType.DOWNLOAD },
      })
    ).toBe(1);
  });

  it("returns 404 (not 500) when the format hasn't been generated", async () => {
    const user = await createUser();
    const track = await createTrack(user, {
      isPublic: true,
      fullTrackFlacUrl: null,
    });
    const res = await request(app).get(`/api/track/${track.id}/full.flac`);
    expect(res.status).toBe(404);
    const updated = await prisma.track.findUniqueOrThrow({
      where: { id: track.id },
    });
    expect(updated.flacLastRequestedAt).toBeNull();
  });

  it("returns 400 for an unknown format", async () => {
    const user = await createUser();
    const track = await createTrack(user, { isPublic: true });
    const res = await request(app).get(`/api/track/${track.id}/full.ogg`);
    expect(res.status).toBe(400);
  });
});

describe("GET /api/track/:id/stem/:stemId.:format", () => {
  it("returns a URL for a stem of the track", async () => {
    const user = await createUser();
    const track = await createTrack(user, { isPublic: true });
    const stem = await createStem(track);
    const res = await request(app).get(
      `/api/track/${track.id}/stem/${stem.id}.mp3`
    );
    expect(res.status).toBe(200);
    expect(res.body.url).toEqual(expect.any(String));
  });

  it("returns 404 for a stem of another track", async () => {
    const user = await createUser();
    const track = await createTrack(user, { isPublic: true });
    const otherTrack = await createTrack(user);
    const stem = await createStem(otherTrack);
    const res = await request(app).get(
      `/api/track/${track.id}/stem/${stem.id}.mp3`
    );
    expect(res.status).toBe(404);
  });
});

describe("GET /api/track/:id/original", () => {
  it("streams the original with a safe Content-Disposition", async () => {
    const user = await createUser();
    const track = await createTrack(user, {
      isPublic: true,
      title: 'Ünïcode "quoted"\nname',
      originalFormat: SourceFormat.S3M,
      originalUrl: "originals/song.s3m",
    });
    fakeStorage.put("originals/song.s3m", "SCRM");

    const res = await request(app).get(`/api/track/${track.id}/original`);

    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("audio/x-s3m");
    expect(res.headers["content-disposition"]).toBe(
      `attachment; filename="_n_code _quoted__name.s3m"; filename*=UTF-8''%C3%9Cn%C3%AFcode%20%22quoted%22%0Aname.s3m`
    );
  });

  it("returns 404 when there is no original file", async () => {
    const user = await createUser();
    const track = await createTrack(user, { isPublic: true, originalUrl: null });
    const res = await request(app).get(`/api/track/${track.id}/original`);
    expect(res.status).toBe(404);
  });
});

describe("GET /api/track/:id/module", () => {
  it("serves the module for playback without counting a download", async () => {
    const user = await createUser();
    const track = await createTrack(user, {
      isPublic: true,
      originalFormat: SourceFormat.S3M,
      originalUrl: "originals/song.s3m",
    });
    fakeStorage.put("originals/song.s3m", "SCRM");

    const res = await request(app)
      .get(`/api/track/${track.id}/module`)
      .buffer(true)
      .parse((response, callback) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => callback(null, Buffer.concat(chunks)));
      });

    expect(res.status).toBe(200);
    expect(res.body.toString()).toBe("SCRM");
    expect(res.headers["content-disposition"]).toBeUndefined();
    expect(res.headers["cache-control"]).toContain("private");
    // Cached per user, so that it isn't served to the browser's next one
    expect(res.headers["vary"]).toContain("Authorization");
    expect(
      await prisma.trackEvent.count({
        where: { trackId: track.id, eventType: TrackEventType.DOWNLOAD },
      })
    ).toBe(0);
  });

  it("checks access like the other track routes", async () => {
    const owner = await createUser();
    const other = await createUser();
    const track = await createTrack(owner, {
      isPublic: false,
      originalUrl: "originals/private.xm",
    });
    fakeStorage.put("originals/private.xm", "XM");

    expect((await request(app).get(`/api/track/${track.id}/module`)).status).toBe(401);
    expect(
      (await request(app).get(`/api/track/${track.id}/module`).set(authHeader(other)))
        .status
    ).toBe(403);
    expect(
      (await request(app).get(`/api/track/${track.id}/module`).set(authHeader(owner)))
        .status
    ).toBe(200);
  });

  it("returns 404 for a track that isn't a converted module", async () => {
    const user = await createUser();
    const wav = await createTrack(user, {
      isPublic: true,
      originalFormat: SourceFormat.WAV,
      originalUrl: "originals/song.wav",
    });
    const unconverted = await createTrack(user, {
      isPublic: true,
      originalUrl: "file:///tmp/uploads/song.xm",
    });

    for (const track of [wav, unconverted]) {
      expect((await request(app).get(`/api/track/${track.id}/module`)).status).toBe(404);
    }
  });
});

describe("caching of track files", () => {
  it("caches every response privately and per user", async () => {
    const user = await createUser();
    const track = await createTrack(user, {
      isPublic: false,
      coverArt: "covers/cover.png",
      originalUrl: "originals/song.xm",
      fullTrackMp3Url: "tracks/full.mp3",
    });
    const stem = await createStem(track, { mp3Url: "stems/1.mp3" });
    fakeStorage.put("covers/cover.png", "png");
    fakeStorage.put("originals/song.xm", "XM");

    for (const path of [
      "cover",
      "original",
      "module",
      "full.mp3",
      `stem/${stem.id}.mp3`,
    ]) {
      const res = await request(app)
        .get(`/api/track/${track.id}/${path}`)
        .set(authHeader(user));
      expect(res.status, path).toBe(200);
      expect(res.headers["cache-control"], path).toMatch(/^private, max-age=\d+$/);
      expect(res.headers["vary"], path).toContain("Authorization");
    }
  });
});

describe("GET /api/track/:id/cover", () => {
  it("streams cover art", async () => {
    const user = await createUser();
    const track = await createTrack(user, {
      isPublic: true,
      coverArt: "covers/cover.png",
    });
    fakeStorage.put("covers/cover.png", "png");
    const res = await request(app).get(`/api/track/${track.id}/cover`);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("image/png");
  });

  it("serves cover art (including old SVG uploads) sandboxed, so scripts in it can't run", async () => {
    const user = await createUser();
    const track = await createTrack(user, {
      isPublic: true,
      coverArt: "covers/cover.svg",
    });
    fakeStorage.put(
      "covers/cover.svg",
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
    );
    const res = await request(app).get(`/api/track/${track.id}/cover`);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("image/svg+xml");
    const csp = res.headers["content-security-policy"];
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("sandbox");
    expect(csp).not.toMatch(/script-src/);
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
  });

  it("returns 404 without cover art", async () => {
    const user = await createUser();
    const track = await createTrack(user, { isPublic: true, coverArt: null });
    const res = await request(app).get(`/api/track/${track.id}/cover`);
    expect(res.status).toBe(404);
  });
});

describe("audio conversion", () => {
  it("relays a full track conversion request to the media service", async () => {
    const user = await createUser();
    const track = await createTrack(user, { isPublic: true });
    const fetchMock = mockMediaService(() =>
      Response.json({ status: "success" }, { status: 202 })
    );

    const res = await request(app)
      .post(`/api/track/${track.id}/convert-audio`)
      .send({ type: "full", format: "wav" });

    expect(res.status).toBe(202);
    expect(JSON.parse(fetchMock.mock.calls[0][1]!.body as string)).toEqual({
      trackId: track.id,
      type: "full",
      format: "wav",
    });
  });

  it("refuses stem conversions for stems of other tracks", async () => {
    const user = await createUser();
    const track = await createTrack(user, { isPublic: true });
    const privateTrack = await createTrack(user);
    const stem = await createStem(privateTrack);
    const fetchMock = mockMediaService();

    const res = await request(app)
      .post(`/api/track/${track.id}/convert-audio`)
      .send({ type: "stem", stemId: stem.id, format: "flac" });

    expect(res.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    { type: "full", format: "mp3" },
    { type: "stem", format: "wav" },
    { type: "other", format: "wav" },
  ])("returns 400 for invalid conversion requests %j", async (body) => {
    const user = await createUser();
    const track = await createTrack(user, { isPublic: true });
    mockMediaService();
    const res = await request(app)
      .post(`/api/track/${track.id}/convert-audio`)
      .send(body);
    expect(res.status).toBe(400);
  });

  it("validates and encodes the status format", async () => {
    const user = await createUser();
    const track = await createTrack(user, { isPublic: true });
    const fetchMock = mockMediaService(() =>
      Response.json({ status: "success", data: {} })
    );

    const bad = await request(app)
      .get(`/api/track/${track.id}/audio-conversion-status`)
      .query({ format: "wav&evil=1" });
    const good = await request(app)
      .get(`/api/track/${track.id}/audio-conversion-status`)
      .query({ format: "flac" });

    expect(bad.status).toBe(400);
    expect(good.status).toBe(200);
    expect(fetchMock.mock.calls[0][0]).toBe(
      `http://media.test/api/media/audio-conversion-status/${track.id}?format=flac`
    );
  });

  it("passes the requested format on for stem status requests", async () => {
    const user = await createUser();
    const track = await createTrack(user, { isPublic: true });
    const stem = await createStem(track);
    const fetchMock = mockMediaService(() =>
      Response.json({ status: "success", data: {} })
    );
    const res = await request(app)
      .get(`/api/track/${track.id}/stem/${stem.id}/audio-conversion-status`)
      .query({ format: "wav" });
    expect(res.status).toBe(200);
    expect(fetchMock.mock.calls[0][0]).toBe(
      `http://media.test/api/media/stem/${stem.id}/audio-conversion-status?format=wav`
    );
  });

  it("refuses stem status requests for stems of other tracks", async () => {
    const user = await createUser();
    const track = await createTrack(user, { isPublic: true });
    const otherStem = await createStem(await createTrack(user));
    const fetchMock = mockMediaService();
    const res = await request(app)
      .get(`/api/track/${track.id}/stem/${otherStem.id}/audio-conversion-status`)
      .query({ format: "wav" });
    expect(res.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns 502, not 401, when the media service refuses the backend's token", async () => {
    const user = await createUser();
    const track = await createTrack(user, { isPublic: true });
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockMediaService(() =>
      Response.json(
        { status: "error", message: "Invalid service token" },
        { status: 401 }
      )
    );

    // A 401 would make the frontend log the user out
    const res = await request(app)
      .post(`/api/track/${track.id}/convert-audio`)
      .set(authHeader(user))
      .send({ type: "full", format: "wav" });
    expect(res.status).toBe(502);
  });

  it("returns 502 when the media service is unreachable or returns non-JSON", async () => {
    const user = await createUser();
    const track = await createTrack(user, { isPublic: true });
    mockMediaService(() => new Response("<html>", { status: 502 }));
    const res = await request(app)
      .post(`/api/track/${track.id}/convert-audio`)
      .send({ type: "full", format: "wav" });
    expect(res.status).toBe(502);
  });
});

describe("usage tracking", () => {
  it("records a play once per hour per user", async () => {
    const user = await createUser();
    const track = await createTrack(user, { isPublic: true });

    const first = await request(app)
      .post(`/api/track/${track.id}/usage`)
      .set(authHeader(user))
      .send({ eventType: "PLAY", playbackSource: "STREAM", duration: 12.5 });
    const second = await request(app)
      .post(`/api/track/${track.id}/usage`)
      .set(authHeader(user))
      .send({ eventType: "PLAY", playbackSource: "STREAM", duration: 10 });

    expect(first.status).toBe(201);
    expect(second.status).toBe(429);
    const activity = await prisma.userTrackActivity.findUniqueOrThrow({
      where: { userId_trackId: { userId: user.id, trackId: track.id } },
    });
    expect(activity).toMatchObject({
      playCount: 1,
      streamCount: 1,
      totalPlayTime: 12.5,
    });
  });

  it("does not rate limit downloads", async () => {
    const user = await createUser();
    const track = await createTrack(user, { isPublic: true });
    for (let i = 0; i < 2; i++) {
      const res = await request(app)
        .post(`/api/track/${track.id}/usage`)
        .set(authHeader(user))
        .send({ eventType: "DOWNLOAD", format: "MP3" });
      expect(res.status).toBe(201);
    }
    const activity = await prisma.userTrackActivity.findUniqueOrThrow({
      where: { userId_trackId: { userId: user.id, trackId: track.id } },
    });
    expect(activity.downloadCount).toBe(2);
    expect(activity.downloadFormats).toEqual(["MP3", "MP3"]);
  });

  it.each([-1, "10", null])(
    "rejects an invalid duration (%j)",
    async (duration) => {
      const user = await createUser();
      const track = await createTrack(user, { isPublic: true });
      const res = await request(app)
        .post(`/api/track/${track.id}/usage`)
        .send({ eventType: "PLAY", duration });
      expect(res.status).toBe(400);
    }
  );

  it("checks the stem exists before applying the rate limit", async () => {
    const user = await createUser();
    const track = await createTrack(user, { isPublic: true });
    const stem = await createStem(track);
    const missing = await request(app)
      .post(`/api/track/${track.id}/stem/00000000-0000-0000-0000-000000000000/usage`)
      .set(authHeader(user))
      .send({ eventType: "PLAY" });
    const real = await request(app)
      .post(`/api/track/${track.id}/stem/${stem.id}/usage`)
      .set(authHeader(user))
      .send({ eventType: "PLAY" });
    expect(missing.status).toBe(404);
    expect(real.status).toBe(201);
  });
});

describe("anonymous play rate limiting behind a proxy", () => {
  async function anonymousPlay(
    testApp: ReturnType<typeof createApp>,
    trackId: string,
    clientIp: string
  ) {
    return request(testApp)
      .post(`/api/track/${trackId}/usage`)
      .set("X-Forwarded-For", clientIp)
      .send({ eventType: "PLAY", playbackSource: "STREAM", duration: 5 });
  }

  it("rate limits each client IP forwarded by a local proxy separately", async () => {
    const user = await createUser();
    const track = await createTrack(user, { isPublic: true });

    expect((await anonymousPlay(app, track.id, "203.0.113.1")).status).toBe(201);
    expect((await anonymousPlay(app, track.id, "203.0.113.2")).status).toBe(201);
    expect((await anonymousPlay(app, track.id, "203.0.113.1")).status).toBe(429);
    expect(await prisma.trackEvent.count({ where: { trackId: track.id } })).toBe(2);
  });

  it("ignores X-Forwarded-For when no proxy is trusted", async () => {
    const untrustingApp = createApp({ trustProxy: false });
    const user = await createUser();
    const track = await createTrack(user, { isPublic: true });

    expect((await anonymousPlay(untrustingApp, track.id, "203.0.113.1")).status).toBe(201);
    // A client can't dodge the limit by sending a different header
    expect((await anonymousPlay(untrustingApp, track.id, "203.0.113.2")).status).toBe(429);
  });
});
