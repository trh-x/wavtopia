import request from "supertest";
import { describe, expect, it } from "vitest";
import { TrackStatus } from "@wavtopia/core-storage";
import { createApp } from "../../src/app";
import { prisma } from "../../src/lib/prisma";
import {
  authHeader,
  createAdmin,
  createStem,
  createTrack,
  createUser,
} from "./factories";
import { generateToken } from "../../src/services/auth";

const app = createApp();

describe("GET /api/track/:id", () => {
  it("returns a public track to anonymous users without share lists or emails", async () => {
    const owner = await createUser();
    const friend = await createUser();
    const track = await createTrack(owner, { isPublic: true });
    await prisma.trackShare.create({
      data: { trackId: track.id, userId: friend.id },
    });
    await createStem(track);

    const res = await request(app).get(`/api/track/${track.id}`);

    expect(res.status).toBe(200);
    expect(res.body.id).toBe(track.id);
    expect(res.body.stems).toHaveLength(1);
    expect(res.body.user).toEqual({ id: owner.id, username: owner.username });
    expect(res.body).not.toHaveProperty("sharedWith");
    expect(JSON.stringify(res.body)).not.toContain(owner.email);
    expect(JSON.stringify(res.body)).not.toContain(friend.email);
  });

  it("does not show share lists or emails to other logged-in users", async () => {
    const owner = await createUser();
    const friend = await createUser();
    const viewer = await createUser();
    const track = await createTrack(owner, { isPublic: true });
    await prisma.trackShare.create({
      data: { trackId: track.id, userId: friend.id },
    });

    const res = await request(app)
      .get(`/api/track/${track.id}`)
      .set(authHeader(viewer));

    expect(res.status).toBe(200);
    expect(res.body).not.toHaveProperty("sharedWith");
    expect(JSON.stringify(res.body)).not.toContain(friend.email);
    expect(JSON.stringify(res.body)).not.toContain(owner.email);
  });

  it("shows the owner who the track is shared with", async () => {
    const owner = await createUser();
    const friend = await createUser();
    const track = await createTrack(owner);
    await prisma.trackShare.create({
      data: { trackId: track.id, userId: friend.id },
    });

    const res = await request(app)
      .get(`/api/track/${track.id}`)
      .set(authHeader(owner));

    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe(owner.email);
    expect(res.body.sharedWith).toEqual([
      expect.objectContaining({
        userId: friend.id,
        user: { id: friend.id, username: friend.username, email: friend.email },
      }),
    ]);
  });

  it("requires a token for a private track", async () => {
    const owner = await createUser();
    const track = await createTrack(owner);
    const res = await request(app).get(`/api/track/${track.id}`);
    expect(res.status).toBe(401);
  });

  it("returns 403 to users without access to a private track", async () => {
    const owner = await createUser();
    const other = await createUser();
    const track = await createTrack(owner);
    const res = await request(app)
      .get(`/api/track/${track.id}`)
      .set(authHeader(other));
    expect(res.status).toBe(403);
  });

  it("allows users the track is shared with, and admins", async () => {
    const owner = await createUser();
    const friend = await createUser();
    const admin = await createAdmin();
    const track = await createTrack(owner);
    await prisma.trackShare.create({
      data: { trackId: track.id, userId: friend.id },
    });

    const asFriend = await request(app)
      .get(`/api/track/${track.id}`)
      .set(authHeader(friend));
    const asAdmin = await request(app)
      .get(`/api/track/${track.id}`)
      .set(authHeader(admin));
    expect(asFriend.status).toBe(200);
    expect(asAdmin.status).toBe(200);
    expect(asAdmin.body.sharedWith).toHaveLength(1);
  });

  it("accepts the token as a query parameter", async () => {
    const owner = await createUser();
    const track = await createTrack(owner);
    const res = await request(app)
      .get(`/api/track/${track.id}`)
      .query({ token: generateToken(owner) });
    expect(res.status).toBe(200);
  });

  it("does not echo an invalid token back in the error", async () => {
    const owner = await createUser();
    const track = await createTrack(owner);
    const res = await request(app)
      .get(`/api/track/${track.id}`)
      .query({ token: "secret-looking-token" });
    expect(res.status).toBe(401);
    expect(JSON.stringify(res.body)).not.toContain("secret-looking-token");
  });

  it("treats an invalid token on a public track as anonymous access", async () => {
    const owner = await createUser();
    const track = await createTrack(owner, { isPublic: true });
    const res = await request(app)
      .get(`/api/track/${track.id}`)
      .set("Authorization", "Bearer expired-or-invalid");
    expect(res.status).toBe(200);
  });

  it("returns 404 for deleted or unknown tracks", async () => {
    const owner = await createUser();
    const track = await createTrack(owner, {
      isPublic: true,
      status: TrackStatus.PENDING_DELETION,
    });
    expect((await request(app).get(`/api/track/${track.id}`)).status).toBe(404);
    expect(
      (await request(app).get(`/api/track/00000000-0000-0000-0000-000000000000`))
        .status
    ).toBe(404);
  });

  it("returns stems ordered by index", async () => {
    const owner = await createUser();
    const track = await createTrack(owner, { isPublic: true });
    await createStem(track, { index: 2, name: "C" });
    await createStem(track, { index: 0, name: "A" });
    await createStem(track, { index: 1, name: "B" });
    const res = await request(app).get(`/api/track/${track.id}`);
    expect(res.body.stems.map((s: { name: string }) => s.name)).toEqual([
      "A",
      "B",
      "C",
    ]);
  });
});

