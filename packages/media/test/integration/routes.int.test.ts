import request from "supertest";
import { describe, expect, it } from "vitest";
import { AudioFileConversionStatus } from "@wavtopia/core-storage";
import { createApp } from "../../src/app";
import {
  audioFileConversionQueue,
  stemProcessingQueue,
  trackDeletionQueue,
} from "../../src/services/queue";
import { createStem, createTrack, createUpload, createUser } from "./factories";

const app = createApp();

const jobsOf = (queue: unknown) => (queue as { jobs: any[] }).jobs;

describe("POST /api/media/convert-audio", () => {
  it("queues a full track conversion once", async () => {
    const user = await createUser();
    const track = await createTrack(user);

    const first = await request(app)
      .post("/api/media/convert-audio")
      .send({ trackId: track.id, type: "full", format: "wav" });
    const second = await request(app)
      .post("/api/media/convert-audio")
      .send({ trackId: track.id, type: "full", format: "wav" });

    expect(first.body.status).toBe("success");
    expect(second.body.status).toBe("in_progress");
    expect(jobsOf(audioFileConversionQueue)).toHaveLength(1);
  });

  it("treats a delayed (retrying) job as in progress", async () => {
    const user = await createUser();
    const track = await createTrack(user);
    await request(app)
      .post("/api/media/convert-audio")
      .send({ trackId: track.id, type: "full", format: "flac" });
    jobsOf(audioFileConversionQueue)[0].state = "delayed";

    const res = await request(app)
      .post("/api/media/convert-audio")
      .send({ trackId: track.id, type: "full", format: "flac" });

    expect(res.body.status).toBe("in_progress");
    expect(jobsOf(audioFileConversionQueue)).toHaveLength(1);
  });

  it("checks the stem's status (not the track's) for stem conversions", async () => {
    const user = await createUser();
    const track = await createTrack(user, {
      wavConversionStatus: AudioFileConversionStatus.IN_PROGRESS,
    });
    const stem = await createStem(track);

    const res = await request(app)
      .post("/api/media/convert-audio")
      .send({ trackId: track.id, type: "stem", stemId: stem.id, format: "wav" });

    expect(res.body.status).toBe("success");
    expect(jobsOf(audioFileConversionQueue)[0].data).toMatchObject({
      type: "stem",
      stemId: stem.id,
    });
  });

  it("returns 404 for a stem of another track", async () => {
    const user = await createUser();
    const track = await createTrack(user);
    const otherStem = await createStem(await createTrack(user));
    const res = await request(app)
      .post("/api/media/convert-audio")
      .send({ trackId: track.id, type: "stem", stemId: otherStem.id, format: "wav" });
    expect(res.status).toBe(404);
  });

  it.each([
    { type: "stem", format: "wav" },
    { type: "full", format: "mp3" },
    { type: "other", format: "wav" },
  ])("returns 400 for invalid options %j", async (body) => {
    const user = await createUser();
    const track = await createTrack(user);
    const res = await request(app)
      .post("/api/media/convert-audio")
      .send({ trackId: track.id, ...body });
    expect(res.status).toBe(400);
  });
});

describe("conversion status", () => {
  it("returns the track status for the requested format", async () => {
    const user = await createUser();
    const track = await createTrack(user, {
      flacConversionStatus: AudioFileConversionStatus.COMPLETED,
    });
    const res = await request(app)
      .get(`/api/media/audio-conversion-status/${track.id}`)
      .query({ format: "flac" });
    expect(res.body.data.conversionStatus).toBe("COMPLETED");
  });

  it("returns 400 (not 500) without a valid format", async () => {
    const user = await createUser();
    const track = await createTrack(user);
    const stem = await createStem(track);
    expect(
      (await request(app).get(`/api/media/audio-conversion-status/${track.id}`))
        .status
    ).toBe(400);
    expect(
      (
        await request(app).get(
          `/api/media/stem/${stem.id}/audio-conversion-status`
        )
      ).status
    ).toBe(400);
    expect(
      (
        await request(app)
          .get(`/api/media/audio-conversion-status/not-a-uuid`)
          .query({ format: "wav" })
      ).status
    ).toBe(400);
  });

  it("returns the stem status for the requested format", async () => {
    const user = await createUser();
    const track = await createTrack(user);
    const stem = await createStem(track, {
      wavConversionStatus: AudioFileConversionStatus.FAILED,
    });
    const res = await request(app)
      .get(`/api/media/stem/${stem.id}/audio-conversion-status`)
      .query({ format: "wav" });
    expect(res.body.data.conversionStatus).toBe("FAILED");
  });
});

