import { describe, expect, it } from "vitest";
import {
  DatabaseConfigSchema,
  RedisConfigSchema,
  StorageConfigSchema,
} from "../src/config";

describe("config schemas", () => {
  it("applies storage defaults", () => {
    expect(StorageConfigSchema.parse({})).toEqual({
      endpoint: "localhost",
      port: 9000,
      useSSL: false,
      accessKey: "wavtopia",
      secretKey: "wavtopia123",
      bucket: "wavtopia",
    });
  });

  it("coerces ports from env strings", () => {
    expect(StorageConfigSchema.parse({ port: "9100" }).port).toBe(9100);
    expect(RedisConfigSchema.parse({ port: "6380" }).port).toBe(6380);
  });

  it.each([
    ["true", true],
    ["TRUE", true],
    ["1", true],
    ["yes", true],
    ["false", false],
    ["0", false],
    ["", false],
  ])("parses useSSL=%j as %s", (value, expected) => {
    expect(StorageConfigSchema.parse({ useSSL: value }).useSSL).toBe(expected);
  });

  it("parses database debug flags the same way", () => {
    expect(DatabaseConfigSchema.parse({ debug: "TRUE" }).debug).toBe(true);
    expect(DatabaseConfigSchema.parse({}).debug).toBe(false);
  });
});
