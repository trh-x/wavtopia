import { readFileSync } from "fs";
import path from "path";
import { beforeAll, describe, expect, it } from "vitest";
import { ModuleEngine, SAMPLE_RATE, Song, loadEngine } from "../src";
import { MIN_PREROLL_SECONDS, PlayerCore } from "../src/worklet/player-core";
import type { PlayerEvent } from "../src/worklet/protocol";

const FOUR_MOD = new Uint8Array(
  readFileSync(path.join(__dirname, "fixtures", "four.mod"))
);
const BLOCK = 128;

let engine: ModuleEngine;
let checkpoints: ReturnType<Song["renderWithCheckpoints"]>["checkpoints"];
let straight: Float32Array; // four.mod rendered from the start, interleaved

beforeAll(async () => {
  engine = await loadEngine();
  const song = engine.load(FOUR_MOD);
  const blocks: Float32Array[] = [];
  ({ checkpoints } = song.renderWithCheckpoints(2 * SAMPLE_RATE, (b) =>
    blocks.push(b.slice())
  ));
  straight = new Float32Array(blocks.reduce((n, b) => n + b.length, 0));
  let at = 0;
  for (const b of blocks) {
    straight.set(b, at);
    at += b.length;
  }
  song.dispose();
});

/** A player with a fake clock that advances `step` ms per reading. */
function createPlayer(step = 1) {
  const events: PlayerEvent[] = [];
  let ms = 0;
  const player = new PlayerCore(engine, (e) => events.push(e), () => (ms += step));
  const left = new Float32Array(BLOCK);
  const right = new Float32Array(BLOCK);
  const block = () => {
    player.process(left, right, 0);
    return { left: left.slice(), right: right.slice() };
  };
  const load = () =>
    player.command(
      { type: "load", bytes: FOUR_MOD.slice().buffer, checkpoints },
      0
    );
  return { player, events, block, load };
}

const positions = (events: PlayerEvent[]) =>
  events.filter((e): e is Extract<PlayerEvent, { type: "position" }> => e.type === "position");

/** Whether a block matches the straight render from `frame`. */
function matches(block: { left: Float32Array; right: Float32Array }, frame: number) {
  for (let i = 0; i < BLOCK; i++) {
    if (block.left[i] !== straight[(frame + i) * 2]) return false;
    if (block.right[i] !== straight[(frame + i) * 2 + 1]) return false;
  }
  return true;
}

describe("PlayerCore", () => {
  it("reports the song once loaded, and plays nothing until told to", () => {
    const { events, block, load } = createPlayer();
    load();
    expect(events[0]).toMatchObject({ type: "loaded", channels: 4 });
    const silent = block();
    expect(silent.left.every((v) => v === 0)).toBe(true);
  });

  it("reports an error for a file it can't load", () => {
    const { player, events } = createPlayer();
    player.command(
      { type: "load", bytes: new ArrayBuffer(64), checkpoints: [] },
      0
    );
    expect(events).toEqual([
      { type: "error", message: "libopenmpt could not load the module" },
    ]);
  });

  it("plays the song as a straight render, and pauses", () => {
    const { player, events, block, load } = createPlayer();
    load();
    player.command({ type: "play" }, 0);
    for (let i = 0; i < 50; i++) expect(matches(block(), i * BLOCK)).toBe(true);

    player.command({ type: "pause" }, 1.5);
    expect(positions(events).at(-1)).toMatchObject({
      frame: 50 * BLOCK,
      contextTime: 1.5,
      playing: false,
    });
    expect(block().left.every((v) => v === 0)).toBe(true);

    // Resuming carries on where it paused
    player.command({ type: "play" }, 0);
    expect(matches(block(), 50 * BLOCK)).toBe(true);
  });

  it("reports the position about every 50 ms while playing", () => {
    const { player, events, block, load } = createPlayer();
    load();
    player.command({ type: "play" }, 0);
    events.length = 0;
    // 1 s of audio
    for (let i = 0; i < SAMPLE_RATE / BLOCK; i++) block();
    expect(positions(events).length).toBeGreaterThanOrEqual(19);
    expect(positions(events).length).toBeLessThanOrEqual(21);
  });

  it("mutes channels", () => {
    const { player, block, load } = createPlayer();
    load();
    // Only channel 3 (the empty one) plays
    player.command({ type: "mute", channels: [0, 1, 3] }, 0);
    player.command({ type: "play" }, 0);
    for (let i = 0; i < 20; i++) {
      const b = block();
      expect(b.left.every((v) => v === 0) && b.right.every((v) => v === 0)).toBe(true);
    }
  });

  it("seeks in slices, silent until it gets there, then plays exactly from the target", () => {
    const { player, events, block, load } = createPlayer();
    load();
    player.command({ type: "play" }, 0);
    const target = Math.round(11.3 * SAMPLE_RATE);
    player.command({ type: "seek", frame: target }, 0);
    expect(positions(events).at(-1)).toMatchObject({
      frame: target,
      seeking: true,
      playing: true,
    });

    // The fake clock limits each slice to a couple of render calls, so the
    // pre-roll takes several blocks
    let silentBlocks = 0;
    while (positions(events).at(-1)!.seeking) {
      expect(block().left.every((v) => v === 0)).toBe(true);
      silentBlocks++;
    }
    expect(silentBlocks).toBeGreaterThan(1);
    expect(positions(events).at(-1)).toMatchObject({ frame: target, seeking: false });
    // The blocks after the one in which the seek finished start at the target
    expect(matches(block(), target)).toBe(true);
    expect(matches(block(), target + BLOCK)).toBe(true);
  });

  it("seeks while paused, and stays paused", () => {
    const { player, events, block, load } = createPlayer();
    load();
    const target = 3 * SAMPLE_RATE;
    player.command({ type: "seek", frame: target }, 0);
    while (positions(events).at(-1)!.seeking) block();
    expect(positions(events).at(-1)).toMatchObject({ frame: target, playing: false });
    expect(block().left.every((v) => v === 0)).toBe(true);
    player.command({ type: "play" }, 0);
    expect(matches(block(), target)).toBe(true);
  });

  it("stops at the end of the song and says so", () => {
    const { player, events, block, load } = createPlayer();
    load();
    const end = straight.length / 2;
    player.command({ type: "seek", frame: end - 1000 }, 0);
    player.command({ type: "play" }, 0);
    for (let i = 0; i < 1000 && !events.some((e) => e.type === "ended"); i++) block();
    expect(events.find((e) => e.type === "ended")).toEqual({ type: "ended", frame: end });
    expect(positions(events).at(-1)).toMatchObject({ frame: end, playing: false });
  });

  it("pre-rolls at least 30 s, and longer once it knows the device is fast", () => {
    // The fake clock makes each 8192-frame chunk take 0.1 ms: 1858 s of
    // audio per second, so 100 ms renders about 186 s
    const { player, events, block, load } = createPlayer(0.1);
    expect(player.prerollFrames).toBe(MIN_PREROLL_SECONDS * SAMPLE_RATE);
    load();
    player.command({ type: "seek", frame: 14 * SAMPLE_RATE }, 0);
    while (positions(events).at(-1)!.seeking) block();
    // (A shorter last chunk pulls the average down a little)
    expect(player.prerollFrames / SAMPLE_RATE).toBeGreaterThan(150);
    expect(player.prerollFrames / SAMPLE_RATE).toBeLessThan(200);
  });
});