describe("PATCH /api/track/:id/visibility", () => {
  it("lets the owner change visibility", async () => {
    const owner = await createUser();
    const track = await createTrack(owner);
    const res = await request(app)
      .patch(`/api/track/${track.id}/visibility`)
      .set(authHeader(owner))
      .send({ isPublic: true });
    expect(res.status).toBe(200);
    expect(res.body.isPublic).toBe(true);
  });

  it("returns 403 for users who can see but don't own the track", async () => {
    const owner = await createUser();
    const other = await createUser();
    const track = await createTrack(owner, { isPublic: true });
    const res = await request(app)
      .patch(`/api/track/${track.id}/visibility`)
      .set(authHeader(other))
      .send({ isPublic: false });
    expect(res.status).toBe(403);
  });

  it("returns 404 for users who can't see the track", async () => {
    const owner = await createUser();
    const other = await createUser();
    const track = await createTrack(owner);
    const res = await request(app)
      .patch(`/api/track/${track.id}/visibility`)
      .set(authHeader(other))
      .send({ isPublic: true });
    expect(res.status).toBe(404);
  });

  it("lets admins change visibility", async () => {
    const owner = await createUser();
    const admin = await createAdmin();
    const track = await createTrack(owner);
    const res = await request(app)
      .patch(`/api/track/${track.id}/visibility`)
      .set(authHeader(admin))
      .send({ isPublic: true });
    expect(res.status).toBe(200);
  });

  it("returns 400 for an invalid body", async () => {
    const owner = await createUser();
    const track = await createTrack(owner);
    const res = await request(app)
      .patch(`/api/track/${track.id}/visibility`)
      .set(authHeader(owner))
      .send({ isPublic: "yes" });
    expect(res.status).toBe(400);
  });
});

describe("track sharing", () => {
  it("shares a track with users and is idempotent", async () => {
    const owner = await createUser();
    const a = await createUser();
    const b = await createUser();
    const track = await createTrack(owner);

    const first = await request(app)
      .post(`/api/track/${track.id}/share`)
      .set(authHeader(owner))
      .send({ userIds: [a.id, b.id, a.id] });
    const again = await request(app)
      .post(`/api/track/${track.id}/share`)
      .set(authHeader(owner))
      .send({ userIds: [a.id] });

    expect(first.status).toBe(200);
    expect(first.body.shares).toHaveLength(2);
    expect(again.status).toBe(200);
    expect(await prisma.trackShare.count({ where: { trackId: track.id } })).toBe(
      2
    );
  });

  it("rejects sharing with yourself, unknown users or invalid IDs", async () => {
    const owner = await createUser();
    const track = await createTrack(owner);
    for (const userIds of [
      [owner.id],
      ["00000000-0000-0000-0000-000000000000"],
      ["not-a-uuid"],
      [],
    ]) {
      const res = await request(app)
        .post(`/api/track/${track.id}/share`)
        .set(authHeader(owner))
        .send({ userIds });
      expect(res.status).toBe(400);
    }
  });

  it("only lets the owner share or unshare", async () => {
    const owner = await createUser();
    const other = await createUser();
    const friend = await createUser();
    const track = await createTrack(owner, { isPublic: true });
    const share = await request(app)
      .post(`/api/track/${track.id}/share`)
      .set(authHeader(other))
      .send({ userIds: [friend.id] });
    const unshare = await request(app)
      .delete(`/api/track/${track.id}/share`)
      .set(authHeader(other))
      .send({ userIds: [friend.id] });
    expect(share.status).toBe(404);
    expect(unshare.status).toBe(404);
  });

  it("removes shares", async () => {
    const owner = await createUser();
    const friend = await createUser();
    const track = await createTrack(owner);
    await prisma.trackShare.create({
      data: { trackId: track.id, userId: friend.id },
    });
    const res = await request(app)
      .delete(`/api/track/${track.id}/share`)
      .set(authHeader(owner))
      .send({ userIds: [friend.id] });
    expect(res.status).toBe(200);
    expect(await prisma.trackShare.count()).toBe(0);
  });
});
