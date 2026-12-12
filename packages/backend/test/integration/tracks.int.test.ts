import request from "supertest";
import { describe, expect, it } from "vitest";
import { encodeCursor, TrackStatus } from "@wavtopia/core-storage";
import { createApp } from "../../src/app";
import { prisma } from "../../src/lib/prisma";
import {
  authHeader,
  createAdmin,
  createTrack,
  createUser,
  mockMediaService,
} from "./factories";

const app = createApp();

type Page = {
  items: { id: string; title: string }[];
  metadata: { hasNextPage: boolean; nextCursor?: string };
};

/**
 * Fetches every page of a paginated endpoint and returns the IDs in order.
 */
async function fetchAllPages(
  path: string,
  query: Record<string, string | number>,
  headers: Record<string, string> = {}
) {
  const ids: string[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 50; page++) {
    const res = await request(app)
      .get(path)
      .query({ ...query, ...(cursor && { cursor }) })
      .set(headers);
    expect(res.status).toBe(200);
    const body = res.body as Page;
    ids.push(...body.items.map((t) => t.id));
    if (!body.metadata.hasNextPage) {
      return ids;
    }
    // A page that says there is more must always provide a cursor
    expect(body.metadata.nextCursor).toEqual(expect.any(String));
    cursor = body.metadata.nextCursor;
  }
  throw new Error("Too many pages");
}

describe("GET /api/tracks/public", () => {
  it("returns only active public tracks, newest first", async () => {
    const user = await createUser();
    const older = await createTrack(user, {
      isPublic: true,
      createdAt: new Date("2024-01-01"),
    });
    const newer = await createTrack(user, {
      isPublic: true,
      createdAt: new Date("2024-02-01"),
    });
    await createTrack(user, { isPublic: false });
    await createTrack(user, {
      isPublic: true,
      status: TrackStatus.PENDING_DELETION,
    });

    const res = await request(app).get("/api/tracks/public");

    expect(res.status).toBe(200);
    expect(res.body.items.map((t: { id: string }) => t.id)).toEqual([
      newer.id,
      older.id,
    ]);
    expect(res.body.metadata).toEqual({ hasNextPage: false });
    // The public listing never exposes emails
    expect(JSON.stringify(res.body)).not.toContain(user.email);
  });

  it("pages through tracks with identical sort values without skipping or repeating", async () => {
    const user = await createUser();
    const createdAt = new Date("2024-01-01T00:00:00.000Z");
    const tracks = [];
    for (let i = 0; i < 7; i++) {
      tracks.push(
        await createTrack(user, { isPublic: true, title: "Same", createdAt })
      );
    }

    const ids = await fetchAllPages("/api/tracks/public", {
      limit: 2,
      sortField: "title",
      sortDirection: "asc",
    });

    expect(ids).toHaveLength(7);
    expect(new Set(ids).size).toBe(7);
    expect(ids).toEqual(tracks.map((t) => t.id).sort());
  });

  it("pages by titles containing cursor delimiter characters", async () => {
    const user = await createUser();
    const titles = ["a_b", "a:c", "b_c:d", "c:_", "d", "e_f_g"];
    for (const title of titles) {
      await createTrack(user, { isPublic: true, title });
    }

    const ids = await fetchAllPages("/api/tracks/public", {
      limit: 2,
      sortField: "title",
      sortDirection: "asc",
    });
    const titlesById = new Map(
      (await prisma.track.findMany()).map((t) => [t.id, t.title])
    );
    expect(ids.map((id) => titlesById.get(id))).toEqual([...titles].sort());
  });

  it.each(["asc", "desc"] as const)(
    "pages through nullable sort fields, with nulls last (%s)",
    async (sortDirection) => {
      const user = await createUser();
      const durations = [30, null, 10, null, 20, null];
      for (const duration of durations) {
        await createTrack(user, { isPublic: true, duration });
      }

      const ids = await fetchAllPages("/api/tracks/public", {
        limit: 2,
        sortField: "duration",
        sortDirection,
      });

      const durationById = new Map(
        (await prisma.track.findMany()).map((t) => [t.id, t.duration])
      );
      const result = ids.map((id) => durationById.get(id));
      expect(result).toEqual(
        sortDirection === "asc"
          ? [10, 20, 30, null, null, null]
          : [30, 20, 10, null, null, null]
      );
    }
  );

  it("still accepts cursors in the legacy format", async () => {
    const user = await createUser();
    const a = await createTrack(user, {
      isPublic: true,
      createdAt: new Date("2024-03-01"),
    });
    const b = await createTrack(user, {
      isPublic: true,
      createdAt: new Date("2024-02-01"),
    });
    const legacyCursor = Buffer.from(
      `d:${a.createdAt.getTime()}:${a.createdAt.getTime()}_${a.id}`
    ).toString("base64");
    const res = await request(app)
      .get("/api/tracks/public")
      .query({ cursor: legacyCursor });
    expect(res.body.items.map((t: { id: string }) => t.id)).toEqual([b.id]);
  });

  it.each([
    [{ sortField: "password" }],
    [{ sortDirection: "sideways" }],
    [{ limit: 0 }],
    [{ limit: -5 }],
    [{ limit: 1000 }],
    [{ limit: "abc" }],
    [{ cursor: "not-a-cursor" }],
  ])("returns 400 for invalid pagination parameters %j", async (query) => {
    const res = await request(app).get("/api/tracks/public").query(query);
    expect(res.status).toBe(400);
  });

  it("uses a cursor encoded by encodeCursor", async () => {
    const user = await createUser();
    const t1 = await createTrack(user, { isPublic: true, title: "A" });
    const t2 = await createTrack(user, { isPublic: true, title: "B" });
    const res = await request(app)
      .get("/api/tracks/public")
      .query({
        sortField: "title",
        sortDirection: "asc",
        cursor: encodeCursor("A", t1.id, t1.createdAt),
      });
    expect(res.body.items.map((t: { id: string }) => t.id)).toEqual([t2.id]);
  });
});

