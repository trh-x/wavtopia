import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config";

describe("loadConfig", () => {
  it("uses defaults in development", () => {
    const config = loadConfig({});
    expect(config.server).toEqual({
      port: 3002,
      jwtSecret: "your-secret-key",
      uploadDir: "/tmp/uploads",
    });
    expect(config.services.mediaServiceUrl).toBe("http://localhost:3001");
    expect(config.client.storageUrlTransformEnabled).toBe(false);
  });

  it("reads values from the environment", () => {
    const config = loadConfig({
      BACKEND_SERVICE_PORT: "4000",
      JWT_SECRET: "s3cret",
      UPLOAD_DIR: "/data/uploads",
      STORAGE_URL_TRANSFORM_ENABLED: "true",
    });
    expect(config.server).toEqual({
      port: 4000,
      jwtSecret: "s3cret",
      uploadDir: "/data/uploads",
    });
    expect(config.client.storageUrlTransformEnabled).toBe(true);
  });

  it("refuses to start in production without a JWT secret", () => {
    expect(() => loadConfig({ NODE_ENV: "production" })).toThrow(/JWT_SECRET/);
    expect(() =>
      loadConfig({ NODE_ENV: "production", JWT_SECRET: "set" })
    ).not.toThrow();
  });

  it("rejects an invalid port", () => {
    expect(() => loadConfig({ BACKEND_SERVICE_PORT: "abc" })).toThrow();
  });
});
