import { createHash } from "crypto";
import { readFileSync } from "fs";
import path from "path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  FlacEncoder,
  ModuleEngine,
  loadEngine,
  loadFlac,
  renderFlac,
  renderWav,
  type FlacModule,
} from "../src";

const fixture = (name: string) =>
  new Uint8Array(readFileSync(path.join(__dirname, "fixtures", name)));
const FOUR_MOD = fixture("four.mod");
const MONO_S3M = fixture("mono.s3m");

let engine: ModuleEngine;
let flac: FlacModule;
beforeAll(async () => {
  [engine, flac] = await Promise.all([loadEngine(), loadFlac()]);
});

/**
 * Reads a FLAC file's STREAMINFO block: the audio's format, length and the
 * MD5 of its samples, which libFLAC works out from what it was given.
 */
function streamInfo(file: Uint8Array) {
  const magic = String.fromCharCode(...file.subarray(0, 4));
  const blockType = file[4] & 0x7f;
  const info = file.subarray(8, 8 + 34);
  // Bytes 10-17: 20 bits of sample rate, 3 of channels - 1, 5 of bits per
  // sample - 1, then 36 of total samples
  const sampleRate = (info[10] << 12) | (info[11] << 4) | (info[12] >> 4);
  const channels = ((info[12] >> 1) & 0x07) + 1;
  const bitsPerSample = (((info[12] & 0x01) << 4) | (info[13] >> 4)) + 1;
  const totalSamples =
    (info[13] & 0x0f) * 2 ** 32 +
    ((info[14] << 24) >>> 0) +
    (info[15] << 16) +
    (info[16] << 8) +
    info[17];
  const md5 = Buffer.from(info.subarray(18, 34)).toString("hex");
  return { magic, blockType, sampleRate, channels, bitsPerSample, totalSamples, md5 };
}

/** The MD5 of a WAV file's samples, as FLAC works it out. */
function wavSamplesMd5(wav: Uint8Array) {
  return createHash("md5").update(wav.subarray(44)).digest("hex");
}

function render(bytes: Uint8Array, channel?: number) {
  const song = engine.load(bytes);
  const wav = renderWav(song, { channel });
  const file = renderFlac(song, flac, { channel });
  song.dispose();
  return { wav, file, frames: (wav.length - 44) / (wav[22] * 2) };
}

describe("renderFlac", () => {
  it("encodes exactly the samples of the WAV render, smaller", () => {
    const { wav, file, frames } = render(FOUR_MOD);
    expect(streamInfo(file)).toEqual({
      magic: "fLaC",
      blockType: 0,
      sampleRate: 44100,
      channels: 2,
      bitsPerSample: 16,
      totalSamples: frames,
      md5: wavSamplesMd5(wav),
    });
    expect(file.length).toBeLessThan(wav.length / 2);
  });

  it("encodes a stem, from its channel", () => {
    const { wav, file, frames } = render(FOUR_MOD, 1);
    expect(streamInfo(file)).toMatchObject({
      totalSamples: frames,
      md5: wavSamplesMd5(wav),
    });
  });

  it("encodes a mono module in mono", () => {
    const { wav, file, frames } = render(MONO_S3M);
    expect(streamInfo(file)).toMatchObject({
      channels: 1,
      totalSamples: frames,
      md5: wavSamplesMd5(wav),
    });
  });

  it("reports progress, ending at 1", () => {
    const song = engine.load(FOUR_MOD);
    const reports: number[] = [];
    renderFlac(song, flac, { onProgress: (fraction) => reports.push(fraction) });
    song.dispose();
    expect(reports.at(-1)).toBe(1);
  });
});

describe("FlacEncoder", () => {
  it("encodes blocks of any size, and a file with no audio", () => {
    const samples = Int16Array.from({ length: 10000 * 2 }, (_, i) =>
      Math.round(Math.sin(i / 20) * 10000)
    );
    const encoder = new FlacEncoder(flac, 2);
    encoder.add(samples.subarray(0, 334));
    expect(() => encoder.add(samples.subarray(334, 335))).toThrow(RangeError);
    encoder.add(samples.subarray(334));
    const info = streamInfo(encoder.finish());
    expect(info.totalSamples).toBe(10000);
    expect(info.md5).toBe(
      createHash("md5").update(Buffer.from(samples.buffer)).digest("hex")
    );

    expect(streamInfo(new FlacEncoder(flac, 1).finish())).toMatchObject({
      magic: "fLaC",
      channels: 1,
      totalSamples: 0,
    });
  });
});
