import type { Checkpoint, ModuleEngine, Song } from "../engine";
import { SAMPLE_RATE } from "../settings";
import type { PlayerCommand, PlayerEvent } from "./protocol";

/** The shortest pre-roll for a seek: phase 0 found 30 s restores nearly all notes. */
export const MIN_PREROLL_SECONDS = 30;
/** How long a seek's pre-roll may take, at the rate this device renders. */
export const PREROLL_BUDGET_MS = 100;
/** How much rendering a seek does per audio block, so audio keeps flowing. */
export const SEEK_SLICE_MS = 2;
/** How often to report the position while playing. */
const POSITION_INTERVAL_FRAMES = Math.round(SAMPLE_RATE * 0.05);
/** Frames per rendering call while seeking. */
const SEEK_CHUNK_FRAMES = 8192;

/**
 * The player inside the AudioWorklet, separate from the AudioWorklet API so
 * it can be tested in Node. The processor feeds it commands, asks it for
 * each block of audio, and sends on the events it emits.
 */
export class PlayerCore {
  private song: Song | null = null;
  private checkpoints: Checkpoint[] = [];
  private muted = new Set<number>();
  private playing = false;
  /** Frames still to render to finish a seek, or 0. */
  private seekRemaining = 0;
  private framesSinceReport = 0;
  /** Measured render speed, in frames per millisecond. */
  private framesPerMs = 0;

  constructor(
    private readonly engine: ModuleEngine,
    private readonly emit: (event: PlayerEvent) => void,
    private readonly now: () => number
  ) {}

  /** The pre-roll for seeks: what this device renders in PREROLL_BUDGET_MS. */
  get prerollFrames(): number {
    return Math.max(
      MIN_PREROLL_SECONDS * SAMPLE_RATE,
      Math.floor(this.framesPerMs * PREROLL_BUDGET_MS)
    );
  }

  command(command: PlayerCommand, contextTime: number): void {
    switch (command.type) {
      case "load":
        this.load(new Uint8Array(command.bytes), command.checkpoints);
        break;
      case "play":
        if (!this.song) return;
        this.playing = true;
        break;
      case "pause":
        this.playing = false;
        break;
      case "seek":
        if (!this.song) return;
        this.seekRemaining = this.song.prepareSeek(
          command.frame,
          this.checkpoints,
          this.prerollFrames
        );
        break;
      case "mute":
        this.muted = new Set(command.channels);
        this.applyMutes();
        break;
    }
    this.reportPosition(contextTime);
  }

  /**
   * Fills one block of audio. While a seek is rendering its pre-roll, the
   * block is silent.
   */
  process(left: Float32Array, right: Float32Array, contextTime: number): void {
    const song = this.song;
    if (!song || (!this.playing && this.seekRemaining === 0)) {
      left.fill(0);
      right.fill(0);
      return;
    }

    if (this.seekRemaining > 0) {
      this.continueSeek(song);
      left.fill(0);
      right.fill(0);
      if (this.seekRemaining === 0) this.reportPosition(contextTime);
      return;
    }

    const start = this.now();
    const frames = song.renderPlanar(left, right);
    this.measure(frames, this.now() - start);
    if (frames < left.length) {
      this.playing = false;
      this.emit({ type: "ended", frame: song.frame });
      this.reportPosition(contextTime);
      return;
    }
    this.framesSinceReport += frames;
    if (this.framesSinceReport >= POSITION_INTERVAL_FRAMES) {
      this.reportPosition(contextTime);
    }
  }

  private load(bytes: Uint8Array, checkpoints: Checkpoint[]): void {
    this.song?.dispose();
    this.song = null;
    this.playing = false;
    this.seekRemaining = 0;
    try {
      this.song = this.engine.load(bytes);
    } catch (error) {
      this.emit({
        type: "error",
        message: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    this.checkpoints = checkpoints;
    this.applyMutes();
    this.emit({
      type: "loaded",
      channels: this.song.channels,
      durationSeconds: this.song.durationSeconds,
    });
  }

  private applyMutes(): void {
    const song = this.song;
    if (!song) return;
    for (let ch = 0; ch < song.channels; ch++) {
      song.setMuted(ch, this.muted.has(ch));
    }
  }

  /** Renders part of a seek's pre-roll, for about SEEK_SLICE_MS. */
  private continueSeek(song: Song): void {
    const start = this.now();
    while (this.seekRemaining > 0) {
      const chunkStart = this.now();
      const want = Math.min(SEEK_CHUNK_FRAMES, this.seekRemaining);
      const got = song.skip(want);
      this.measure(got, this.now() - chunkStart);
      // The song ended before the target: stop at its end
      this.seekRemaining = got < want ? 0 : this.seekRemaining - got;
      if (this.now() - start >= SEEK_SLICE_MS) break;
    }
  }

  private measure(frames: number, ms: number): void {
    if (frames < 1024 || ms <= 0) return;
    const speed = frames / ms;
    // A moving average, so one slow block doesn't shrink the pre-roll much
    this.framesPerMs =
      this.framesPerMs === 0 ? speed : this.framesPerMs * 0.9 + speed * 0.1;
  }

  private reportPosition(contextTime: number): void {
    this.framesSinceReport = 0;
    if (!this.song) return;
    this.emit({
      type: "position",
      frame: this.song.frame + this.seekRemaining,
      contextTime,
      playing: this.playing,
      seeking: this.seekRemaining > 0,
    });
  }
}
