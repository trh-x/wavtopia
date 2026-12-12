import { describe, expect, it, vi } from "vitest";
import jwt from "jsonwebtoken";
import { Role } from "@wavtopia/core-storage";

vi.mock("../../src/lib/redis", () => ({ redis: {} }));

import { generateInviteCode } from "../../src/routes/admin";
import { isAllowedAudioFormat } from "../../src/routes/track/fork";
import {
  createActivityData,
  createActivityUpdateData,
  getRateLimitId,
} from "../../src/routes/track/usage";
import { generateToken, verifyToken } from "../../src/services/auth";

describe("generateInviteCode", () => {
  it("generates codes of uppercase letters and digits", () => {
    expect(generateInviteCode()).toMatch(/^[A-Z0-9]{8}$/);
    expect(generateInviteCode(12)).toMatch(/^[A-Z0-9]{12}$/);
  });

  it("generates different codes", () => {
    const codes = new Set(Array.from({ length: 50 }, () => generateInviteCode()));
    expect(codes.size).toBe(50);
  });
});

describe("isAllowedAudioFormat", () => {
  it("allows only wav and flac", () => {
    expect(isAllowedAudioFormat("wav")).toBe(true);
    expect(isAllowedAudioFormat("flac")).toBe(true);
    expect(isAllowedAudioFormat("mp3")).toBe(false);
    expect(isAllowedAudioFormat(undefined)).toBe(false);
  });
});

describe("usage helpers", () => {
  const now = new Date("2024-01-01T00:00:00Z");

  it("builds activity data for a streamed play", () => {
    expect(
      createActivityData(
        { eventType: "PLAY", playbackSource: "STREAM", duration: 30 },
        now
      )
    ).toMatchObject({
      playCount: 1,
      streamCount: 1,
      syncedPlayCount: 0,
      totalPlayTime: 30,
      downloadCount: 0,
      downloadFormats: [],
    });
  });

  it("builds update data for a download", () => {
    expect(
      createActivityUpdateData({ eventType: "DOWNLOAD", format: "WAV" }, now)
    ).toMatchObject({
      lastPlayedAt: now,
      playCount: undefined,
      downloadCount: { increment: 1 },
      downloadFormats: { push: "WAV" },
    });
  });

  it("uses the user ID, or the IP for anonymous users, in rate limit keys", () => {
    expect(getRateLimitId({ userId: "u1", ip: "1.2.3.4", resourceId: "track:1" })).toBe(
      "user:u1:track:1"
    );
    expect(
      getRateLimitId({ userId: undefined, ip: "1.2.3.4", resourceId: "track:1" })
    ).toBe("anon:1.2.3.4:track:1");
  });
});

describe("tokens", () => {
  it("round-trips the user ID and role", () => {
    const token = generateToken({ id: "user-1", role: Role.ADMIN });
    expect(verifyToken(token)).toMatchObject({ userId: "user-1", role: Role.ADMIN });
  });

  it("rejects tokens signed with another secret, or expired tokens", () => {
    const forged = jwt.sign({ userId: "u", role: Role.ADMIN }, "other-secret");
    const expired = jwt.sign(
      { userId: "u", role: Role.USER },
      process.env.JWT_SECRET!,
      { expiresIn: -10 }
    );
    expect(() => verifyToken(forged)).toThrow();
    expect(() => verifyToken(expired)).toThrow();
  });
});
