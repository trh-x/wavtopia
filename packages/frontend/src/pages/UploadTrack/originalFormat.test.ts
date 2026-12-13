import { describe, expect, it } from "vitest";
import { getOriginalFormat } from "./originalFormat";

describe("getOriginalFormat", () => {
  it.each([
    ["song.xm", "xm"],
    ["song.it", "it"],
    ["song.s3m", "s3m"],
    ["song.mod", "mod"],
    ["song.wav", "wav"],
    ["song.flac", "flac"],
  ])("returns the format of %s", (fileName, format) => {
    expect(getOriginalFormat(fileName)).toBe(format);
  });

  it("doesn't label S3M files as XM", () => {
    expect(getOriginalFormat("original-1780614252762.S3M")).toBe("s3m");
  });

  it("ignores the extension's case and earlier dots", () => {
    expect(getOriginalFormat("My.Song.IT")).toBe("it");
  });

  it("returns undefined for unsupported files", () => {
    expect(getOriginalFormat("cover.png")).toBeUndefined();
    expect(getOriginalFormat("song.xm.zip")).toBeUndefined();
    expect(getOriginalFormat("no-extension")).toBeUndefined();
  });
});
