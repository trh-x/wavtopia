import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../../src/app";
import { prisma } from "../../src/lib/prisma";
import {
  authHeader,
  createAdmin,
  createUser,
  DEFAULT_PASSWORD,
} from "./factories";

const app = createApp();

async function disableEarlyAccess() {
  await prisma.featureFlag.update({
    where: { name: "EARLY_ACCESS_REQUIRED" },
    data: { isEnabled: false },
  });
}

async function createInviteCode(
  overrides: Partial<{ maxUses: number; isActive: boolean; expiresAt: Date }> = {}
) {
  const admin = await createAdmin();
  return prisma.inviteCode.create({
    data: { code: `CODE${Date.now()}`, createdBy: admin.id, maxUses: 1, ...overrides },
  });
}

describe("POST /api/auth/signup", () => {
  it("creates a user with the default free quota and returns a token", async () => {
    await disableEarlyAccess();
    const res = await request(app).post("/api/auth/signup").send({
      email: "New.User@Example.com",
      username: "newuser",
      password: "password123",
    });

    expect(res.status).toBe(201);
    expect(res.body.token).toEqual(expect.any(String));
    expect(res.body.user).not.toHaveProperty("password");
    // Emails are normalised to lower case
    expect(res.body.user.email).toBe("new.user@example.com");

    const setting = await prisma.systemSetting.findUniqueOrThrow({
      where: { key: "FREE_STORAGE_QUOTA_SECONDS" },
    });
    expect(res.body.user.freeQuotaSeconds).toBe(Number(setting.numberValue));
  });

  it("rejects an email that differs only in case from an existing one", async () => {
    await disableEarlyAccess();
    await createUser({ email: "taken@example.com" });
    const res = await request(app).post("/api/auth/signup").send({
      email: "TAKEN@example.com",
      username: "someoneelse",
      password: "password123",
    });
    expect(res.status).toBe(400);
  });

  it("returns 400 for invalid data", async () => {
    const res = await request(app)
      .post("/api/auth/signup")
      .send({ email: "nope", username: "x", password: "short" });
    expect(res.status).toBe(400);
  });

  it("returns 400 for a malformed JSON body", async () => {
    const res = await request(app)
      .post("/api/auth/signup")
      .set("Content-Type", "application/json")
      .send("{not json");
    expect(res.status).toBe(400);
  });

  describe("with early access required", () => {
    it("requires an invite code", async () => {
      const res = await request(app).post("/api/auth/signup").send({
        email: "a@example.com",
        username: "auser",
        password: "password123",
      });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/invite code is required/i);
    });

    it("accepts a valid invite code, links it and counts the use", async () => {
      const invite = await createInviteCode({ maxUses: 2 });
      const res = await request(app).post("/api/auth/signup").send({
        email: "a@example.com",
        username: "auser",
        password: "password123",
        inviteCode: invite.code,
      });
      expect(res.status).toBe(201);
      expect(res.body.user.inviteCodeId).toBe(invite.id);
      const updated = await prisma.inviteCode.findUniqueOrThrow({
        where: { id: invite.id },
      });
      expect(updated.usedCount).toBe(1);
    });

    it("rejects inactive, expired and used-up invite codes", async () => {
      const inactive = await createInviteCode({ isActive: false });
      const expired = await createInviteCode({
        expiresAt: new Date(Date.now() - 1000),
      });
      const usedUp = await createInviteCode({ maxUses: 1 });
      await prisma.inviteCode.update({
        where: { id: usedUp.id },
        data: { usedCount: 1 },
      });

      for (const [code, message] of [
        [inactive.code, /invalid invite code/i],
        [expired.code, /expired/i],
        [usedUp.code, /maximum usage/i],
      ] as const) {
        const res = await request(app).post("/api/auth/signup").send({
          email: `${code.toLowerCase()}@example.com`,
          username: code.toLowerCase(),
          password: "password123",
          inviteCode: code,
        });
        expect(res.status).toBe(400);
        expect(res.body.message).toMatch(message);
      }
    });

    it("never lets concurrent signups exceed an invite code's max uses", async () => {
      const invite = await createInviteCode({ maxUses: 1 });
      const results = await Promise.all(
        [1, 2, 3].map((n) =>
          request(app).post("/api/auth/signup").send({
            email: `racer${n}@example.com`,
            username: `racer${n}`,
            password: "password123",
            inviteCode: invite.code,
          })
        )
      );
      expect(results.filter((r) => r.status === 201)).toHaveLength(1);
      const updated = await prisma.inviteCode.findUniqueOrThrow({
        where: { id: invite.id },
      });
      expect(updated.usedCount).toBe(1);
    });

    it("treats maxUses 0 as unlimited", async () => {
      const invite = await createInviteCode({ maxUses: 0 });
      await prisma.inviteCode.update({
        where: { id: invite.id },
        data: { usedCount: 50 },
      });
      const res = await request(app).post("/api/auth/signup").send({
        email: "unlimited@example.com",
        username: "unlimited",
        password: "password123",
        inviteCode: invite.code,
      });
      expect(res.status).toBe(201);
    });
  });
});

