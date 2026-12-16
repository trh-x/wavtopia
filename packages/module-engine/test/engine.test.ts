import { readFileSync } from "fs";
import path from "path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  ENGINE_VERSION,
  LIBOPENMPT_VERSION,
  ModuleEngine,
  SAMPLE_RATE,
  Song,
  isMonoBlock,
  loadEngine,
} from "../src";

const fixture = (name: string) =>
  new Uint8Array(readFileSync(path.join(__dirname, "fixtures", name)));

// four.mod: channel 1 melody, channel 2 noise hits, channel 3 empty,
// channel 4 one long note. mono.s3m: the same idea, in mono.
const FOUR_MOD = fixture("four.mod");
const MONO_S3M = fixture("mono.s3m");
// loop.mod: 20 ms rows, of which 8 to 23 play 4 times. random.it: random
// volume and pan (channel 1) and random vibrato (channels 2 and 3).
const LOOP_MOD = fixture("loop.mod");
// loop.s3m: channel 2 has a pattern loop and a tempo change.
const LOOP_S3M = fixture("loop.s3m");
const RANDOM_IT = fixture("random.it");

let engine: ModuleEngine;
beforeAll(async () => {
  engine = await loadEngine();
});

/** Renders a song from its current position to the end. */
function renderAll(song: Song): Float32Array {
  const blocks: Float32Array[] = [];
  song.renderToEnd((block) => blocks.push(block.slice()));
  const out = new Float32Array(blocks.reduce((n, b) => n + b.length, 0));
  let at = 0;
  for (const b of blocks) {
    out.set(b, at);
    at += b.length;
  }
  return out;
}

function renderFresh(bytes: Uint8Array, setup?: (song: Song) => void) {
  const song = engine.load(bytes);
  setup?.(song);
  const audio = renderAll(song);
  song.dispose();
  return audio;
}

/** Whether two renders are identical, sample for sample. */
function same(a: Float32Array, b: Float32Array): boolean {
  return (
    a.length === b.length &&
    Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(
      Buffer.from(b.buffer, b.byteOffset, b.byteLength)
    )
  );
}

function render(song: Song, frames: number): Float32Array {
  const out = new Float32Array(frames * 2);
  const got = song.render(out);
  return out.subarray(0, got * 2);
}

describe("loadEngine", () => {
  it("loads the pinned libopenmpt version", () => {
    // For example "0.8.10+r25841.pkg".
    expect(engine.libraryVersion.split("+")[0]).toBe(LIBOPENMPT_VERSION);
    expect(ENGINE_VERSION).toContain(LIBOPENMPT_VERSION);
  });

  it("returns the same engine each time", async () => {
    expect(await loadEngine()).toBe(engine);
  });
});

