import { readFileSync } from "fs";
import path from "path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  ModuleEngine,
  PcmCollector,
  detectMono,
  encodeWav,
  loadEngine,
  renderWav,
} from "../src";

const fixture = (name: string) =>
  new Uint8Array(readFileSync(path.join(__dirname, "fixtures", name)));
const FOUR_MOD = fixture("four.mod");
const MONO_S3M = fixture("mono.s3m");

let engine: ModuleEngine;
beforeAll(async () => {
  engine = await loadEngine();
});

/** Reads a 16-bit PCM WAV's channel count and samples. */
function readWav(wav: Uint8Array) {
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const text = (at: number) => String.fromCharCode(...wav.subarray(at, at + 4));
  return {
    riff: text(0),
    wave: text(8),
    format: view.getUint16(20, true),
    channels: view.getUint16(22, true),
    sampleRate: view.getUint32(24, true),
    bitDepth: view.getUint16(34, true),
    dataBytes: view.getUint32(40, true),
    samples: new Int16Array(wav.slice(44).buffer),
  };
}

/** Compares bytes directly: toEqual takes seconds on a whole song. */
const sameBytes = (a: Uint8Array, b: Uint8Array) => Buffer.compare(a, b) === 0;

/** A straight render collected as PCM, with `setup` applied first. */
function straightWav(bytes: Uint8Array, channels: 1 | 2, mono: boolean, setup?: (s: ReturnType<ModuleEngine["load"]>) => void) {
  const song = engine.load(bytes);
  setup?.(song);
  const pcm = new PcmCollector(channels, 1000);
  song.renderToEnd((block) => pcm.add(block));
  song.dispose();
  return pcm.toWav(mono);
}

describe("encodeWav", () => {
  it("writes a 16-bit PCM WAV at 44.1 kHz", () => {
    const wav = readWav(encodeWav(Int16Array.from([1, -1, 32767, -32768]), 2));
    expect(wav).toMatchObject({
      riff: "RIFF",
      wave: "WAVE",
      format: 1,
      channels: 2,
      sampleRate: 44100,
      bitDepth: 16,
      dataBytes: 8,
    });
    expect([...wav.samples]).toEqual([1, -1, 32767, -32768]);
  });
});

describe("PcmCollector", () => {
  it("clips and rounds to 16 bits, and notices sound", () => {
    const pcm = new PcmCollector(2, 1);
    expect(pcm.hasSound).toBe(false);
    pcm.add(Float32Array.from([0, 0, 0.5, -0.5, 2, -2]));
    expect(pcm.hasSound).toBe(true);
    // Math.round rounds halves up: 16383.5 to 16384, and -16383.5 to -16383
    expect([...readWav(pcm.toWav()).samples]).toEqual([
      0, 0, 16384, -16383, 32767, -32767,
    ]);
  });

  it("keeps the left channel for a mono file", () => {
    const pcm = new PcmCollector(2, 1);
    pcm.add(Float32Array.from([0.5, 0.5, -0.25, -0.25]));
    const wav = readWav(pcm.toWav(true));
    expect(wav.channels).toBe(1);
    expect([...wav.samples]).toEqual([16384, -8192]);
  });
});

describe("detectMono", () => {
  it("tells a mono module from a stereo one, and leaves it at the start", () => {
    const mono = engine.load(MONO_S3M);
    expect(detectMono(mono)).toBe(true);
    expect(mono.frame).toBe(0);
    mono.dispose();
    const stereo = engine.load(FOUR_MOD);
    expect(detectMono(stereo)).toBe(false);
    expect(stereo.frame).toBe(0);
    stereo.dispose();
  });
});

describe("renderWav", () => {
  it("renders the full mix as a stereo WAV, as a straight render", () => {
    const song = engine.load(FOUR_MOD);
    const wav = renderWav(song);
    song.dispose();
    expect(readWav(wav).channels).toBe(2);
    expect(sameBytes(wav, straightWav(FOUR_MOD, 2, false))).toBe(true);
  });

  it("renders one channel alone, as a stem", () => {
    const song = engine.load(FOUR_MOD);
    const wav = renderWav(song, { channel: 1 });
    song.dispose();
    expect(sameBytes(wav, straightWav(FOUR_MOD, 2, false, (s) => s.solo(1)))).toBe(true);
    expect(readWav(wav).samples.some((v) => v !== 0)).toBe(true);
  });

  it("renders a mono module in mono, even for one channel", () => {
    const song = engine.load(MONO_S3M);
    const full = readWav(renderWav(song));
    const stem = readWav(renderWav(song, { channel: 0 }));
    song.dispose();
    expect(full.channels).toBe(1);
    expect(stem.channels).toBe(1);
  });

  it("reports progress, ending at 1", () => {
    const song = engine.load(FOUR_MOD);
    const reports: number[] = [];
    renderWav(song, { onProgress: (fraction) => reports.push(fraction) });
    song.dispose();
    expect(reports.length).toBeGreaterThan(2);
    expect(reports.at(-1)).toBe(1);
    expect([...reports].sort((a, b) => a - b)).toEqual(reports);
  });
});
