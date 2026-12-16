import type { EngineModule } from "./emscripten";
import {
  CTL_SETTINGS,
  RENDER_PARAM,
  RENDER_SETTINGS,
  SAMPLE_RATE,
} from "./settings";

/**
 * A point to restart rendering from when seeking: the order and row that
 * start at `frame` in a render from the beginning of the song.
 */
export interface Checkpoint {
  order: number;
  row: number;
  frame: number;
}

/** Frames rendered per call into the engine's scratch buffer. */
const BLOCK_FRAMES = 4096;

/**
 * libopenmpt renders at most this many frames at a time, in steps that start
 * at multiples of it, and its random numbers are seeded from the frame at the
 * start of each step. Random volume, pan and vibrato therefore depend only on
 * the position in the song, and come out the same in every render, and after
 * a seek. It's shorter than any tick (110 frames at the fastest tempo, 1000),
 * so no row can start and end within a step.
 */
const STEP_FRAMES = 64;

/** The engine: one WebAssembly instance, which can load many songs. */
export class ModuleEngine {
  constructor(private readonly wasm: EngineModule) {}

  /** libopenmpt's version, as it reports it (for example "0.8.10"). */
  get libraryVersion(): string {
    return this.getString("library_version");
  }

  /** Loads a module. Throws if libopenmpt can't read it. */
  load(bytes: Uint8Array): Song {
    return new Song(this.wasm, bytes);
  }

  private getString(key: string): string {
    const wasm = this.wasm;
    const keyPtr = wasm.stringToNewUTF8(key);
    const strPtr = wasm._openmpt_get_string(keyPtr);
    wasm._free(keyPtr);
    const value = wasm.UTF8ToString(strPtr);
    wasm._openmpt_free_string(strPtr);
    return value;
  }
}

/**
 * A loaded module, rendered from its start. `frame` counts the frames rendered
 * so far, which is the playback position: unlike libopenmpt's own position in
 * seconds, it doesn't drift from the audio.
 *
 * Call `dispose()` when done, to free its memory in the engine.
 */
export class Song {
  readonly channels: number;
  /** libopenmpt's estimate of the length in seconds. */
  readonly durationSeconds: number;
  /** Frames rendered since the start of the song. */
  frame = 0;

  private handle = 0;
  private mod = 0;
  private buffer = 0;
  private readonly bytes: Uint8Array;
  private readonly muted = new Set<number>();

  constructor(
    private readonly wasm: EngineModule,
    bytes: Uint8Array
  ) {
    this.bytes = bytes.slice();
    this.open();
    this.channels = wasm._openmpt_module_get_num_channels(this.mod);
    this.durationSeconds = wasm._openmpt_module_get_duration_seconds(this.mod);
    this.buffer = wasm._malloc(BLOCK_FRAMES * 2 * 4);
  }

  /** The module format, such as "xm", "it", "s3m" or "mod". */
  get format(): string {
    return this.metadata("type");
  }

  metadata(key: string): string {
    const wasm = this.wasm;
    const keyPtr = wasm.stringToNewUTF8(key);
    const strPtr = wasm._openmpt_module_get_metadata(this.mod, keyPtr);
    wasm._free(keyPtr);
    const value = wasm.UTF8ToString(strPtr);
    wasm._openmpt_free_string(strPtr);
    return value;
  }

  /** The order and row the next frame belongs to. */
  get position(): { order: number; row: number } {
    return {
      order: this.wasm._openmpt_module_get_current_order(this.mod),
      row: this.wasm._openmpt_module_get_current_row(this.mod),
    };
  }

  /**
   * Mutes or unmutes a channel (numbered from 0). Muting only silences the
   * channel's output: it keeps playing, so unmuting it later is seamless. A
   * channel that's switched off in the file always stays muted.
   */
  setMuted(channel: number, muted: boolean): void {
    this.checkChannel(channel);
    this.wasm._wt_set_channel_mute(this.handle, channel, muted ? 1 : 0);
    if (muted) this.muted.add(channel);
    else this.muted.delete(channel);
  }

  isMuted(channel: number): boolean {
    this.checkChannel(channel);
    return this.wasm._wt_get_channel_mute(this.handle, channel) !== 0;
  }

  /** Plays only `channel`, or every channel when it's null. */
  solo(channel: number | null): void {
    if (channel !== null) this.checkChannel(channel);
    for (let ch = 0; ch < this.channels; ch++) {
      this.setMuted(ch, channel !== null && ch !== channel);
    }
  }

