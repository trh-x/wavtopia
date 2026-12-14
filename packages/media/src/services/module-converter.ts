import {
  ENGINE_VERSION,
  SAMPLE_RATE,
  isMonoBlock,
  loadEngine,
  type Checkpoint,
  type Song,
} from "@wavtopia/module-engine";
import { SourceFormat } from "@wavtopia/core-storage";
import { AppError } from "../middleware/errorHandler";

export interface ConvertedStem {
  name: string;
  type: string;
  buffer: Buffer;
  filename: string;
  /** The module channel the stem plays, numbered from 0. */
  channel: number;
}

const MODULE_FORMATS: ReadonlySet<string> = new Set([
  SourceFormat.XM,
  SourceFormat.IT,
  SourceFormat.S3M,
  SourceFormat.MOD,
]);

/** Whether a track's original format is a tracker module (not audio). */
export function isModuleFormat(format: string | null | undefined): boolean {
  return !!format && MODULE_FORMATS.has(format);
}

export interface ConversionResult {
  fullTrackWavBuffer: Buffer;
  stems: ConvertedStem[];
  /** Seek checkpoints from the full mix's render, for Track.seekCheckpoints. */
  checkpoints: Checkpoint[];
  /** Whether the module plays in mono. Its WAVs then have one channel. */
  mono: boolean;
  /** The engine build that rendered it, for Track.renderEngine. */
  renderEngine: string;
}

/** How often the full mix's render records a seek checkpoint. */
export const CHECKPOINT_INTERVAL_SECONDS = 10;

/**
 * Collects rendered audio (interleaved stereo floats) as 16-bit PCM, as the
 * old tools wrote it, for a WAV file.
 */
class PcmCollector {
  private samples: Int16Array;
  private length = 0;
  /** Whether any sample so far was non-zero, before rounding. */
  hasSound = false;

  constructor(
    private readonly channels: 1 | 2,
    estimatedFrames: number
  ) {
    this.samples = new Int16Array(Math.max(1, estimatedFrames) * channels);
  }

  add(block: Float32Array): void {
    const frames = block.length >> 1;
    this.reserve(frames * this.channels);
    const out = this.samples;
    let at = this.length;
    for (let i = 0; i < frames; i++) {
      const left = block[i * 2];
      if (this.channels === 2) {
        const right = block[i * 2 + 1];
        if (left !== 0 || right !== 0) this.hasSound = true;
        out[at++] = toInt16(left);
        out[at++] = toInt16(right);
      } else {
        // Mono modules render identical channels, so either will do.
        if (left !== 0) this.hasSound = true;
        out[at++] = toInt16(left);
      }
    }
    this.length = at;
  }

  /** The audio as a WAV file, keeping only the left channel if `mono`. */
  toWav(mono = false): Buffer {
    const all = this.samples.subarray(0, this.length);
    if (mono && this.channels === 2) {
      const left = new Int16Array(all.length / 2);
      for (let i = 0; i < left.length; i++) left[i] = all[i * 2];
      return encodeWav(left, 1);
    }
    return encodeWav(all, this.channels);
  }

  private reserve(extra: number): void {
    if (this.length + extra <= this.samples.length) return;
    const grown = new Int16Array(
      Math.max(this.length + extra, Math.ceil(this.samples.length * 1.5))
    );
    grown.set(this.samples.subarray(0, this.length));
    this.samples = grown;
  }
}

function toInt16(sample: number): number {
  const clipped = sample > 1 ? 1 : sample < -1 ? -1 : sample;
  return Math.round(clipped * 32767);
}

/** Encodes 16-bit PCM samples (interleaved, if stereo) as a WAV file. */
export function encodeWav(samples: Int16Array, channels: number): Buffer {
  const dataBytes = samples.length * 2;
  const wav = Buffer.alloc(44 + dataBytes);
  wav.write("RIFF", 0, "ascii");
  wav.writeUInt32LE(36 + dataBytes, 4);
  wav.write("WAVE", 8, "ascii");
  wav.write("fmt ", 12, "ascii");
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); // PCM
  wav.writeUInt16LE(channels, 22);
  wav.writeUInt32LE(SAMPLE_RATE, 24);
  wav.writeUInt32LE(SAMPLE_RATE * channels * 2, 28);
  wav.writeUInt16LE(channels * 2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36, "ascii");
  wav.writeUInt32LE(dataBytes, 40);
  Buffer.from(samples.buffer, samples.byteOffset, dataBytes).copy(wav, 44);
  return wav;
}

