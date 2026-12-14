import { isMonoBlock, type Song } from "./engine";
import { FlacEncoder, type FlacModule } from "./flac";
import { SAMPLE_RATE } from "./settings";

/**
 * Turning rendered audio into WAV and FLAC files, the same way on the server
 * (the media service's stored audio) and in the browser (downloads), so all
 * of them have the same samples.
 */

/**
 * Converts rendered audio (interleaved stereo floats) to 16-bit samples,
 * clipped and rounded, keeping only the left channel if `channels` is 1
 * (mono songs render identical channels).
 */
export function toPcm16(block: Float32Array, channels: 1 | 2): Int16Array {
  const frames = block.length >> 1;
  const out = new Int16Array(frames * channels);
  if (channels === 2) {
    for (let i = 0; i < block.length; i++) out[i] = toInt16(block[i]);
  } else {
    for (let i = 0; i < frames; i++) out[i] = toInt16(block[i * 2]);
  }
  return out;
}

/**
 * Collects rendered audio (interleaved stereo floats) as 16-bit PCM, as the
 * old tools wrote it.
 */
export class PcmCollector {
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
  toWav(mono = false): Uint8Array {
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
export function encodeWav(samples: Int16Array, channels: number): Uint8Array {
  const dataBytes = samples.length * 2;
  const wav = new Uint8Array(44 + dataBytes);
  const view = new DataView(wav.buffer);
  const ascii = (at: number, text: string) => {
    for (let i = 0; i < text.length; i++) wav[at + i] = text.charCodeAt(i);
  };
  ascii(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, channels, true);
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  ascii(36, "data");
  view.setUint32(40, dataBytes, true);
  // WAV is little-endian, as are the platforms this runs on
  wav.set(new Uint8Array(samples.buffer, samples.byteOffset, dataBytes), 44);
  return wav;
}

/** Frames to allow for when collecting a whole song. */
export function estimatedFrames(song: Song): number {
  return Math.ceil((song.durationSeconds + 1) * SAMPLE_RATE);
}

/**
 * Whether the song plays in mono (identical channels throughout). Renders
 * from the start, stopping at the first frame that differs, so a stereo song
 * usually takes a moment and a mono one a full render. Leaves the song back
 * at its start.
 */
export function detectMono(song: Song): boolean {
  song.restart();
  const block = new Float32Array(4096 * 2);
  let mono = true;
  for (;;) {
    const frames = song.render(block);
    if (frames === 0) break;
    if (!isMonoBlock(block.subarray(0, frames * 2))) {
      mono = false;
      break;
    }
  }
  song.restart();
  return mono;
}

export interface RenderOptions {
  /** Render only this channel (numbered from 0), as a stem. */
  channel?: number;
  /** Called as rendering goes, with the fraction done (0 to 1). */
  onProgress?: (fraction: number) => void;
}

/**
 * Renders a song from the start, the full mix or one channel, as 16-bit
 * samples, a block at a time. They're mono if the song is (as the media
 * service renders them), and stereo otherwise. Returns the channel count.
 */
export function renderPcm16(
  song: Song,
  options: RenderOptions,
  onBlock: (samples: Int16Array, channels: 1 | 2) => void
): 1 | 2 {
  const { channel, onProgress } = options;
  const channels = detectMono(song) ? 1 : 2;
  song.solo(channel ?? null);
  song.restart();
  const expected = estimatedFrames(song);
  let lastReport = 0;
  song.renderToEnd((block, frame) => {
    onBlock(toPcm16(block, channels), channels);
    if (onProgress && frame - lastReport >= SAMPLE_RATE * 5) {
      lastReport = frame;
      onProgress(Math.min(0.99, frame / expected));
    }
  });
  onProgress?.(1);
  return channels;
}

/** Renders a song from the start as a WAV file (see renderPcm16). */
export function renderWav(song: Song, options: RenderOptions = {}): Uint8Array {
  const blocks: Int16Array[] = [];
  let length = 0;
  const channels = renderPcm16(song, options, (samples) => {
    blocks.push(samples);
    length += samples.length;
  });
  const all = new Int16Array(length);
  let at = 0;
  for (const block of blocks) {
    all.set(block, at);
    at += block.length;
  }
  return encodeWav(all, channels);
}

/**
 * Renders a song from the start as a FLAC file (see renderPcm16), encoding as
 * it renders, so the whole song is never held uncompressed.
 */
export function renderFlac(
  song: Song,
  flac: FlacModule,
  options: RenderOptions = {}
): Uint8Array {
  let encoder: FlacEncoder | null = null;
  try {
    renderPcm16(song, options, (samples, channels) => {
      encoder ??= new FlacEncoder(flac, channels);
      encoder.add(samples);
    });
    // A song with no frames at all still gets a (silent) file
    encoder ??= new FlacEncoder(flac, 2);
    return encoder.finish();
  } catch (error) {
    (encoder as FlacEncoder | null)?.dispose();
    throw error;
  }
}
