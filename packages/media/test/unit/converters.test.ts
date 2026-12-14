import { describe, expect, it } from "vitest";
import { buildMp3Command } from "../../src/services/mp3-converter";
import {
  channelFromStemName,
  encodeWav,
  stemNameForChannel,
} from "../../src/services/module-converter";
import { parseWav } from "../../src/services/waveform";
import {
  buildMixCommand,
  getAudioExtension,
} from "../../src/services/queue/track-regeneration-queue";

describe("buildMp3Command", () => {
  it("fails the pipeline if any stage fails", () => {
    const command = buildMp3Command("/tmp/in.wav", "/tmp/out.mp3", 320);
    expect(command.startsWith("set -o pipefail;")).toBe(true);
    expect(command).toContain('-i "/tmp/in.wav"');
    expect(command).toContain("lame -b 320 --cbr");
    expect(command).toContain('cat > "/tmp/out.mp3"');
  });

  it.each([0, -1, 1.5, NaN])("rejects an invalid bitrate (%s)", (kbps) => {
    expect(() => buildMp3Command("a", "b", kbps)).toThrow();
  });
});

describe("stem names and channels", () => {
  it("names a stem after its channel, numbered from 1, as the old tools did", () => {
    expect(stemNameForChannel(0)).toBe("Track 01");
    expect(stemNameForChannel(9)).toBe("Track 10");
    expect(stemNameForChannel(31)).toBe("Track 32");
  });

  it("reads the channel back from the name", () => {
    expect(channelFromStemName("Track 01")).toBe(0);
    expect(channelFromStemName("Track 12")).toBe(11);
    expect(channelFromStemName("Bass")).toBeNull();
    expect(channelFromStemName("Track 1 (edit)")).toBeNull();
  });
});

describe("encodeWav", () => {
  it("writes a 16-bit PCM WAV at the engine's sample rate", () => {
    const wav = encodeWav(Int16Array.from([1, -1, 32767, -32768]), 2);
    const { format, data } = parseWav(wav);
    expect(format).toMatchObject({
      audioFormat: 1,
      channels: 2,
      sampleRate: 44100,
      bitDepth: 16,
      blockAlign: 4,
    });
    expect([...new Int16Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.length))]).toEqual([
      1, -1, 32767, -32768,
    ]);
  });
});


describe("buildMixCommand", () => {
  it("sums every stem at full volume, then limits peaks so the mix can't clip", () => {
    const command = buildMixCommand(["/t/a.wav", "/t/b.wav", "/t/c.wav"], "/t/out.wav");
    expect(command).toBe(
      'ffmpeg -loglevel error -i "/t/a.wav" -i "/t/b.wav" -i "/t/c.wav" -filter_complex "amix=inputs=3:duration=longest:weights=1 1 1:normalize=0,alimiter=limit=0.97:level=0:latency=1" -c:a pcm_s16le "/t/out.wav"'
    );
  });

  it("requires at least one stem", () => {
    expect(() => buildMixCommand([], "/t/out.wav")).toThrow();
  });
});

describe("getAudioExtension", () => {
  it.each([
    ["stems/123-bass.wav", "wav"],
    ["tracks/123-my.wav_mix.flac", "flac"],
    ["tracks/123-Song.MP3", "mp3"],
    ["https://example.com/a/b.flac?X-Amz=1.wav", "flac"],
    ["file:///tmp/uploads/song.wav", "wav"],
    ["no-extension", undefined],
    ["dir.wav/file", undefined],
  ])("%s -> %s", (input, expected) => {
    expect(getAudioExtension(input)).toBe(expected);
  });
});
