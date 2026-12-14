/**
 * Which channels the module player silences, and which waveforms count as
 * playing, for the track page's two play modes. One engine plays every
 * channel, so the full track and each stem are views of the same playback.
 *
 * - Preview: playing a waveform plays that source alone: the full mix, or
 *   one stem's channel. One source at a time.
 * - Sync: the full track plays the whole mix. Playing stems instead layers
 *   them: each stem's play button adds it to the mix or takes it out, all in
 *   step. A solo plays one stem, over either.
 */
export type PlayMode = "preview" | "sync";

/** A waveform on the page: the full track, or a stem (by ID). */
export type Source = "full" | { stemId: string };

export interface StemChannel {
  id: string;
  /** The module channel the stem plays, numbered from 0. */
  channel: number;
}

export interface Selection {
  /** In preview mode, the source that plays. */
  source: Source;
  /**
   * In sync mode, the stems layered together, or null for the full track
   * (the whole mix).
   */
  layer: string[] | null;
  /** In sync mode, the soloed stem, if any. */
  soloStemId: string | null;
}

export const INITIAL_SELECTION: Selection = {
  source: "full",
  layer: null,
  soloStemId: null,
};

export function sameSource(a: Source, b: Source): boolean {
  if (a === "full" || b === "full") return a === b;
  return a.stemId === b.stemId;
}

/**
 * The stems that are heard, or null for the full mix. Stems that no longer
 * exist are ignored.
 */
function heardStems(
  stems: StemChannel[],
  mode: PlayMode,
  selection: Selection
): StemChannel[] | null {
  const pick = (ids: string[]) => stems.filter((stem) => ids.includes(stem.id));
  if (mode === "preview") {
    if (selection.source === "full") return null;
    const previewed = pick([selection.source.stemId]);
    return previewed.length > 0 ? previewed : null;
  }
  if (selection.soloStemId !== null) {
    const soloed = pick([selection.soloStemId]);
    if (soloed.length > 0) return soloed;
  }
  if (selection.layer === null) return null;
  return pick(selection.layer);
}

/**
 * The channels to silence. Channels with no stem are always silenced: they're
 * silent anyway, or their stem was removed from a fork.
 */
export function mutedChannels(
  channelCount: number,
  stems: StemChannel[],
  mode: PlayMode,
  selection: Selection
): number[] {
  const heard = heardStems(stems, mode, selection) ?? stems;
  const audible = new Set(heard.map((stem) => stem.channel));
  const muted: number[] = [];
  for (let ch = 0; ch < channelCount; ch++) {
    if (!audible.has(ch)) muted.push(ch);
  }
  return muted;
}

/**
 * Whether a waveform's sound is what's playing: it counts as a play of it
 * after a while. That's the full track when the whole mix plays; otherwise
 * each stem that's heard (the previewed stem, the soloed stem, or each
 * layered stem).
 */
export function isAudible(
  source: Source,
  stems: StemChannel[],
  mode: PlayMode,
  selection: Selection
): boolean {
  const heard = heardStems(stems, mode, selection);
  if (source === "full") return heard === null;
  return heard !== null && heard.some((stem) => stem.id === source.stemId);
}

/**
 * What a play button does in sync mode, as the old sync player did: the full
 * track's plays or pauses the whole mix; a stem's adds it to the layer, or
 * takes it out if it's playing. Either clears a solo. Taking out the last
 * stem pauses.
 */
export function syncPlayButton(
  selection: Selection,
  source: Source,
  playing: boolean
): { selection: Selection; action: "play" | "pause" | "continue" } {
  const unsoloed = { ...selection, soloStemId: null };
  if (source === "full") {
    // Pressing it while the whole mix is heard pauses; while stems or a solo
    // are heard, it goes back to the whole mix
    if (playing && selection.layer === null && selection.soloStemId === null) {
      return { selection, action: "pause" };
    }
    return { selection: { ...unsoloed, layer: null }, action: "play" };
  }

  const { stemId } = source;
  const layer = selection.layer ?? [];
  const inLayer = selection.layer !== null && layer.includes(stemId);
  if (playing && inLayer) {
    const rest = layer.filter((id) => id !== stemId);
    return rest.length > 0
      ? { selection: { ...unsoloed, layer: rest }, action: "continue" }
      : { selection: { ...unsoloed, layer: null }, action: "pause" };
  }
  return {
    selection: { ...unsoloed, layer: inLayer ? layer : [...layer, stemId] },
    action: "play",
  };
}
