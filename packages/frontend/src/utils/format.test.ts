import { describe, expect, it } from "vitest";
import { formatBytes } from "./formatBytes";
import { formatDuration } from "./formatDuration";
import { formatSeconds } from "./formatSeconds";

describe("formatBytes", () => {
  it.each([
    [0, "0 B"],
    [1023, "1023 B"],
    [1024, "1 KB"],
    [1536, "1.5 KB"],
    [5 * 1024 ** 3, "5 GB"],
  ])("formats %d as %s", (bytes, expected) => {
    expect(formatBytes(bytes)).toBe(expected);
  });

  it("promotes to the next unit instead of showing 1024", () => {
    expect(formatBytes(1023.96)).toBe("1 KB");
    expect(formatBytes(1048575)).toBe("1 MB");
  });

  it("handles negative and non-finite values", () => {
    expect(formatBytes(-2048)).toBe("-2 KB");
    expect(formatBytes(NaN)).toBe("0 B");
    expect(formatBytes(Infinity)).toBe("0 B");
  });
});

describe("formatDuration", () => {
  it.each([
    [0, "0:00"],
    [5, "0:05"],
    [59.9, "0:59"],
    [60, "1:00"],
    [125, "2:05"],
    [3599, "59:59"],
    [3600, "1:00:00"],
    [3725, "1:02:05"],
  ])("formats %d seconds as %s", (seconds, expected) => {
    expect(formatDuration(seconds)).toBe(expected);
  });

  it("shows --:-- for unknown durations", () => {
    expect(formatDuration(null)).toBe("--:--");
    expect(formatDuration(undefined)).toBe("--:--");
    expect(formatDuration(NaN)).toBe("--:--");
  });

  it("treats negative durations as 0", () => {
    expect(formatDuration(-5)).toBe("0:00");
  });
});

describe("formatSeconds", () => {
  it.each([
    [0, "0s"],
    [-5, "0s"],
    [5, "5s"],
    [60, "1m"],
    [65, "1m 5s"],
    [3600, "1h"],
    [5400, "1h 30m"],
    [9000, "2h 30m"],
    [3661, "1h 1m"],
  ])("formats %d as %j (with no trailing space)", (seconds, expected) => {
    expect(formatSeconds(seconds)).toBe(expected);
  });

  it("handles non-finite values", () => {
    expect(formatSeconds(Infinity)).toBe("0s");
    expect(formatSeconds(NaN)).toBe("0s");
  });
});
