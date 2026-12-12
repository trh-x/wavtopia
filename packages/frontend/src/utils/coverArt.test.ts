import { describe, expect, it } from "vitest";
import { COVER_ART_ACCEPT, isCoverArtFile } from "./coverArt";

describe("isCoverArtFile", () => {
  it.each(["a.png", "a.JPG", "a.jpeg", "a.gif", "my.cover.WebP", ".png"])(
    "accepts %s",
    (name) => {
      expect(isCoverArtFile({ name })).toBe(true);
    }
  );

  it.each(["a.svg", "a.SVG", "a.bmp", "png", "a.png.html"])(
    "refuses %s",
    (name) => {
      expect(isCoverArtFile({ name })).toBe(false);
    }
  );
});

describe("COVER_ART_ACCEPT", () => {
  it("lists only the raster formats the backend accepts", () => {
    expect(COVER_ART_ACCEPT).toBe(".png,.jpg,.jpeg,.gif,.webp");
  });
});