describe("authenticated track listings", () => {
  it("lists the user's own, shared and available tracks", async () => {
    const me = await createUser();
    const other = await createUser();
    const mine = await createTrack(me);
    const shared = await createTrack(other);
    const publicTrack = await createTrack(other, { isPublic: true });
    await createTrack(other); // private, not shared
    await prisma.trackShare.create({
      data: { trackId: shared.id, userId: me.id },
    });

    const own = await request(app).get("/api/tracks").set(authHeader(me));
    const sharedRes = await request(app)
      .get("/api/tracks/shared")
      .set(authHeader(me));
    const available = await request(app)
      .get("/api/tracks/available")
      .set(authHeader(me));

    const ids = (res: request.Response) =>
      res.body.items.map((t: { id: string }) => t.id).sort();
    expect(ids(own)).toEqual([mine.id]);
    expect(ids(sharedRes)).toEqual([shared.id]);
    expect(ids(available)).toEqual([mine.id, shared.id, publicTrack.id].sort());
  });

  it("requires authentication", async () => {
    expect((await request(app).get("/api/tracks")).status).toBe(401);
  });
});

describe("admin deleted track listings", () => {
  it("lists deleted and pending deletion tracks for admins", async () => {
    const admin = await createAdmin();
    const user = await createUser();
    const deleted = await createTrack(user, { status: TrackStatus.DELETED });
    const pending = await createTrack(user, {
      status: TrackStatus.PENDING_DELETION,
    });
    await createTrack(user);

    const all = await request(app).get("/api/tracks/deleted").set(authHeader(admin));
    const onlyPending = await request(app)
      .get("/api/tracks/deleted")
      .query({ status: "PENDING_DELETION" })
      .set(authHeader(admin));
    const count = await request(app)
      .get("/api/tracks/deleted/count")
      .set(authHeader(admin));

    expect(all.body.items.map((t: { id: string }) => t.id).sort()).toEqual(
      [deleted.id, pending.id].sort()
    );
    expect(onlyPending.body.items.map((t: { id: string }) => t.id)).toEqual([
      pending.id,
    ]);
    expect(count.body.count).toBe(2);
  });

  it("rejects statuses other than the deletion statuses", async () => {
    const admin = await createAdmin();
    for (const path of ["/api/tracks/deleted", "/api/tracks/deleted/count"]) {
      const res = await request(app)
        .get(path)
        .query({ status: "ACTIVE" })
        .set(authHeader(admin));
      expect(res.status).toBe(400);
    }
  });

  it("forbids non-admins", async () => {
    const user = await createUser();
    const res = await request(app).get("/api/tracks/deleted").set(authHeader(user));
    expect(res.status).toBe(403);
  });
});