/** "Track 05" for channel 4, as milkycli and Schism Tracker named stems. */
export function stemNameForChannel(channel: number): string {
  return `Track ${String(channel + 1).padStart(2, "0")}`;
}

/** The channel a stem named by stemNameForChannel plays, or null. */
export function channelFromStemName(name: string): number | null {
  const match = /^Track (\d+)$/.exec(name);
  return match ? Number(match[1]) - 1 : null;
}

// Rendering runs on the event loop, one song at a time, which takes up to
// about a second on the server. Yielding between renders keeps the service
// responsive (HTTP requests, and BullMQ renewing its job locks).
const yieldToEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

async function loadSong(moduleBuffer: Buffer): Promise<Song> {
  const engine = await loadEngine();
  try {
    return engine.load(new Uint8Array(moduleBuffer));
  } catch (error) {
    throw new AppError(400, "The module could not be read");
  }
}

function estimatedFrames(song: Song): number {
  return Math.ceil((song.durationSeconds + 1) * SAMPLE_RATE);
}

/** Renders the song from its start with only `channel` playing. */
function renderChannel(song: Song, channel: number, channels: 1 | 2) {
  song.solo(channel);
  song.restart();
  const pcm = new PcmCollector(channels, estimatedFrames(song));
  song.renderToEnd((block) => pcm.add(block));
  return pcm;
}

/**
 * Renders a module with libopenmpt (see @wavtopia/module-engine): the full
 * mix, and each channel that makes any sound on its own, as a stem. Stems are
 * named after their channel ("Track 05" is channel 4), as milkycli and Schism
 * Tracker named them, and with the same rule for which channels get one.
 */
export async function convertModuleToWAV(
  moduleBuffer: Buffer
): Promise<ConversionResult> {
  const song = await loadSong(moduleBuffer);
  try {
    const full = new PcmCollector(2, estimatedFrames(song));
    let mono = true;
    const { checkpoints } = song.renderWithCheckpoints(
      CHECKPOINT_INTERVAL_SECONDS * SAMPLE_RATE,
      (block) => {
        if (mono && !isMonoBlock(block)) mono = false;
        full.add(block);
      }
    );
    const fullTrackWavBuffer = full.toWav(mono);

    const stems: ConvertedStem[] = [];
    for (let channel = 0; channel < song.channels; channel++) {
      await yieldToEventLoop();
      const pcm = renderChannel(song, channel, mono ? 1 : 2);
      if (!pcm.hasSound) continue;
      const name = stemNameForChannel(channel);
      stems.push({
        name,
        type: "audio",
        buffer: pcm.toWav(),
        filename: `${name.toLowerCase().replace(" ", "_")}.wav`,
        channel,
      });
    }

    return {
      fullTrackWavBuffer,
      stems,
      checkpoints,
      mono,
      renderEngine: ENGINE_VERSION,
    };
  } catch (error) {
    console.error("Error converting module to WAV:", error);
    if (error instanceof AppError) throw error;
    throw new AppError(500, "Failed to convert module to WAV stems");
  } finally {
    song.dispose();
  }
}

/** Renders one channel of a module (numbered from 0) as a WAV file. */
export async function convertModuleChannelToWAV(
  moduleBuffer: Buffer,
  channel: number
): Promise<Buffer> {
  const song = await loadSong(moduleBuffer);
  try {
    if (channel < 0 || channel >= song.channels) {
      throw new AppError(
        404,
        `The module has no channel ${channel}; it has ${song.channels}`
      );
    }
    // The full mix decides whether the module is mono; one channel alone
    // can't, since a stereo module's channel can be panned to the centre.
    let mono = true;
    song.renderToEnd((block) => {
      if (mono && !isMonoBlock(block)) mono = false;
    });
    await yieldToEventLoop();
    return renderChannel(song, channel, mono ? 1 : 2).toWav();
  } finally {
    song.dispose();
  }
}