describe("Song", () => {
  it("reads the format, channel count and duration", () => {
    const mod = engine.load(FOUR_MOD);
    expect(mod.format).toBe("mod");
    expect(mod.channels).toBe(4);
    // 2 patterns of 64 rows at speed 6, tempo 125: 128 rows of 120 ms.
    expect(mod.durationSeconds).toBeCloseTo(15.36, 2);
    mod.dispose();

    const s3m = engine.load(MONO_S3M);
    expect(s3m.format).toBe("s3m");
    expect(s3m.channels).toBe(4);
    expect(s3m.durationSeconds).toBeCloseTo(7.68, 2);
    s3m.dispose();
  });

  it("throws for a file libopenmpt can't read", () => {
    expect(() => engine.load(new Uint8Array(100))).toThrow(
      "libopenmpt could not load the module"
    );
  });

  it("renders the whole song, then nothing more", () => {
    const song = engine.load(FOUR_MOD);
    const audio = renderAll(song);
    const frames = audio.length / 2;
    expect(song.frame).toBe(frames);
    expect(frames / SAMPLE_RATE).toBeGreaterThanOrEqual(15.36);
    expect(frames / SAMPLE_RATE).toBeLessThan(16);
    expect(song.render(new Float32Array(200))).toBe(0);
    song.dispose();
  });

  it("renders identically every time", () => {
    expect(same(renderFresh(FOUR_MOD), renderFresh(FOUR_MOD))).toBe(true);
  });

  it("tells a mono module from a stereo one", () => {
    expect(isMonoBlock(renderFresh(MONO_S3M))).toBe(true);
    expect(isMonoBlock(renderFresh(FOUR_MOD))).toBe(false);
  });

  it("removes a muted channel from the mix", () => {
    const all = renderFresh(FOUR_MOD);
    const withoutFirst = renderFresh(FOUR_MOD, (s) => s.setMuted(0, true));
    const firstAlone = renderFresh(FOUR_MOD, (s) => s.solo(0));
    expect(withoutFirst.length).toBe(all.length);

    // Channels mix by adding, so the mix without channel 1, plus channel 1
    // alone, is the whole mix.
    let maxError = 0;
    for (let i = 0; i < all.length; i++) {
      maxError = Math.max(maxError, Math.abs(withoutFirst[i] + firstAlone[i] - all[i]));
    }
    expect(maxError).toBeLessThan(1e-5);
    expect(firstAlone.some((v) => v !== 0)).toBe(true);
  });

  it("keeps a muted channel's effects, so a channel alone stays in time", () => {
    const all = renderFresh(LOOP_S3M);
    // Longer than the 7.68 s it would be without the loop
    expect(all.length / 2 / SAMPLE_RATE).toBeGreaterThan(8.5);
    const stems = [0, 1, 2, 3].map((ch) => renderFresh(LOOP_S3M, (s) => s.solo(ch)));
    expect(stems.map((stem) => stem.length)).toEqual(stems.map(() => all.length));
    let maxError = 0;
    for (let i = 0; i < all.length; i++) {
      const sum = stems.reduce((total, stem) => total + stem[i], 0);
      maxError = Math.max(maxError, Math.abs(sum - all[i]));
    }
    expect(maxError).toBeLessThan(1e-5);
  });

  // In an S3M's channel list, bit 7 switches a channel off; 255 is unused
  it.each([
    ["off", 0x80 | 1],
    ["unused", 255],
  ])("keeps channels in time when another is %s in the file", (_, setting) => {
    const module = LOOP_S3M.slice();
    module[0x40 + 2] = setting;
    const all = renderFresh(module);
    expect(all.length / 2 / SAMPLE_RATE).toBeGreaterThan(8.5);
    for (const ch of [0, 1, 2, 3]) {
      expect(renderFresh(module, (s) => s.solo(ch)).length).toBe(all.length);
    }
  });

  it("keeps a channel silent if it's off in the file", () => {
    const module = LOOP_S3M.slice();
    module[0x40 + 3] |= 0x80;
    expect(renderFresh(module, (s) => s.solo(3)).every((v) => v === 0)).toBe(true);
    // Unmuting every channel, as a download of the full track does
    const all = renderFresh(module);
    expect(same(renderFresh(module, (s) => s.solo(null)), all)).toBe(true);
    expect(same(all, renderFresh(LOOP_S3M))).toBe(false);
  });

  it("ignores the effects of a channel that's off in an S3M", () => {
    // Channel 2 has the loop and the tempo change
    const module = LOOP_S3M.slice();
    module[0x40 + 1] |= 0x80;
    expect(renderFresh(module).length).toBe(renderFresh(MONO_S3M).length);
  });

  it("renders silence for a channel with no notes", () => {
    const thirdAlone = renderFresh(FOUR_MOD, (s) => s.solo(2));
    expect(thirdAlone.every((v) => v === 0)).toBe(true);
  });

  it("reports and changes which channels are muted", () => {
    const song = engine.load(FOUR_MOD);
    song.solo(1);
    expect([0, 1, 2, 3].map((ch) => song.isMuted(ch))).toEqual([true, false, true, true]);
    song.solo(null);
    expect([0, 1, 2, 3].map((ch) => song.isMuted(ch))).toEqual([false, false, false, false]);
    expect(() => song.setMuted(4, true)).toThrow(RangeError);
    song.dispose();
  });

  it("renders the same audio into separate left and right arrays", () => {
    const interleaved = renderFresh(FOUR_MOD).subarray(0, 1000 * 2);
    const song = engine.load(FOUR_MOD);
    const left = new Float32Array(1000);
    const right = new Float32Array(1000);
    expect(song.renderPlanar(left, right)).toBe(1000);
    for (let i = 0; i < 1000; i++) {
      expect(left[i]).toBe(interleaved[i * 2]);
      expect(right[i]).toBe(interleaved[i * 2 + 1]);
    }
    song.dispose();
  });

  it("fills the rest of the arrays with silence when the song ends", () => {
    const song = engine.load(FOUR_MOD);
    song.skip(Number.MAX_SAFE_INTEGER);
    const left = new Float32Array(128).fill(1);
    const right = new Float32Array(128).fill(1);
    expect(song.renderPlanar(left, right)).toBe(0);
    expect(left.every((v) => v === 0) && right.every((v) => v === 0)).toBe(true);
    song.dispose();
  });

  it("keeps muted channels muted after restarting", () => {
    const song = engine.load(FOUR_MOD);
    song.solo(0);
    song.skip(SAMPLE_RATE);
    song.restart();
    expect(song.frame).toBe(0);
    expect(same(renderAll(song), renderFresh(FOUR_MOD, (s) => s.solo(0)))).toBe(true);
    song.dispose();
  });
});

