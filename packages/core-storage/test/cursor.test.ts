import { describe, expect, it } from "vitest";
import {
  decodeCursor,
  encodeCursor,
  InvalidCursorError,
} from "../src/types";

const createdAt = new Date("2025-03-04T05:06:07.890Z");
const id = "1f0c2f2e-3a4b-4c5d-8e9f-0a1b2c3d4e5f";

describe("encodeCursor / decodeCursor", () => {
  it("round-trips a date sort value", () => {
    const sortValue = new Date("2024-01-01T00:00:00.000Z");
    const decoded = decodeCursor(encodeCursor(sortValue, id, createdAt));
    expect(decoded).toEqual({ sortValue, id, createdAt });
  });

  it("round-trips a number sort value", () => {
    const decoded = decodeCursor(encodeCursor(123.5, id, createdAt));
    expect(decoded).toEqual({ sortValue: 123.5, id, createdAt });
  });

  it("round-trips a string sort value", () => {
    const decoded = decodeCursor(encodeCursor("My Song", id, createdAt));
    expect(decoded).toEqual({ sortValue: "My Song", id, createdAt });
  });

  it.each(["my_song_v2", "Act 1: Intro", "a:b_c:d_e", "", "ünïcødé ✓"])(
    "round-trips string sort values containing delimiters: %j",
    (title) => {
      const decoded = decodeCursor(encodeCursor(title, id, createdAt));
      expect(decoded).toEqual({ sortValue: title, id, createdAt });
    }
  );

  it("round-trips a null sort value", () => {
    const decoded = decodeCursor(encodeCursor(null, id, createdAt));
    expect(decoded).toEqual({ sortValue: null, id, createdAt });
  });

  it("still decodes cursors in the legacy delimited format", () => {
    const legacy = Buffer.from(
      `s:Act 1: my_song:${createdAt.getTime()}_${id}`
    ).toString("base64");
    expect(decodeCursor(legacy)).toEqual({
      sortValue: "Act 1: my_song",
      id,
      createdAt,
    });
  });

  it.each([
    ["empty", ""],
    ["garbage", "not-a-cursor"],
    ["bad json", Buffer.from("{nope").toString("base64")],
    [
      "unknown type",
      Buffer.from(JSON.stringify({ t: "x", v: 1, c: 1, i: id })).toString(
        "base64"
      ),
    ],
    [
      "invalid createdAt",
      Buffer.from(
        JSON.stringify({ t: "n", v: 1, c: "nope", i: id })
      ).toString("base64"),
    ],
    [
      "missing id",
      Buffer.from(JSON.stringify({ t: "n", v: 1, c: 1 })).toString("base64"),
    ],
  ])("throws InvalidCursorError for a malformed cursor (%s)", (_, cursor) => {
    expect(() => decodeCursor(cursor)).toThrow(InvalidCursorError);
  });
});
