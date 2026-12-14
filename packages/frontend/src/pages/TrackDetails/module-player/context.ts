import { createContext, useContext } from "react";
import type { PlayMode, Source } from "./muting";

export interface ModulePlaybackValue {
  /** "loading" until the engine has loaded the module. */
  status: "loading" | "ready";
  mode: PlayMode;
  playing: boolean;
  /**
   * Whether this waveform shows as playing: the previewed source, or in sync
   * mode the full track, a layered stem or the soloed stem.
   */
  isPlaying: (source: Source) => boolean;
  /** In sync mode, whether a solo has silenced this waveform's sound. */
  isMuted: (source: Source) => boolean;
  isSoloed: (stemId: string) => boolean;
  /**
   * Whether this waveform's sound is what's being heard, which is what
   * counts as a play of it (see isAudible).
   */
  isHeard: (source: Source) => boolean;
  /**
   * A waveform's play button. In preview mode it plays that source, or
   * pauses it. In sync mode the full track's plays or pauses the whole mix,
   * and a stem's adds it to the layered stems or takes it out.
   */
  togglePlay: (source: Source) => void;
  /** Pauses, or goes back to the start if already paused. */
  stop: () => void;
  toggleSolo: (stemId: string) => void;
  seek: (seconds: number) => void;
  /** The position being heard, in seconds. */
  getSeconds: () => number;
  /** Calls `listener` when the position jumps or playback starts or stops. */
  subscribe: (listener: () => void) => () => void;
}

export const ModulePlaybackContext = createContext<ModulePlaybackValue | null>(null);

/**
 * The module player for this page, or null when the page uses the MP3
 * players instead.
 */
export function useModulePlayback(): ModulePlaybackValue | null {
  return useContext(ModulePlaybackContext);
}
