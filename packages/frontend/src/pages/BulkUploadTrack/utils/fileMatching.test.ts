import { describe, expect, it } from "vitest";
import { fuzzyMatch, processFiles, splitFileName } from "./fileMatching";

const file = (name: string, type = "") => new File(["x"], name, { type });
const image = (name: string) => file(name, "image/png");

describe("splitFileName", () => {
  it.each([
    ["song.xm", { baseName: "song", ext: "xm" }],
    ["my.song.v2.XM", { baseName: "my.song.v2", ext: "xm" }],
    ["noextension", { baseName: "noextension", ext: "" }],
    [".png", { baseName: "", ext: "png" }],
  ])("%s", (name, expected) => {
    expect(splitFileName(name)).toEqual(expected);
  });
});

describe("fuzzyMatch", () => {
  it("scores identical names (ignoring case) as 1", () => {
    expect(fuzzyMatch("My Song", "my song")).toBe(1);
  });

  it("scores containment highly", () => {
    expect(fuzzyMatch("my song", "my song cover")).toBe(0.9);
  });

  it("scores empty names as 0", () => {
    expect(fuzzyMatch("", "anything")).toBe(0);
    expect(fuzzyMatch("song", "  ")).toBe(0);
  });

  it("doesn't match very short substrings", () => {
    expect(fuzzyMatch("1", "track 10")).toBeLessThan(0.7);
    expect(fuzzyMatch("ab", "abc def")).toBeLessThan(0.7);
  });

  it("never scores above 1", () => {
    expect(fuzzyMatch("a a b", "a a c")).toBeLessThanOrEqual(1);
    expect(fuzzyMatch("aaa aaa", "aaa")).toBeLessThanOrEqual(1);
  });

  it("matches words regardless of separators", () => {
    expect(fuzzyMatch("deep_space-theme", "Deep Space Theme")).toBe(1);
    expect(fuzzyMatch("deep.space.theme", "deep space theme")).toBe(1);
  });
});

describe("processFiles", () => {
  it("separates tracks from cover art and matches them by name", () => {
    const { newMatches, unmatchedArt } = processFiles(
      [file("Space Theme.xm"), image("space theme.png"), image("other.jpg")],
      [],
      new Set()
    );
    expect(newMatches).toHaveLength(1);
    expect(newMatches[0]).toMatchObject({
      title: "Space Theme",
      path: "Space Theme.xm",
    });
    expect(newMatches[0].coverArt?.name).toBe("space theme.png");
    expect(unmatchedArt.map((f) => f.name)).toEqual(["other.jpg"]);
  });

  it("doesn't use SVG or other unsupported images as cover art", () => {
    const { newMatches, unmatchedArt } = processFiles(
      [
        file("Space Theme.xm"),
        file("space theme.svg", "image/svg+xml"),
        file("other.bmp", "image/bmp"),
      ],
      [],
      new Set()
    );
    expect(newMatches[0].coverArt).toBeUndefined();
    expect(unmatchedArt).toEqual([]);
  });

  it("keeps tracks that share a base name", () => {
    const { newMatches } = processFiles(
      [file("song.xm"), file("song.wav")],
      [],
      new Set()
    );
    expect(newMatches.map((m) => m.path).sort()).toEqual(["song.wav", "song.xm"]);
  });

  it("accepts upper case extensions", () => {
    const { newMatches } = processFiles([file("SONG.FLAC")], [], new Set());
    expect(newMatches).toHaveLength(1);
  });

  it("ignores files without a supported extension or a name", () => {
    const { newMatches } = processFiles(
      [file("wav"), file(".xm"), file("notes.txt"), file("song.mp3")],
      [],
      new Set()
    );
    expect(newMatches).toEqual([]);
  });

  it("skips files that have already been added", () => {
    const existing = processFiles([file("a.xm")], [], new Set()).newMatches;
    const { newMatches, unmatchedArt } = processFiles(
      [file("a.xm"), image("cover.png"), image("cover.png")],
      existing,
      new Set(["cover.png"])
    );
    expect(newMatches).toEqual([]);
    expect(unmatchedArt).toEqual([]);
  });

  it("doesn't match art without a name to every track", () => {
    const { newMatches, unmatchedArt } = processFiles(
      [file("song.xm"), image(".png")],
      [],
      new Set()
    );
    expect(newMatches[0].coverArt).toBeUndefined();
    expect(unmatchedArt).toHaveLength(1);
  });

  it("gives each piece of art to the track it matches best", () => {
    const { newMatches } = processFiles(
      [file("theme.xm"), file("theme remix.xm"), image("theme remix.png")],
      [],
      new Set()
    );
    const byPath = Object.fromEntries(newMatches.map((m) => [m.path, m.coverArt?.name]));
    expect(byPath["theme remix.xm"]).toBe("theme remix.png");
    expect(byPath["theme.xm"]).toBeUndefined();
  });
});