describe("POST /api/auth/login", () => {
  it("logs in with valid credentials, ignoring email case", async () => {
    const user = await createUser({ email: "login@example.com" });
    const res = await request(app)
      .post("/api/auth/login")
      .send({ email: "LOGIN@example.com", password: DEFAULT_PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body.user.id).toBe(user.id);
    expect(res.body.user).not.toHaveProperty("password");
  });

  it("returns 401 for a wrong password or unknown email", async () => {
    await createUser({ email: "login@example.com" });
    const wrongPassword = await request(app)
      .post("/api/auth/login")
      .send({ email: "login@example.com", password: "wrongpassword" });
    const unknown = await request(app)
      .post("/api/auth/login")
      .send({ email: "nobody@example.com", password: DEFAULT_PASSWORD });
    expect(wrongPassword.status).toBe(401);
    expect(unknown.status).toBe(401);
  });
});

describe("GET /api/auth/me", () => {
  it("returns the current user without the password hash", async () => {
    const user = await createUser();
    const res = await request(app).get("/api/auth/me").set(authHeader(user));
    expect(res.status).toBe(200);
    expect(res.body.user.id).toBe(user.id);
    expect(res.body.user).not.toHaveProperty("password");
  });

  it("returns 401 without a valid token", async () => {
    expect((await request(app).get("/api/auth/me")).status).toBe(401);
    expect(
      (
        await request(app)
          .get("/api/auth/me")
          .set("Authorization", "Bearer not-a-token")
      ).status
    ).toBe(401);
  });

  it("returns 401 for a token of a deleted user", async () => {
    const user = await createUser();
    const header = authHeader(user);
    await prisma.user.delete({ where: { id: user.id } });
    const res = await request(app).get("/api/auth/me").set(header);
    expect(res.status).toBe(401);
  });
});

describe("GET /api/auth/users/lookup", () => {
  it("finds a user by email (case-insensitive) without exposing their email", async () => {
    const me = await createUser();
    const other = await createUser({ email: "friend@example.com" });
    const res = await request(app)
      .get("/api/auth/users/lookup")
      .query({ email: "Friend@Example.com" })
      .set(authHeader(me));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id: other.id, username: other.username });
  });

  it("returns 404 for an unknown email and 400 for an invalid one", async () => {
    const me = await createUser();
    const unknown = await request(app)
      .get("/api/auth/users/lookup")
      .query({ email: "nobody@example.com" })
      .set(authHeader(me));
    const invalid = await request(app)
      .get("/api/auth/users/lookup")
      .query({ email: "nope" })
      .set(authHeader(me));
    expect(unknown.status).toBe(404);
    expect(invalid.status).toBe(400);
  });

  it("requires authentication", async () => {
    const res = await request(app)
      .get("/api/auth/users/lookup")
      .query({ email: "friend@example.com" });
    expect(res.status).toBe(401);
  });

  it("no longer lists every user's email", async () => {
    const me = await createUser();
    const res = await request(app).get("/api/auth/users").set(authHeader(me));
    expect(res.status).toBe(404);
  });
});

describe("GET /api/auth/enabled-features", () => {
  it("returns globally enabled flags for anonymous users", async () => {
    const res = await request(app).get("/api/auth/enabled-features");
    expect(res.status).toBe(200);
    expect(res.body.flags).toContain("EARLY_ACCESS_REQUIRED");
  });

  it("applies per-user overrides for logged in users", async () => {
    const user = await createUser();
    const beta = await prisma.featureFlag.create({
      data: { name: "BETA", isEnabled: false },
    });
    await prisma.userFeature.create({
      data: { userId: user.id, featureFlagId: beta.id, isEnabled: true },
    });
    const early = await prisma.featureFlag.findUniqueOrThrow({
      where: { name: "EARLY_ACCESS_REQUIRED" },
    });
    await prisma.userFeature.create({
      data: { userId: user.id, featureFlagId: early.id, isEnabled: false },
    });

    const res = await request(app)
      .get("/api/auth/enabled-features")
      .set(authHeader(user));
    expect(res.status).toBe(200);
    expect(res.body.flags).toEqual(["BETA"]);
  });

  it("treats an invalid token as anonymous", async () => {
    const res = await request(app)
      .get("/api/auth/enabled-features")
      .set("Authorization", "Bearer invalid");
    expect(res.status).toBe(200);
    expect(res.body.flags).toContain("EARLY_ACCESS_REQUIRED");
  });
});

describe("POST /api/auth/request-early-access", () => {
  it("records a request once and notifies admins", async () => {
    const admin = await createAdmin();
    const first = await request(app)
      .post("/api/auth/request-early-access")
      .send({ email: "Early@Example.com" });
    const second = await request(app)
      .post("/api/auth/request-early-access")
      .send({ email: "early@example.com" });

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(await prisma.earlyAccessRequest.count()).toBe(1);
    expect(
      await prisma.notification.count({ where: { userId: admin.id } })
    ).toBe(1);
  });

  it("rejects an invalid email", async () => {
    const res = await request(app)
      .post("/api/auth/request-early-access")
      .send({ email: "nope" });
    expect(res.status).toBe(400);
  });
});