  /**
   * Renders interleaved stereo frames into `out` (left, right, left, ...),
   * filling it unless the song ends. Returns the number of frames rendered,
   * which is 0 once the song has ended.
   */
  render(out: Float32Array): number {
    const frames = out.length >> 1;
    let done = 0;
    while (done < frames) {
      const got = this.read(Math.min(BLOCK_FRAMES, frames - done));
      if (got === 0) break;
      out.set(this.view(got), done * 2);
      done += got;
    }
    return done;
  }

  /**
   * Renders into separate left and right arrays, as an AudioWorklet needs.
   * Fills the rest with silence if the song ends. Returns the frames rendered.
   */
  renderPlanar(left: Float32Array, right: Float32Array): number {
    const frames = Math.min(left.length, right.length);
    let done = 0;
    while (done < frames) {
      const got = this.read(Math.min(BLOCK_FRAMES, frames - done));
      if (got === 0) break;
      const view = this.view(got);
      for (let i = 0; i < got; i++) {
        left[done + i] = view[i * 2];
        right[done + i] = view[i * 2 + 1];
      }
      done += got;
    }
    left.fill(0, done);
    right.fill(0, done);
    return done;
  }

  /**
   * Renders the rest of the song, calling `onBlock` with each block of
   * interleaved frames. The block is a view into the engine's memory, valid
   * only until `onBlock` returns. Returns the number of frames rendered.
   */
  renderToEnd(onBlock: (block: Float32Array, frame: number) => void): number {
    const start = this.frame;
    for (;;) {
      const frame = this.frame;
      const got = this.read(BLOCK_FRAMES);
      if (got === 0) break;
      onBlock(this.view(got), frame);
    }
    return this.frame - start;
  }

  /** Renders and discards up to `frames` frames. Returns how many it rendered. */
  skip(frames: number): number {
    let done = 0;
    while (done < frames) {
      const got = this.read(Math.min(BLOCK_FRAMES, frames - done));
      if (got === 0) break;
      done += got;
    }
    return done;
  }

  /**
   * Renders the rest of the song from the start, recording a checkpoint about
   * every `intervalFrames` frames, and calls `onBlock` with the audio as
   * `renderToEnd` does. The checkpoints are for `seek`. Rows that the song
   * plays more than once (inside a pattern loop) aren't used as checkpoints,
   * because jumping to one can't tell which time through the loop is meant.
   */
  renderWithCheckpoints(
    intervalFrames: number,
    onBlock?: (block: Float32Array, frame: number) => void
  ): { checkpoints: Checkpoint[]; frames: number } {
    if (this.frame !== 0) this.restart();
    const checkpoints: Checkpoint[] = [];
    // Every row played, to find rows the song plays again. Reading one step at
    // a time means no visit to a row is missed.
    const seen = new Map<string, number>(); // "order:row" -> visits
    const revisited = new Set<string>();
    let lastKey = "";
    let next = intervalFrames;

    const note = (key: string) => {
      if (key === lastKey) return;
      lastKey = key;
      const visits = (seen.get(key) ?? 0) + 1;
      seen.set(key, visits);
      if (visits > 1) revisited.add(key);
    };

    for (;;) {
      note(this.positionKey());
      if (this.frame >= next) {
        // Find where the next row starts by rendering one frame at a time.
        // The read that renders a row's first frame is the one that moves
        // the position on to that row.
        const before = this.positionKey();
        const frame = this.frame;
        const got = this.read(1);
        if (got === 0) break;
        onBlock?.(this.view(got), frame);
        if (this.positionKey() !== before) {
          checkpoints.push({ ...this.position, frame });
          next += intervalFrames;
        }
        continue;
      }
      const frame = this.frame;
      const got = this.read(Math.min(STEP_FRAMES, next - this.frame));
      if (got === 0) break;
      onBlock?.(this.view(got), frame);
    }

    return {
      checkpoints: checkpoints.filter(
        (cp) => !revisited.has(`${cp.order}:${cp.row}`)
      ),
      frames: this.frame,
    };
  }

  /**
   * Moves to `targetFrame`, so the next render continues from exactly there,
   * as if the song had been rendered from the start.
   *
   * libopenmpt's own seeking drops notes that were keyed off but are still
   * ringing, so this jumps to the latest checkpoint at least
   * `prerollFrames` before the target and renders forward from it. Notes
   * that started after that checkpoint come out exactly right. With no such
   * checkpoint it renders from the start. Moving forward by less than the
   * pre-roll just renders forward from the current position.
   *
   * Returns the number of frames it rendered to get there.
   */
  seek(
    targetFrame: number,
    checkpoints: readonly Checkpoint[],
    prerollFrames: number
  ): number {
    return this.skip(this.prepareSeek(targetFrame, checkpoints, prerollFrames));
  }

