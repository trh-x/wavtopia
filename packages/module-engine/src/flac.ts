import { SAMPLE_RATE } from "./settings";

/** The functions wasm/flac.mjs exports (see native/flac.c). */
export interface FlacModule {
  HEAPU8: Uint8Array;
  HEAP32: Int32Array;
  _malloc(size: number): number;
  _free(ptr: number): void;
  _wt_flac_create(channels: number, sampleRate: number, level: number): number;
  _wt_flac_process(encoder: number, samples: number, frames: number): number;
  _wt_flac_finish(encoder: number): number;
  _wt_flac_data(encoder: number): number;
  _wt_flac_length(encoder: number): number;
  _wt_flac_destroy(encoder: number): void;
}

export type FlacFactory = () => Promise<FlacModule>;

/** libFLAC's default compression level, as the flac tool uses. */
export const FLAC_COMPRESSION_LEVEL = 5;

const BLOCK_FRAMES = 4096;

/**
 * Encodes 16-bit audio at SAMPLE_RATE as a FLAC file, in memory, a block at a
 * time. Call `finish` once, which also frees the encoder.
 */
export class FlacEncoder {
  private handle: number;
  private readonly buffer: number;

  constructor(
    private readonly wasm: FlacModule,
    private readonly channels: 1 | 2,
    level = FLAC_COMPRESSION_LEVEL
  ) {
    this.handle = wasm._wt_flac_create(channels, SAMPLE_RATE, level);
    if (!this.handle) throw new Error("libFLAC couldn't start an encoder");
    this.buffer = wasm._malloc(BLOCK_FRAMES * channels * 4);
  }

  /** Adds interleaved 16-bit samples: whole frames, one sample per channel. */
  add(samples: Int16Array): void {
    const frameSize = this.channels;
    if (samples.length % frameSize !== 0) {
      throw new RangeError(`${samples.length} samples isn't a whole number of frames`);
    }
    for (let at = 0; at < samples.length; at += BLOCK_FRAMES * frameSize) {
      const part = samples.subarray(at, at + BLOCK_FRAMES * frameSize);
      // Read HEAP32 each time: growing the memory replaces it
      this.wasm.HEAP32.set(part, this.buffer >> 2);
      if (!this.wasm._wt_flac_process(this.handle, this.buffer, part.length / frameSize)) {
        this.dispose();
        throw new Error("libFLAC couldn't encode the audio");
      }
    }
  }

  /** Finishes the file and returns it. */
  finish(): Uint8Array {
    try {
      if (!this.wasm._wt_flac_finish(this.handle)) {
        throw new Error("libFLAC couldn't finish the file");
      }
      const start = this.wasm._wt_flac_data(this.handle);
      const length = this.wasm._wt_flac_length(this.handle);
      return this.wasm.HEAPU8.slice(start, start + length);
    } finally {
      this.dispose();
    }
  }

  dispose(): void {
    if (!this.handle) return;
    this.wasm._wt_flac_destroy(this.handle);
    this.wasm._free(this.buffer);
    this.handle = 0;
  }
}
