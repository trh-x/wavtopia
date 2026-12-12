import { describe, expect, it } from "vitest";
import { formatSeconds } from "../../src/utils/formatSeconds";

const HOUR = 3600;
const DAY = 24 * HOUR;

describe("formatSeconds", () => {
  it.each([
    [0, "0 s"],
    [45, "45 s"],
    [90, "1.5 m"],
    [HOUR, "1 h"],
    [1.5 * HOUR, "1.5 h"],
    [DAY, "1 d"],
    [60 * HOUR, "2.5 d"],
    [7 * DAY, "1 w"],
    [14 * DAY, "2 w"],
    [365.25 * DAY, "1 y"],
  ])("formats %d seconds as %s", (seconds, expected) => {
    expect(formatSeconds(seconds)).toBe(expected);
  });

  it("uses the right divisor for each unit (not 60 for everything)", () => {
    // 24 hours is a day, not "24 h"
    expect(formatSeconds(86400)).toBe("1 d");
    // 60 hours is 2.5 days, not "1 d"
    expect(formatSeconds(216000)).toBe("2.5 d");
  });

  it("promotes values that would round up to the next unit", () => {
    expect(formatSeconds(59.96)).toBe("1 m");
    expect(formatSeconds(3599.99)).toBe("1 h");
  });

  it("formats months", () => {
    expect(formatSeconds(61 * DAY)).toBe("2 mo");
  });

  it("formats negative values by magnitude", () => {
    expect(formatSeconds(-3600)).toBe("-1 h");
  });

  it("formats non-finite values as 0 s", () => {
    expect(formatSeconds(NaN)).toBe("0 s");
  });
});
