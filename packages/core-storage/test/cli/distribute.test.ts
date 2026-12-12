import { describe, expect, it } from "vitest";
import { distributeStats } from "../../src/cli/mock-track-stats/distribute";

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

describe("distributeStats", () => {
  it.each([
    [0, 4],
    [3, 4],
    [4, 4],
    [57, 4],
    [10, 1],
  ])("distributes %d across %d users so the parts sum to the total", (total, users) => {
    const result = distributeStats(total, users, 1234);
    expect(result).toHaveLength(users);
    expect(sum(result)).toBe(total);
  });

  it("gives every user at least one when total >= userCount", () => {
    const result = distributeStats(20, 4, 99);
    expect(Math.min(...result)).toBeGreaterThanOrEqual(1);
  });

  it("is deterministic for the same seed", () => {
    expect(distributeStats(50, 4, 42)).toEqual(distributeStats(50, 4, 42));
  });

  it("returns an empty array for zero users", () => {
    expect(distributeStats(10, 0, 1)).toEqual([]);
  });
});
