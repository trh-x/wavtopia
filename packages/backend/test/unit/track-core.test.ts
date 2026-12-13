import { describe, expect, it } from "vitest";
import { DatePrecision, SourceFormat } from "@wavtopia/core-storage";
import {
  isAudioFormat,
  parseSourceFormat,
  roundDateByPrecision,
  trackSchema,
} from "../../src/routes/track/core";

describe("roundDateByPrecision", () => {
  const date = new Date("2024-05-17T23:30:00.000Z");

  it.each([
    [DatePrecision.YEAR, "2024-01-01T00:00:00.000Z"],
    [DatePrecision.MONTH, "2024-05-01T00:00:00.000Z"],
    [DatePrecision.DAY, "2024-05-17T00:00:00.000Z"],
    [undefined, "2024-05-17T00:00:00.000Z"],
  ])("rounds to %s in UTC regardless of the server timezone", (precision, expected) => {
    expect(roundDateByPrecision(date, precision)?.toISOString()).toBe(expected);
  });

  it("returns undefined for no date", () => {
    expect(roundDateByPrecision(undefined, DatePrecision.DAY)).toBeUndefined();
  });
});

describe("parseSourceFormat", () => {
  it.each([
    ["xm", SourceFormat.XM],
    ["XM", SourceFormat.XM],
    [".it", SourceFormat.IT],
    ["S3M", SourceFormat.S3M],
    ["mod", SourceFormat.MOD],
    ["wav", SourceFormat.WAV],
    ["flac", SourceFormat.FLAC],
  ])("parses %s", (input, expected) => {
    expect(parseSourceFormat(input)).toBe(expected);
  });

  it.each(["mp3", "", "constructor", "toString", "__proto__"])(
    "rejects %j",
    (input) => {
      expect(parseSourceFormat(input)).toBeUndefined();
    }
  );
});

describe("trackSchema", () => {
  const valid = {
    title: "Song",
    primaryArtistName: "Artist",
    originalFormat: "Flac",
    licenseId: "6f1b3c1e-2a5b-4c1d-9e7f-1234567890ab",
  };

  it("transforms the format into a SourceFormat", () => {
    expect(trackSchema.parse(valid).originalFormat).toBe(SourceFormat.FLAC);
  });

  it("rejects blank titles and invalid license IDs", () => {
    expect(trackSchema.safeParse({ ...valid, title: "  " }).success).toBe(false);
    expect(trackSchema.safeParse({ ...valid, licenseId: "x" }).success).toBe(
      false
    );
  });
});

describe("isAudioFormat", () => {
  it("is true only for WAV and FLAC", () => {
    expect(isAudioFormat(SourceFormat.WAV)).toBe(true);
    expect(isAudioFormat(SourceFormat.FLAC)).toBe(true);
    expect(isAudioFormat(SourceFormat.XM)).toBe(false);
  });
});
