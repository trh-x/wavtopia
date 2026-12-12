import request from "supertest";
import { describe, expect, it } from "vitest";
import { LicenseType, NotificationType } from "@wavtopia/core-storage";
import { createApp } from "../../src/app";
import { prisma } from "../../src/lib/prisma";
import { authHeader, createAdmin, createUser, getLicense } from "./factories";

const app = createApp();

describe("admin routes", () => {
  it("require an admin", async () => {
    const user = await createUser();
    expect((await request(app).get("/api/admin/feature-flags")).status).toBe(401);
    expect(
      (await request(app).get("/api/admin/feature-flags").set(authHeader(user)))
        .status
    ).toBe(403);
  });

  it("create and update feature flags", async () => {
    const admin = await createAdmin();
    const created = await request(app)
      .post("/api/admin/feature-flags")
      .set(authHeader(admin))
      .send({ name: "NEW_FLAG", description: "A flag" });
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({ name: "NEW_FLAG", isEnabled: false });

    const updated = await request(app)
      .patch(`/api/admin/feature-flags/${created.body.id}`)
      .set(authHeader(admin))
      .send({ isEnabled: true });
    expect(updated.status).toBe(200);
    expect(updated.body.isEnabled).toBe(true);
  });

  it("return 400 for invalid feature flags and 409 for duplicates", async () => {
    const admin = await createAdmin();
    const missingName = await request(app)
      .post("/api/admin/feature-flags")
      .set(authHeader(admin))
      .send({});
    const duplicate = await request(app)
      .post("/api/admin/feature-flags")
      .set(authHeader(admin))
      .send({ name: "EARLY_ACCESS_REQUIRED" });
    expect(missingName.status).toBe(400);
    expect(duplicate.status).toBe(409);
  });

  it("return 404 when updating an unknown flag, and 400 for an invalid id", async () => {
    const admin = await createAdmin();
    const unknown = await request(app)
      .patch("/api/admin/feature-flags/00000000-0000-0000-0000-000000000000")
      .set(authHeader(admin))
      .send({ isEnabled: true });
    const invalid = await request(app)
      .patch("/api/admin/feature-flags/nope")
      .set(authHeader(admin))
      .send({ isEnabled: true });
    expect(unknown.status).toBe(404);
    expect(invalid.status).toBe(400);
  });

  it("create and deactivate invite codes", async () => {
    const admin = await createAdmin();
    const created = await request(app)
      .post("/api/admin/invite-codes")
      .set(authHeader(admin))
      .send({ maxUses: 5, reference: "friends" });
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({
      maxUses: 5,
      reference: "friends",
      createdBy: admin.id,
    });
    expect(created.body.code).toMatch(/^[A-Z0-9]{8}$/);

    const updated = await request(app)
      .patch(`/api/admin/invite-codes/${created.body.id}`)
      .set(authHeader(admin))
      .send({ isActive: false });
    expect(updated.body.isActive).toBe(false);

    const list = await request(app)
      .get("/api/admin/invite-codes")
      .set(authHeader(admin));
    expect(list.body.codes).toHaveLength(1);
  });

  it("reject invalid invite code options", async () => {
    const admin = await createAdmin();
    for (const body of [{ maxUses: -1 }, { maxUses: "5" }, { expiresAt: "soon" }]) {
      const res = await request(app)
        .post("/api/admin/invite-codes")
        .set(authHeader(admin))
        .send(body);
      expect(res.status).toBe(400);
    }
  });
});

describe("licenses", () => {
  it("lists only enabled licenses, in the preferred order", async () => {
    const user = await createUser();
    await prisma.license.updateMany({ data: { enabled: true } });
    await prisma.license.updateMany({
      where: { type: LicenseType.CUSTOM },
      data: { enabled: false },
    });
    const res = await request(app).get("/api/licenses").set(authHeader(user));
    expect(res.status).toBe(200);
    expect(res.body.map((l: { type: string }) => l.type)).toEqual([
      LicenseType.CC_BY_NC_SA,
      LicenseType.CC_BY_SA,
      LicenseType.CC_BY_NC,
      LicenseType.CC_BY,
      LicenseType.ALL_RIGHTS_RESERVED,
      LicenseType.CC_BY_ND,
      LicenseType.CC_BY_NC_ND,
    ]);
  });

  it("gets a license by id, including whether it allows remixing", async () => {
    const license = await getLicense(LicenseType.CC_BY_ND);
    const res = await request(app).get(`/api/licenses/${license.id}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: license.id, allowsRemixing: false });
  });

  it("returns 400 for an invalid id and 404 for an unknown one", async () => {
    expect((await request(app).get("/api/licenses/not-a-uuid")).status).toBe(400);
    expect(
      (await request(app).get("/api/licenses/00000000-0000-0000-0000-000000000000"))
        .status
    ).toBe(404);
  });
});

describe("notifications", () => {
  async function createNotifications(userId: string, count: number) {
    for (let i = 0; i < count; i++) {
      await prisma.notification.create({
        data: {
          userId,
          type: NotificationType.STORAGE_QUOTA_WARNING,
          title: `n${i}`,
          message: "m",
          createdAt: new Date(Date.UTC(2024, 0, i + 1)),
        },
      });
    }
  }

  it("lists unread notifications with paging", async () => {
    const user = await createUser();
    await createNotifications(user.id, 3);
    const res = await request(app)
      .get("/api/notifications")
      .query({ limit: 2, offset: 1 })
      .set(authHeader(user));
    expect(res.status).toBe(200);
    expect(res.body.notifications.map((n: { title: string }) => n.title)).toEqual([
      "n1",
      "n0",
    ]);
  });

  it.each([{ limit: "abc" }, { limit: 0 }, { limit: 1000 }, { offset: -1 }])(
    "returns 400 for invalid paging %j",
    async (query) => {
      const user = await createUser();
      const res = await request(app)
        .get("/api/notifications")
        .query(query)
        .set(authHeader(user));
      expect(res.status).toBe(400);
    }
  );

  it("marks a notification as read, and 404s for another user's notification", async () => {
    const user = await createUser();
    const other = await createUser();
    await createNotifications(user.id, 1);
    const notification = await prisma.notification.findFirstOrThrow();

    const asOther = await request(app)
      .post(`/api/notifications/${notification.id}/read`)
      .set(authHeader(other));
    const asOwner = await request(app)
      .post(`/api/notifications/${notification.id}/read`)
      .set(authHeader(user));

    expect(asOther.status).toBe(404);
    expect(asOwner.status).toBe(200);
    expect(asOwner.body.notification.isRead).toBe(true);
  });

  it("counts and marks all as read", async () => {
    const user = await createUser();
    await createNotifications(user.id, 2);
    const before = await request(app)
      .get("/api/notifications/unread-count")
      .set(authHeader(user));
    await request(app)
      .post("/api/notifications/mark-all-read")
      .set(authHeader(user));
    const after = await request(app)
      .get("/api/notifications/unread-count")
      .set(authHeader(user));
    expect(before.body.count).toBe(2);
    expect(after.body.count).toBe(0);
  });
});

describe("GET /api/storage/quota", () => {
  it("returns the user's quota", async () => {
    const user = await createUser({
      freeQuotaSeconds: 100,
      paidQuotaSeconds: 50,
      currentUsedQuotaSeconds: 20,
    });
    const res = await request(app).get("/api/storage/quota").set(authHeader(user));
    expect(res.body).toEqual({
      freeQuotaSeconds: 100,
      paidQuotaSeconds: 50,
      currentUsedQuotaSeconds: 20,
      totalQuotaSeconds: 150,
      isOverQuota: false,
    });
  });
});
