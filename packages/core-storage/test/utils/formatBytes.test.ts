import { describe, expect, it } from "vitest";
import { formatBytes } from "../../src/utils/formatBytes";

describe("formatBytes", () => {
  it.each([
    [0, "0 B"],
    [1, "1 B"],
    [1023, "1023 B"],
    [1024, "1 KB"],
    [1536, "1.5 KB"],
    [1024 * 1024, "1 MB"],
    [1.5 * 1024 ** 3, "1.5 GB"],
    [2 * 1024 ** 4, "2 TB"],
  ])("formats %d as %s", (bytes, expected) => {
    expect(formatBytes(bytes)).toBe(expected);
  });

  it("promotes to the next unit instead of rounding up to 1024", () => {
    expect(formatBytes(1023.96)).toBe("1 KB");
    expect(formatBytes(1048524)).toBe("1023.9 KB");
    expect(formatBytes(1048550)).toBe("1 MB");
    expect(formatBytes(1048575)).toBe("1 MB");
  });

  it("keeps using TB for very large values", () => {
    expect(formatBytes(2048 * 1024 ** 4)).toBe("2048 TB");
  });

  it("formats negative values by magnitude", () => {
    expect(formatBytes(-2048)).toBe("-2 KB");
  });

  it("formats non-finite values as 0 B", () => {
    expect(formatBytes(NaN)).toBe("0 B");
    expect(formatBytes(Infinity)).toBe("0 B");
  });
});