  /**
   * The first half of `seek`: jumps to where rendering forward should start,
   * and returns how many frames must then be rendered (with `skip`) to reach
   * the target. A player can render those in slices between audio blocks,
   * rather than all at once.
   */
  prepareSeek(
    targetFrame: number,
    checkpoints: readonly Checkpoint[],
    prerollFrames: number
  ): number {
    const target = Math.max(0, Math.floor(targetFrame));
    let from: Checkpoint | null = null;
    for (const cp of checkpoints) {
      if (cp.frame <= target - prerollFrames && (!from || cp.frame > from.frame)) {
        from = cp;
      }
    }
    const fromFrame = from ? from.frame : 0;
    if (!(this.frame <= target && this.frame >= fromFrame)) {
      if (from) {
        this.wasm._openmpt_module_set_position_order_row(
          this.mod,
          from.order,
          from.row
        );
        this.frame = from.frame;
        this.seedRandom();
      } else {
        this.restart();
      }
    }
    return target - this.frame;
  }

  /** Goes back to the start of the song, keeping the muted channels. */
  restart(): void {
    this.close();
    this.open();
    for (const ch of this.muted) this.wasm._wt_set_channel_mute(this.handle, ch, 1);
    this.frame = 0;
  }

  dispose(): void {
    this.close();
    if (this.buffer) this.wasm._free(this.buffer);
    this.buffer = 0;
  }

  private open(): void {
    const wasm = this.wasm;
    const ptr = wasm._malloc(this.bytes.length);
    wasm.HEAPU8.set(this.bytes, ptr);
    this.handle = wasm._wt_create(ptr, this.bytes.length);
    wasm._free(ptr);
    if (!this.handle) throw new Error("libopenmpt could not load the module");
    this.mod = wasm._wt_module(this.handle);
    // Play the song once, then stop.
    wasm._openmpt_module_set_repeat_count(this.mod, 0);
    for (const [name, value] of Object.entries(RENDER_SETTINGS)) {
      wasm._openmpt_module_set_render_param(
        this.mod,
        RENDER_PARAM[name as keyof typeof RENDER_PARAM],
        value
      );
    }
    for (const [ctl, value] of Object.entries(CTL_SETTINGS)) {
      const ctlPtr = wasm.stringToNewUTF8(ctl);
      const valuePtr = wasm.stringToNewUTF8(value);
      wasm._openmpt_module_ctl_set_text(this.mod, ctlPtr, valuePtr);
      wasm._free(ctlPtr);
      wasm._free(valuePtr);
    }
  }

  private close(): void {
    if (this.handle) this.wasm._wt_destroy(this.handle);
    this.handle = 0;
    this.mod = 0;
  }

  /**
   * Renders up to `frames` frames (at most BLOCK_FRAMES) into the buffer, one
   * step at a time. Returns fewer only when the song ends.
   */
  private read(frames: number): number {
    if (!this.handle) throw new Error("The song has been disposed of");
    let done = 0;
    while (done < frames) {
      const intoStep = this.frame % STEP_FRAMES;
      if (intoStep === 0) this.seedRandom();
      const got = this.wasm._openmpt_module_read_interleaved_float_stereo(
        this.mod,
        SAMPLE_RATE,
        Math.min(frames - done, STEP_FRAMES - intoStep),
        this.buffer + done * 2 * 4
      );
      if (got === 0) break;
      this.frame += got;
      done += got;
    }
    return done;
  }

  /** Seeds libopenmpt's random numbers for the step `frame` is in. */
  private seedRandom(): void {
    this.wasm._wt_seed_random(this.handle, Math.floor(this.frame / STEP_FRAMES));
  }

  /**
   * The frames just read. Taken from the engine's current memory each time,
   * because the memory can grow, which replaces HEAPF32.
   */
  private view(frames: number): Float32Array {
    const start = this.buffer >> 2;
    return this.wasm.HEAPF32.subarray(start, start + frames * 2);
  }

  private positionKey(): string {
    return `${this.wasm._openmpt_module_get_current_order(this.mod)}:${this.wasm._openmpt_module_get_current_row(this.mod)}`;
  }

  private checkChannel(channel: number): void {
    if (!Number.isInteger(channel) || channel < 0 || channel >= this.channels) {
      throw new RangeError(`No channel ${channel}: the song has ${this.channels}`);
    }
  }
}

/** Whether a block of interleaved stereo frames has identical channels. */
export function isMonoBlock(block: Float32Array): boolean {
  for (let i = 0; i < block.length; i += 2) {
    if (block[i] !== block[i + 1]) return false;
  }
  return true;
}