describe("GET /api/media/status/:jobId", () => {
  it("finds jobs in any queue", async () => {
    const user = await createUser();
    const track = await createTrack(user);
    await request(app)
      .post("/api/media/tracks/delete")
      .send({ trackIds: [track.id] });
    const jobId = jobsOf(trackDeletionQueue)[0].id;

    const res = await request(app).get(`/api/media/status/${jobId}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ jobId, state: "waiting" });
  });

  it("returns 404 for an unknown job", async () => {
    expect((await request(app).get("/api/media/status/nope")).status).toBe(404);
  });
});

describe("local file URLs", () => {
  it("accepts files in the upload directory", async () => {
    const user = await createUser();
    const track = await createTrack(user);
    const stem = await createStem(track);
    const res = await request(app)
      .post("/api/media/process-stem")
      .send({
        stemId: stem.id,
        stemFileUrl: createUpload("stem.wav"),
        stemFileName: "stem.wav",
        trackId: track.id,
        userId: user.id,
        operation: "replace_stem",
      });
    expect(res.status).toBe(200);
    expect(jobsOf(stemProcessingQueue)).toHaveLength(1);
  });

  it.each([
    "file:///etc/passwd",
    `file://${process.env.UPLOAD_DIR}/../../etc/passwd`,
    "/etc/passwd",
    "tracks/a.mp3",
  ])("rejects %s", async (stemFileUrl) => {
    const user = await createUser();
    const track = await createTrack(user);
    const stem = await createStem(track);
    const res = await request(app)
      .post("/api/media/process-stem")
      .send({
        stemId: stem.id,
        stemFileUrl,
        stemFileName: "stem.wav",
        trackId: track.id,
        userId: user.id,
        operation: "replace_stem",
      });
    expect(res.status).toBe(400);
  });

  it("validates audio processing stem file URLs and replacement URLs", async () => {
    const user = await createUser();
    const track = await createTrack(user);
    const processAudio = await request(app)
      .post("/api/media/process-audio")
      .send({
        trackId: track.id,
        stemFiles: [
          {
            url: "file:///etc/shadow",
            size: 1,
            originalName: "x.wav",
            metadata: { name: "x" },
          },
        ],
      });
    const replace = await request(app)
      .post("/api/media/replace-full-track")
      .send({ trackId: track.id, audioFileUrl: "file:///etc/hosts" });
    expect(processAudio.status).toBe(400);
    expect(replace.status).toBe(400);
  });
});

describe("POST /api/media/trigger-cleanup", () => {
  it("validates the timeframe", async () => {
    for (const body of [
      { timeframe: null },
      { timeframe: { value: -1, unit: "days" } },
      { timeframe: { value: 1, unit: "weeks" } },
    ]) {
      const res = await request(app).post("/api/media/trigger-cleanup").send(body);
      expect(res.status).toBe(400);
    }
    const ok = await request(app)
      .post("/api/media/trigger-cleanup")
      .send({ timeframe: { value: 1, unit: "hours" } });
    expect(ok.status).toBe(200);
  });
});

describe("error handling", () => {
  it("returns 400 for malformed JSON", async () => {
    const res = await request(app)
      .post("/api/media/convert-module")
      .set("Content-Type", "application/json")
      .send("{nope");
    expect(res.status).toBe(400);
  });
});

describe("service token", () => {
  const securedApp = createApp({ serviceToken: "media-service-secret" });

  it("refuses requests without the right token, before doing anything", async () => {
    const user = await createUser();
    const track = await createTrack(user);

    for (const authorization of [
      undefined,
      "Bearer wrong",
      "Bearer media-service-secret-but-longer",
      "media-service-secret",
    ]) {
      const req = request(securedApp).post("/api/media/tracks/delete");
      if (authorization) req.set("Authorization", authorization);
      const res = await req.send({ trackIds: [track.id] });
      expect(res.status).toBe(401);
    }
    expect(jobsOf(trackDeletionQueue)).toHaveLength(0);
  });

  it("accepts requests with the token", async () => {
    const user = await createUser();
    const track = await createTrack(user);
    const res = await request(securedApp)
      .post("/api/media/tracks/delete")
      .set("Authorization", "Bearer media-service-secret")
      .send({ trackIds: [track.id] });
    expect(res.status).toBeLessThan(300);
    expect(jobsOf(trackDeletionQueue)).toHaveLength(1);
  });

  it("leaves the health check open", async () => {
    const res = await request(securedApp).get("/health");
    expect(res.status).toBe(200);
  });
});
