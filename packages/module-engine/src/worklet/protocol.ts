import type { Checkpoint } from "../engine";

/** The name the processor registers under. */
export const MODULE_PROCESSOR_NAME = "wavtopia-module-player";

/** Messages from the page to the processor. */
export type PlayerCommand =
  | { type: "load"; bytes: ArrayBuffer; checkpoints: Checkpoint[] }
  | { type: "play" }
  | { type: "pause" }
  /** Moves to a frame; playback continues from there if it was playing. */
  | { type: "seek"; frame: number }
  /** The channels (numbered from 0) to silence. */
  | { type: "mute"; channels: number[] };

/** Messages from the processor to the page. */
export type PlayerEvent =
  | { type: "loaded"; channels: number; durationSeconds: number }
  | { type: "error"; message: string }
  /**
   * Where playback is: `frame` is the next frame to be rendered, at the audio
   * context's `contextTime`. `seeking` is true while a seek is rendering its
   * pre-roll.
   */
  | {
      type: "position";
      frame: number;
      contextTime: number;
      playing: boolean;
      seeking: boolean;
    }
  /** The song has played to its end; playback has stopped there. */
  | { type: "ended"; frame: number };

/** A request to the render worker: the module, and a channel for a stem. */
export interface RenderRequest {
  bytes: ArrayBuffer;
  /** The channel to render alone (numbered from 0), or null for the mix. */
  channel: number | null;
  /** The file to make. */
  format: "wav" | "flac";
}

/** Replies from the render worker. */
export type RenderResponse =
  | { type: "progress"; fraction: number }
  /** The finished file, in the requested format. */
  | { type: "done"; file: ArrayBuffer }
  | { type: "error"; message: string };
