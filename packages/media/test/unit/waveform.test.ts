import { describe, expect, it } from "vitest";
import {
  generateWaveformData,
  InvalidWavError,
  parseWav,
} from "../../src/services/waveform";
import { createWav, sine } from "../support/wav";

describe("generateWaveformData", () => {
  it.each([8, 16, 24, 32])(
    "computes the duration of %d-bit PCM audio correctly",
    async (bitDepth) => {
      const wav = createWav({ bitDepth, samples: sine(2) });
      const { duration } = await generateWaveformData(wav);
      expect(duration).toBeCloseTo(2, 5);
    }
  );

  it.each([32, 64])("supports %d-bit float audio", async (bitDepth) => {
    const wav = createWav({ bitDepth, float: true, samples: sine(1) });
    const { duration, peaks } = await generateWaveformData(wav);
    expect(duration).toBeCloseTo(1, 5);
    expect(Math.max(...peaks)).toBeCloseTo(0.5, 2);
  });

  it("supports WAVE_FORMAT_EXTENSIBLE files", async () => {
    const wav = createWav({
      bitDepth: 24,
      extensible: true,
      channels: 2,
      samples: sine(1.5, 8000, 2),
    });
    const { duration } = await generateWaveformData(wav);
    expect(duration).toBeCloseTo(1.5, 5);
  });

  it("computes the duration of stereo audio", async () => {
    const wav = createWav({ channels: 2, samples: sine(3, 8000, 2) });
    expect((await generateWaveformData(wav)).duration).toBeCloseTo(3, 5);
  });

  it.each([8, 16, 24, 32])(
    "normalises %d-bit peaks to the sample amplitude",
    async (bitDepth) => {
      const wav = createWav({ bitDepth, samples: sine(0.5) });
      const { peaks } = await generateWaveformData(wav);
      expect(Math.max(...peaks)).toBeCloseTo(0.5, 1);
      expect(Math.min(...peaks)).toBeCloseTo(-0.5, 1);
    }
  );

  it("produces a max/min peak pair for every 1000 samples", async () => {
    const wav = createWav({ samples: new Array(2500).fill(0.25) });
    const { peaks } = await generateWaveformData(wav);
    // 1000 + 1000 + 500 samples
    expect(peaks).toEqual([0.25, 0, 0.25, 0, 0.25, 0]);
  });

  it("ignores a trailing partial sample instead of throwing", async () => {
    const wav = createWav({ samples: new Array(10).fill(0.5) });
    // Append an odd byte to the data chunk and fix up its size
    const withExtraByte = Buffer.concat([wav, Buffer.from([0x7f])]);
    const dataOffset = withExtraByte.indexOf("data");
    withExtraByte.writeUInt32LE(
      withExtraByte.readUInt32LE(dataOffset + 4) + 1,
      dataOffset + 4
    );
    const { duration } = await generateWaveformData(withExtraByte);
    expect(duration).toBeCloseTo(10 / 8000, 8);
  });

  it("skips unknown chunks before the data", async () => {
    const wav = createWav({
      samples: sine(1),
      extraChunks: [{ id: "LIST", data: Buffer.from("INFOsome metadata") }],
    });
    expect((await generateWaveformData(wav)).duration).toBeCloseTo(1, 5);
  });

  it("handles an empty data chunk", async () => {
    const wav = createWav({ samples: [] });
    expect(await generateWaveformData(wav)).toEqual({ peaks: [], duration: 0 });
  });

  it("rejects buffers that aren't WAV files", async () => {
    await expect(generateWaveformData(Buffer.from("not a wav"))).rejects.toThrow(
      InvalidWavError
    );
  });

  it("rejects unsupported encodings", async () => {
    const wav = createWav({ samples: [0] });
    wav.writeUInt16LE(6, 20); // A-law
    await expect(generateWaveformData(wav)).rejects.toThrow(/Unsupported/);
  });
});

describe("parseWav", () => {
  it("reads the format", () => {
    const { format } = parseWav(
      createWav({ sampleRate: 44100, channels: 2, bitDepth: 24, samples: [] })
    );
    expect(format).toMatchObject({
      channels: 2,
      sampleRate: 44100,
      bitDepth: 24,
      blockAlign: 6,
      byteRate: 44100 * 6,
      float: false,
    });
  });

  it("requires fmt and data chunks", () => {
    const riffOnly = Buffer.concat([
      Buffer.from("RIFF"),
      Buffer.from([4, 0, 0, 0]),
      Buffer.from("WAVE"),
    ]);
    expect(() => parseWav(riffOnly)).toThrow(/Missing fmt/);
  });
});
