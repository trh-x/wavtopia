import { describe, expect, it, vi } from "vitest";
import { Role } from "@wavtopia/core-storage";
import { requireRole, toRequestUser } from "../../src/middleware/auth";
import {
  checkStorageQuota,
  getUploadFileError,
  getUploadedFiles,
} from "../../src/middleware/upload";
import { mediaServiceFetch } from "../../src/lib/mediaService";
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

describe("getUploadFileError", () => {
  it("accepts raster cover art in any case", () => {
    for (const name of ["a.png", "a.JPG", "a.jpeg", "a.gif", "a.WebP", ".png"]) {
      expect(getUploadFileError("coverArt", name)).toBeUndefined();
    }
  });

  it("refuses SVG and other non-raster cover art", () => {
    for (const name of ["a.svg", "a.SVG", "a.html", "cover", "a.wav"]) {
      expect(getUploadFileError("coverArt", name)).toMatch(/PNG, JPEG, GIF or WebP/);
    }
  });

  it("accepts only audio in the other fields", () => {
    for (const field of ["original", "stems", "audioFile"]) {
      expect(getUploadFileError(field, "song.XM")).toBeUndefined();
      expect(getUploadFileError(field, "stem.flac")).toBeUndefined();
      expect(getUploadFileError(field, "cover.png")).toBeDefined();
      expect(getUploadFileError(field, "song.mp3")).toBeDefined();
    }
  });
});

describe("mediaServiceFetch", () => {
  const ok = () => new Response("{}", { status: 200 });

  it("sends the service token, keeping the request's own headers", async () => {
    const fetchMock = vi.fn(async () => ok());
    vi.stubGlobal("fetch", fetchMock);
    try {
      await mediaServiceFetch(
        "/api/media/x",
        { method: "POST", headers: { "Content-Type": "application/json" } },
        { mediaServiceUrl: "http://media", mediaServiceToken: "tok" }
      );
      const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe("http://media/api/media/x");
      expect(init.method).toBe("POST");
      const headers = new Headers(init.headers);
      expect(headers.get("Authorization")).toBe("Bearer tok");
      expect(headers.get("Content-Type")).toBe("application/json");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("sends no Authorization header without a token", async () => {
    const fetchMock = vi.fn(async () => ok());
    vi.stubGlobal("fetch", fetchMock);
    try {
      await mediaServiceFetch("/api/media/x", {}, { mediaServiceUrl: "http://media" });
      const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
      expect(new Headers(init.headers).has("Authorization")).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
