import { describe, expect, it } from "vitest";
import {
  INITIAL_SELECTION,
  isAudible,
  mutedChannels,
  syncPlayButton,
  type PlayMode,
  type Selection,
} from "./muting";

// A 6-channel module with stems for channels 0, 1 and 4 (2, 3 and 5 are
// silent, or their stems were removed from a fork)
const STEMS = [
  { id: "a", channel: 0 },
  { id: "b", channel: 1 },
  { id: "e", channel: 4 },
];
const select = (changes: Partial<Selection>): Selection => ({
  ...INITIAL_SELECTION,
  ...changes,
});
const muted = (mode: PlayMode, changes: Partial<Selection> = {}) =>
  mutedChannels(6, STEMS, mode, select(changes));
const heard = (mode: PlayMode, changes: Partial<Selection> = {}) =>
  ["full", "a", "b", "e"].filter((source) =>
    isAudible(
      source === "full" ? "full" : { stemId: source },
      STEMS,
      mode,
      select(changes)
    )
  );

describe("mutedChannels", () => {
  it("plays every stem's channel for the full track, and nothing else", () => {
    expect(muted("preview")).toEqual([2, 3, 5]);
    expect(muted("sync")).toEqual([2, 3, 5]);
  });

  it("plays one stem's channel when it's previewed", () => {
    expect(muted("preview", { source: { stemId: "e" } })).toEqual([0, 1, 2, 3, 5]);
  });

  it("plays the layered stems' channels in sync mode", () => {
    expect(muted("sync", { layer: ["a", "e"] })).toEqual([1, 2, 3, 5]);
    // Nothing layered yet (all taken out) plays nothing
    expect(muted("sync", { layer: [] })).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it("plays only the soloed stem's channel, over the layer or the full mix", () => {
    expect(muted("sync", { soloStemId: "b" })).toEqual([0, 2, 3, 4, 5]);
    expect(muted("sync", { layer: ["a", "e"], soloStemId: "b" })).toEqual([
      0, 2, 3, 4, 5,
    ]);
  });

  it("ignores the other mode's choices", () => {
    expect(muted("preview", { soloStemId: "b", layer: ["a"] })).toEqual([2, 3, 5]);
    expect(muted("sync", { source: { stemId: "a" } })).toEqual([2, 3, 5]);
  });

  it("ignores stems that no longer exist", () => {
    expect(muted("sync", { soloStemId: "gone" })).toEqual([2, 3, 5]);
    expect(muted("sync", { layer: ["gone", "b"] })).toEqual([0, 2, 3, 4, 5]);
    expect(muted("preview", { source: { stemId: "gone" } })).toEqual([2, 3, 5]);
  });
});

describe("isAudible", () => {
  it("is the previewed source in preview mode", () => {
    expect(heard("preview")).toEqual(["full"]);
    expect(heard("preview", { source: { stemId: "a" } })).toEqual(["a"]);
  });

  it("is the full track, each layered stem, or the soloed stem in sync mode", () => {
    expect(heard("sync")).toEqual(["full"]);
    expect(heard("sync", { layer: ["a", "e"] })).toEqual(["a", "e"]);
    expect(heard("sync", { layer: ["a", "e"], soloStemId: "b" })).toEqual(["b"]);
  });
});

describe("syncPlayButton", () => {
  const press = (
    changes: Partial<Selection>,
    source: string,
    playing: boolean
  ) => {
    const { selection, action } = syncPlayButton(
      select(changes),
      source === "full" ? "full" : { stemId: source },
      playing
    );
    return { layer: selection.layer, solo: selection.soloStemId, action };
  };

  it("plays and pauses the whole mix from the full track", () => {
    expect(press({}, "full", false)).toEqual({ layer: null, solo: null, action: "play" });
    expect(press({}, "full", true)).toEqual({ layer: null, solo: null, action: "pause" });
  });

  it("switches from layered stems to the whole mix", () => {
    expect(press({ layer: ["a"] }, "full", true)).toEqual({
      layer: null,
      solo: null,
      action: "play",
    });
  });

  it("starts a layer with the first stem played, then adds stems to it", () => {
    expect(press({}, "a", false)).toEqual({ layer: ["a"], solo: null, action: "play" });
    // From the whole mix, playing a stem switches to that stem alone
    expect(press({}, "a", true)).toEqual({ layer: ["a"], solo: null, action: "play" });
    expect(press({ layer: ["a"] }, "e", true)).toEqual({
      layer: ["a", "e"],
      solo: null,
      action: "play",
    });
  });

  it("takes a playing stem out of the layer, pausing when it was the last", () => {
    expect(press({ layer: ["a", "e"] }, "a", true)).toEqual({
      layer: ["e"],
      solo: null,
      action: "continue",
    });
    expect(press({ layer: ["e"] }, "e", true)).toEqual({
      layer: null,
      solo: null,
      action: "pause",
    });
  });

  it("resumes a paused layer, adding the stem if it's new", () => {
    expect(press({ layer: ["a"] }, "a", false)).toEqual({
      layer: ["a"],
      solo: null,
      action: "play",
    });
    expect(press({ layer: ["a"] }, "b", false)).toEqual({
      layer: ["a", "b"],
      solo: null,
      action: "play",
    });
  });

  it("clears a solo", () => {
    expect(press({ layer: ["a"], soloStemId: "b" }, "e", true).solo).toBeNull();
    expect(press({ soloStemId: "b" }, "full", true)).toEqual({
      layer: null,
      solo: null,
      action: "play",
    });
  });
});
