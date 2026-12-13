import { describe, expect, it } from "vitest";
import { loadConfig, parseTrustProxy } from "../../src/config";

describe("loadConfig", () => {
  it("uses defaults in development", () => {
    const config = loadConfig({});
    expect(config.server).toEqual({
      port: 3002,
      jwtSecret: "your-secret-key",
      uploadDir: "/tmp/uploads",
      trustProxy: "loopback, linklocal, uniquelocal",
    });
    expect(config.services).toEqual({
      mediaServiceUrl: "http://localhost:3001",
    });
    expect(config.client.storageUrlTransformEnabled).toBe(false);
  });

  it("reads values from the environment", () => {
    const config = loadConfig({
      BACKEND_SERVICE_PORT: "4000",
      JWT_SECRET: "s3cret",
      UPLOAD_DIR: "/data/uploads",
      STORAGE_URL_TRANSFORM_ENABLED: "true",
      TRUST_PROXY: "10.0.0.1",
      MEDIA_SERVICE_URL: "http://media:3001",
      MEDIA_SERVICE_TOKEN: "media-token",
    });
    expect(config.server).toEqual({
      port: 4000,
      jwtSecret: "s3cret",
      uploadDir: "/data/uploads",
      trustProxy: "10.0.0.1",
    });
    expect(config.services).toEqual({
      mediaServiceUrl: "http://media:3001",
      mediaServiceToken: "media-token",
    });
    expect(config.client.storageUrlTransformEnabled).toBe(true);
  });

  it("refuses to start in production without a JWT secret", () => {
    expect(() =>
      loadConfig({ NODE_ENV: "production", MEDIA_SERVICE_TOKEN: "set" })
    ).toThrow(/JWT_SECRET/);
  });

  it("refuses to start in production without a media service token", () => {
    expect(() =>
      loadConfig({ NODE_ENV: "production", JWT_SECRET: "set" })
    ).toThrow(/MEDIA_SERVICE_TOKEN/);
    expect(() =>
      loadConfig({
        NODE_ENV: "production",
        JWT_SECRET: "set",
        MEDIA_SERVICE_TOKEN: "set",
      })
    ).not.toThrow();
  });

  it("rejects an invalid port", () => {
    expect(() => loadConfig({ BACKEND_SERVICE_PORT: "abc" })).toThrow();
  });
});

describe("parseTrustProxy", () => {
  it("parses booleans, hop counts and address lists", () => {
    expect(parseTrustProxy(undefined)).toBeUndefined();
    expect(parseTrustProxy("  ")).toBeUndefined();
    expect(parseTrustProxy("true")).toBe(true);
    expect(parseTrustProxy("false")).toBe(false);
    expect(parseTrustProxy("2")).toBe(2);
    expect(parseTrustProxy(" loopback, 10.0.0.0/8 ")).toBe("loopback, 10.0.0.0/8");
  });
});