describe("DELETE /api/tracks", () => {
  it("marks tracks for deletion, queues them and refunds the owner's quota", async () => {
    const user = await createUser({ currentUsedQuotaSeconds: 500 });
    const a = await createTrack(user, { totalQuotaSeconds: 100 });
    const b = await createTrack(user, { totalQuotaSeconds: 150 });
    const fetchMock = mockMediaService();

    const res = await request(app)
      .delete("/api/tracks")
      .set(authHeader(user))
      .send({ trackIds: [a.id, b.id, a.id] });

    expect(res.status).toBe(202);
    expect(fetchMock).toHaveBeenCalledWith(
      "http://media.test/api/media/tracks/delete",
      expect.objectContaining({ method: "POST" })
    );
    expect(JSON.parse(fetchMock.mock.calls[0][1]!.body as string)).toEqual({
      trackIds: [a.id, b.id],
    });
    const statuses = await prisma.track.findMany({ select: { status: true } });
    expect(statuses.every((t) => t.status === TrackStatus.PENDING_DELETION)).toBe(
      true
    );
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: user.id } }))
        .currentUsedQuotaSeconds
    ).toBe(250);
  });

  it("refunds each track's owner (not the admin) when an admin deletes tracks", async () => {
    const admin = await createAdmin({ currentUsedQuotaSeconds: 1000 });
    const alice = await createUser({ currentUsedQuotaSeconds: 300 });
    const bob = await createUser({ currentUsedQuotaSeconds: 300 });
    const a = await createTrack(alice, { totalQuotaSeconds: 100 });
    const b = await createTrack(bob, { totalQuotaSeconds: 200 });
    mockMediaService();

    const res = await request(app)
      .delete("/api/tracks")
      .set(authHeader(admin))
      .send({ trackIds: [a.id, b.id] });

    expect(res.status).toBe(202);
    const quota = async (id: string) =>
      (await prisma.user.findUniqueOrThrow({ where: { id } }))
        .currentUsedQuotaSeconds;
    expect(await quota(admin.id)).toBe(1000);
    expect(await quota(alice.id)).toBe(200);
    expect(await quota(bob.id)).toBe(100);
  });

  it("does not push quota below zero", async () => {
    const user = await createUser({ currentUsedQuotaSeconds: 50 });
    const track = await createTrack(user, { totalQuotaSeconds: 100 });
    mockMediaService();
    await request(app)
      .delete("/api/tracks")
      .set(authHeader(user))
      .send({ trackIds: [track.id] });
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: user.id } }))
        .currentUsedQuotaSeconds
    ).toBe(0);
  });

  it("restores the tracks and keeps the quota if the media service fails", async () => {
    const user = await createUser({ currentUsedQuotaSeconds: 500 });
    const track = await createTrack(user, { totalQuotaSeconds: 100 });
    mockMediaService(() => new Response("oops", { status: 500 }));

    const res = await request(app)
      .delete("/api/tracks")
      .set(authHeader(user))
      .send({ trackIds: [track.id] });

    expect(res.status).toBe(502);
    expect(
      (await prisma.track.findUniqueOrThrow({ where: { id: track.id } })).status
    ).toBe(TrackStatus.ACTIVE);
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: user.id } }))
        .currentUsedQuotaSeconds
    ).toBe(500);
  });

  it("forbids deleting other users' tracks", async () => {
    const user = await createUser();
    const other = await createUser();
    const track = await createTrack(other);
    mockMediaService();
    const res = await request(app)
      .delete("/api/tracks")
      .set(authHeader(user))
      .send({ trackIds: [track.id] });
    expect(res.status).toBe(403);
  });

  it("returns 404 if a track doesn't exist or isn't active", async () => {
    const user = await createUser();
    const pending = await createTrack(user, {
      status: TrackStatus.PENDING_DELETION,
    });
    mockMediaService();
    const res = await request(app)
      .delete("/api/tracks")
      .set(authHeader(user))
      .send({ trackIds: [pending.id] });
    expect(res.status).toBe(404);
  });

  it("returns 400 for invalid track IDs", async () => {
    const user = await createUser();
    for (const body of [{ trackIds: [] }, { trackIds: ["nope"] }, {}]) {
      const res = await request(app)
        .delete("/api/tracks")
        .set(authHeader(user))
        .send(body);
      expect(res.status).toBe(400);
    }
  });

  it("does not refund twice when the same track is deleted concurrently", async () => {
    const user = await createUser({ currentUsedQuotaSeconds: 500 });
    const track = await createTrack(user, { totalQuotaSeconds: 100 });
    mockMediaService();
    const results = await Promise.all(
      [1, 2].map(() =>
        request(app)
          .delete("/api/tracks")
          .set(authHeader(user))
          .send({ trackIds: [track.id] })
      )
    );
    expect(results.filter((r) => r.status === 202)).toHaveLength(1);
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: user.id } }))
        .currentUsedQuotaSeconds
    ).toBe(400);
  });
});
