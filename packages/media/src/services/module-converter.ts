import {
  ENGINE_VERSION,
  PcmCollector,
  SAMPLE_RATE,
  estimatedFrames,
  isMonoBlock,
  loadEngine,
  renderWav,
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
    const fullTrackWavBuffer = toBuffer(full.toWav(mono));

    const stems: ConvertedStem[] = [];
    for (let channel = 0; channel < song.channels; channel++) {
      await yieldToEventLoop();
      const pcm = renderChannel(song, channel, mono ? 1 : 2);
      if (!pcm.hasSound) continue;
      const name = stemNameForChannel(channel);
      stems.push({
        name,
        type: "audio",
        buffer: toBuffer(pcm.toWav()),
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
    return toBuffer(renderWav(song, { channel }));
  } finally {
    song.dispose();
  }
}

function toBuffer(bytes: Uint8Array): Buffer {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}