describe("checkpoints and seeking", () => {
  const INTERVAL = 2 * SAMPLE_RATE;

  it("records a checkpoint at the start of a row about every interval", () => {
    const song = engine.load(FOUR_MOD);
    const blocks: Float32Array[] = [];
    const { checkpoints, frames } = song.renderWithCheckpoints(INTERVAL, (b) =>
      blocks.push(b.slice())
    );
    // 15.36 s, so checkpoints after 2, 4, ... 14 s.
    expect(checkpoints).toHaveLength(7);
    checkpoints.forEach((cp, i) => {
      expect(cp.frame).toBeGreaterThanOrEqual((i + 1) * INTERVAL);
      // Rows are 120 ms here, so the next row starts within one.
      expect(cp.frame).toBeLessThan((i + 1) * INTERVAL + 0.12 * SAMPLE_RATE);
    });
    // The audio is the same as a plain render.
    const audio = new Float32Array(frames * 2);
    let at = 0;
    for (const b of blocks) {
      audio.set(b, at);
      at += b.length;
    }
    expect(same(audio, renderFresh(FOUR_MOD))).toBe(true);
    song.dispose();
  });

  it("jumps straight to a checkpoint's row when there's no pre-roll", () => {
    const song = engine.load(FOUR_MOD);
    const { checkpoints } = song.renderWithCheckpoints(INTERVAL);
    for (const cp of [...checkpoints].reverse()) {
      expect(song.seek(cp.frame, checkpoints, 0)).toBe(0);
      expect(song.frame).toBe(cp.frame);
      expect(song.position).toEqual({ order: cp.order, row: cp.row });
    }
    song.dispose();
  });

  it("seeks to any frame, with a pre-roll, as if rendered from the start", () => {
    const song = engine.load(FOUR_MOD);
    const { checkpoints } = song.renderWithCheckpoints(INTERVAL);
    const straight = renderFresh(FOUR_MOD);
    for (const seconds of [0.5, 3.3, 7.77, 12.01]) {
      const target = Math.round(seconds * SAMPLE_RATE);
      song.seek(target, checkpoints, SAMPLE_RATE);
      expect(song.frame).toBe(target);
      const after = render(song, SAMPLE_RATE / 2);
      expect(same(after, straight.subarray(target * 2, target * 2 + after.length))).toBe(true);
    }
    song.dispose();
  });

  it("restores a note that started before the checkpoint it jumps to", () => {
    // Channel 4's note starts at 0:00 and lasts the whole song.
    const song = engine.load(FOUR_MOD);
    song.solo(3);
    const { checkpoints } = song.renderWithCheckpoints(INTERVAL);
    const straight = renderFresh(FOUR_MOD, (s) => s.solo(3));
    const target = Math.round(9 * SAMPLE_RATE);
    song.seek(target, checkpoints, SAMPLE_RATE);
    const after = render(song, SAMPLE_RATE / 2);
    expect(after.some((v) => v !== 0)).toBe(true);
    expect(same(after, straight.subarray(target * 2, target * 2 + after.length))).toBe(true);
    song.dispose();
  });

  it("renders forward from where it is, rather than jumping, when it can", () => {
    const song = engine.load(FOUR_MOD);
    const { checkpoints } = song.renderWithCheckpoints(INTERVAL);
    song.seek(5 * SAMPLE_RATE, checkpoints, SAMPLE_RATE);
    // 5 s to 5.5 s is within the pre-roll, so it renders the half second.
    expect(song.seek(5.5 * SAMPLE_RATE, checkpoints, SAMPLE_RATE)).toBe(SAMPLE_RATE / 2);
    song.dispose();
  });

  it("renders from the start when no checkpoint is early enough", () => {
    const song = engine.load(FOUR_MOD);
    const { checkpoints } = song.renderWithCheckpoints(INTERVAL);
    expect(song.seek(SAMPLE_RATE, checkpoints, 3 * SAMPLE_RATE)).toBe(SAMPLE_RATE);
    expect(song.frame).toBe(SAMPLE_RATE);
    song.dispose();
  });

  it("only uses rows that play once, when a pattern loops", () => {
    const song = engine.load(LOOP_MOD);
    const used = new Set<number>();
    // Several intervals, so that checkpoints are tried on many of the rows
    for (let ms = 100; ms <= 500; ms += 30) {
      const { checkpoints, frames } = song.renderWithCheckpoints(
        Math.round((ms / 1000) * SAMPLE_RATE)
      );
      for (const cp of checkpoints) {
        used.add(cp.row);
        // Jumping there leaves as much to play as in a straight render
        song.skip(Number.MAX_SAFE_INTEGER);
        expect(song.seek(cp.frame, checkpoints, 0)).toBe(0);
        song.skip(Number.MAX_SAFE_INTEGER);
        expect(song.frame).toBe(frames);
      }
    }
    // Rows 8 to 23 are in the loop. The rows around them can be used.
    const rows = [...used];
    expect(rows.filter((row) => row >= 8 && row <= 23)).toEqual([]);
    expect(rows.some((row) => row < 8)).toBe(true);
    expect(rows.some((row) => row > 23)).toBe(true);
    song.dispose();
  });
});

