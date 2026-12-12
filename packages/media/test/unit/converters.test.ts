import { describe, expect, it } from "vitest";
import { buildMp3Command } from "../../src/services/mp3-converter";
import { orderStemFiles } from "../../src/services/module-converter";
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

describe("orderStemFiles", () => {
  it("orders stems numerically, not lexicographically", () => {
    const files = [
      "output_10.wav",
      "output_2.wav",
      "full_track.wav",
      "output_1.wav",
      "input.XM",
      "output_9.wav",
    ];
    expect(orderStemFiles(files).map((f) => f.sourceFile)).toEqual([
      "output_1.wav",
      "output_2.wav",
      "output_9.wav",
      "output_10.wav",
    ]);
  });

  it("names stems after their track number", () => {
    expect(orderStemFiles(["output_03.wav"])).toEqual([
      {
        sourceFile: "output_03.wav",
        trackNum: "03",
        name: "Track 03",
        filename: "track_03.wav",
      },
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
