import { describe, expect, it, vi } from "vitest";
import { Role } from "@wavtopia/core-storage";
import { requireRole, toRequestUser } from "../../src/middleware/auth";
import { checkStorageQuota, getUploadedFiles } from "../../src/middleware/upload";
import { AppError } from "../../src/middleware/errorHandler";

function run(middleware: any, req: any) {
  const next = vi.fn();
  middleware(req, {}, next);
  return next.mock.calls[0]?.[0];
}

describe("requireRole", () => {
  it("requires a user", () => {
    expect(run(requireRole(Role.ADMIN), {})).toMatchObject({ statusCode: 401 });
  });

  it("rejects users without the role", () => {
    const err = run(requireRole(Role.ADMIN), { user: { role: Role.USER } });
    expect(err).toBeInstanceOf(AppError);
    expect(err.statusCode).toBe(403);
  });

  it("allows the role, and admins for any role", () => {
    expect(run(requireRole(Role.ADMIN), { user: { role: Role.ADMIN } })).toBeUndefined();
    expect(run(requireRole(Role.USER), { user: { role: Role.ADMIN } })).toBeUndefined();
  });
});

describe("checkStorageQuota", () => {
  it("returns 413 when the user is over quota", () => {
    expect(
      run(checkStorageQuota, { user: { id: "u", isOverQuota: true } })
    ).toMatchObject({ statusCode: 413 });
  });

  it("allows users within quota", () => {
    expect(
      run(checkStorageQuota, { user: { id: "u", isOverQuota: false } })
    ).toBeUndefined();
  });
});

describe("toRequestUser", () => {
  it("removes the password hash", () => {
    const user = toRequestUser({ id: "u", password: "hash" } as any);
    expect(user).toEqual({ id: "u" });
  });
});

describe("getUploadedFiles", () => {
  it("collects single, array and field uploads", () => {
    const a = { path: "a" } as any;
    const b = { path: "b" } as any;
    const c = { path: "c" } as any;
    expect(getUploadedFiles({ file: a } as any)).toEqual([a]);
    expect(getUploadedFiles({ files: [a, b] } as any)).toEqual([a, b]);
    expect(
      getUploadedFiles({ files: { original: [a], stems: [b, c] } } as any)
    ).toEqual([a, b, c]);
    expect(getUploadedFiles({} as any)).toEqual([]);
  });
});