describe("random volume, pan and vibrato", () => {
  it("renders identically every time, however it's split up", () => {
    const first = renderFresh(RANDOM_IT);
    expect(same(renderFresh(RANDOM_IT), first)).toBe(true);

    const song = engine.load(RANDOM_IT);
    const pieces = [1, 127, 128, 1000, 5000].map((n) => render(song, n));
    let at = 0;
    for (const piece of pieces) {
      expect(same(piece, first.subarray(at, at + piece.length))).toBe(true);
      at += piece.length;
    }
    song.restart();
    expect(same(renderAll(song), first)).toBe(true);
    song.dispose();
  });

  it("renders identically in a separate instance of the engine", async () => {
    const { default: createEngine } = await import("../wasm/engine.mjs");
    const other = new ModuleEngine(await createEngine()).load(RANDOM_IT);
    expect(same(renderAll(other), renderFresh(RANDOM_IT))).toBe(true);
    other.dispose();
  });

  it("varies the notes", () => {
    // Channel 1 repeats its 8 notes every 32 rows (3.84 s), at random volumes
    const audio = renderFresh(RANDOM_IT, (s) => s.solo(0));
    const peak = (row: number) => {
      const from = Math.round(row * 0.12 * SAMPLE_RATE) + 1000;
      return audio
        .subarray(from * 2, (from + 2000) * 2)
        .reduce((max, v) => Math.max(max, Math.abs(v)), 0);
    };
    const peaks = new Set([0, 32, 64, 96].map((row) => peak(row).toFixed(3)));
    expect(peaks.size).toBeGreaterThan(1);
  });

  it("gives each channel the same random numbers alone as in the mix", () => {
    const all = renderFresh(RANDOM_IT);
    const stems = [0, 1, 2].map((ch) => renderFresh(RANDOM_IT, (s) => s.solo(ch)));
    let maxError = 0;
    for (let i = 0; i < all.length; i++) {
      const sum = stems[0][i] + stems[1][i] + stems[2][i];
      maxError = Math.max(maxError, Math.abs(sum - all[i]));
    }
    expect(maxError).toBeLessThan(1e-5);
  });

  it("unmutes a channel as if it had never been muted", () => {
    // Channel 2's vibrato builds up over its note
    const song = engine.load(RANDOM_IT);
    song.solo(0);
    song.skip(SAMPLE_RATE);
    song.solo(null);
    song.skip(SAMPLE_RATE / 10); // past the volume ramp
    const after = render(song, SAMPLE_RATE / 2);
    const from = (SAMPLE_RATE + SAMPLE_RATE / 10) * 2;
    expect(same(after, renderFresh(RANDOM_IT).subarray(from, from + after.length))).toBe(true);
    song.dispose();
  });

  it("seeks as if rendered from the start", () => {
    const song = engine.load(RANDOM_IT);
    const { checkpoints } = song.renderWithCheckpoints(2 * SAMPLE_RATE);
    expect(checkpoints.length).toBeGreaterThan(4);
    const straight = renderFresh(RANDOM_IT);
    // Channel 2 and 3's notes last 1.92 s, so this pre-roll covers them
    for (const seconds of [5.1, 9.3, 14.02]) {
      const target = Math.round(seconds * SAMPLE_RATE);
      song.seek(target, checkpoints, 2 * SAMPLE_RATE);
      const after = render(song, SAMPLE_RATE / 2);
      expect(same(after, straight.subarray(target * 2, target * 2 + after.length))).toBe(true);
    }
    song.dispose();
  });
});
