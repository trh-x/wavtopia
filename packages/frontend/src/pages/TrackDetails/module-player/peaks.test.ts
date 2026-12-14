import { describe, expect, it } from "vitest";
import { barHeights } from "./peaks";

describe("barHeights", () => {
  it("gives one bar per 3 pixels, normalised to the loudest peak", () => {
    // max/min pairs
    const peaks = [0.5, -0.5, 0.25, -0.1, 0.1, -0.05];
    expect(barHeights(peaks, 9)).toEqual([1, 0.5, 0.2]);
  });

  it("takes the loudest peak in each bar when there are more peaks than bars", () => {
    const peaks = [0.1, -0.2, 0.8, -0.4, 0.3, -0.3, 0.1, -0.1];
    const [first, second] = barHeights(peaks, 6);
    expect(first).toBe(1);
    expect(second).toBeCloseTo(0.375);
  });

  it("is flat for silence or no peaks", () => {
    expect(barHeights([0, 0, 0, 0], 6)).toEqual([0, 0]);
    expect(barHeights([], 6)).toEqual([0, 0]);
  });
});
