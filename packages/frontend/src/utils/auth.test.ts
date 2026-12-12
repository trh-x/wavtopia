import { describe, expect, it, vi } from "vitest";
import { auth, getTokenUserId } from "./auth";
import { session } from "./session";
import { storage } from "./storage";

function fakeJwt(payload: object) {
  const encode = (obj: object) =>
    btoa(JSON.stringify(obj)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${encode({ alg: "HS256" })}.${encode(payload)}.signature`;
}

describe("auth", () => {
  it("stores the token under the wavtopia prefix", () => {
    auth.setToken("abc");
    expect(localStorage.getItem("wavtopia:auth:token")).toBe("abc");
    expect(auth.getToken()).toBe("abc");
    auth.removeToken();
    expect(auth.getToken()).toBeNull();
  });

  describe("appendTokenToUrl", () => {
    it("returns the URL unchanged without a token", () => {
      expect(auth.appendTokenToUrl("/api/track/1/full.mp3")).toBe(
        "/api/track/1/full.mp3"
      );
    });

    it("appends an encoded token", () => {
      auth.setToken("a+b/c=");
      expect(auth.appendTokenToUrl("/api/x")).toBe("/api/x?token=a%2Bb%2Fc%3D");
    });

    it("preserves an existing query string and fragment", () => {
      auth.setToken("t");
      expect(auth.appendTokenToUrl("/api/x?attachment")).toBe(
        "/api/x?attachment&token=t"
      );
      expect(auth.appendTokenToUrl("/api/x?a=1#frag")).toBe("/api/x?a=1&token=t#frag");
    });
  });
});

describe("getTokenUserId", () => {
  it("reads the user ID from a JWT", () => {
    expect(getTokenUserId(fakeJwt({ userId: "user-1", role: "USER" }))).toBe(
      "user-1"
    );
  });

  it("returns null for missing or malformed tokens", () => {
    expect(getTokenUserId(null)).toBeNull();
    expect(getTokenUserId("not-a-jwt")).toBeNull();
    expect(getTokenUserId("a.!!!.c")).toBeNull();
    expect(getTokenUserId(fakeJwt({ sub: "x" }))).toBeNull();
  });
});

describe("storage", () => {
  it("namespaces keys and only clears its own keys", () => {
    localStorage.setItem("other-app", "keep");
    const ns = storage.namespace("ns");
    ns.set("a", "1");
    ns.set("b", "2");
    storage.set("top", "3");
    expect(ns.keys().sort()).toEqual(["a", "b"]);

    ns.clearNamespace();
    expect(ns.get("a")).toBeNull();
    expect(storage.get("top")).toBe("3");

    storage.clearAll();
    expect(storage.get("top")).toBeNull();
    expect(localStorage.getItem("other-app")).toBe("keep");
  });

  it("doesn't throw when localStorage is unavailable", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(storage.get("a")).toBeNull();
    expect(() => storage.set("a", "1")).not.toThrow();
  });
});

describe("session", () => {
  it("keeps the same anonymous ID until cleared", () => {
    const id = session.getAnonId();
    expect(id).toEqual(expect.any(String));
    expect(session.getAnonId()).toBe(id);
    session.clearAnonId();
    expect(session.getAnonId()).not.toBe(id);
  });
});
