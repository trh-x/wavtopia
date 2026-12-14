import { ENGINE_VERSION, type Checkpoint } from "@wavtopia/module-engine/shared";
import type { Track } from "@/types";
import type { StemChannel } from "./muting";

/** The stems the engine can play, if it can play all of the track's. */
export function moduleStems(track: Track): StemChannel[] | null {
  const stems: StemChannel[] = [];
  for (const stem of track.stems ?? []) {
    // A stem made from uploaded audio (in a fork) has no channel. Mixing
    // those with the engine is still to come, so such tracks use the MP3s.
    if (stem.channel === null || stem.channel === undefined) return null;
    stems.push({ id: stem.id, channel: stem.channel });
  }
  return stems;
}

/** Whether the module player can play this track. */
export function isModulePlayable(track: Track): boolean {
  return (
    !!track.renderEngine?.startsWith("libopenmpt-") &&
    !!track.duration &&
    !!track.originalUrl &&
    !track.originalUrl.startsWith("file://") &&
    moduleStems(track) !== null
  );
}

/**
 * The seek checkpoints, if they came from this build of the engine: another
 * build's would be in the wrong places. Without them, seeks still land
 * exactly, but take longer.
 */
export function usableCheckpoints(track: Track): Checkpoint[] {
  if (track.renderEngine !== ENGINE_VERSION) return [];
  return Array.isArray(track.seekCheckpoints)
    ? (track.seekCheckpoints as unknown as Checkpoint[])
    : [];
}
