import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { api } from "@/api/client";
import { useAuthToken } from "@/hooks/useAuthToken";
import type { Track } from "@/types";
import { ModulePlaybackContext, type ModulePlaybackValue } from "./context";
import {
  INITIAL_SELECTION,
  isAudible,
  mutedChannels,
  sameSource,
  syncPlayButton,
  type PlayMode,
  type Selection,
  type Source,
} from "./muting";
import { ModulePlayer, modulePlayerUnavailableReason } from "./ModulePlayer";
import { isModulePlayable, moduleStems, usableCheckpoints } from "./playable";

/**
 * Plays a module track with libopenmpt in the browser: one engine plays the
 * full track and every stem, so they're always in step. Tracks it can't play,
 * and browsers that can't run it, keep the MP3 players (the context is null).
 */
export function ModulePlaybackProvider({
  track,
  mode,
  children,
}: {
  track: Track;
  mode: PlayMode;
  children: ReactNode;
}) {
  const { token } = useAuthToken();
  const unavailableReason = modulePlayerUnavailableReason();
  const playable = isModulePlayable(track) && unavailableReason === null;

  // Say why a track the player could play is using the MP3s instead
  useEffect(() => {
    if (isModulePlayable(track) && unavailableReason) {
      console.info(`Playing the MP3s, not the module player: ${unavailableReason}.`);
    }
  }, [track.id, unavailableReason]); // eslint-disable-line react-hooks/exhaustive-deps
  const [player, setPlayer] = useState<ModulePlayer | null>(null);
  const [failed, setFailed] = useState(false);
  const [selection, setSelection] = useState<Selection>(INITIAL_SELECTION);
  const [playing, setPlaying] = useState(false);

  const stemsKey = (track.stems ?? [])
    .map((stem) => `${stem.id}:${stem.channel}`)
    .join(",");
  // Recomputed only when the stems or their channels change, not each time
  // the track is fetched again
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const stems = useMemo(() => moduleStems(track) ?? [], [stemsKey]);

  // Load the engine and the module
  useEffect(() => {
    if (!playable) return;
    let cancelled = false;
    let loaded: ModulePlayer | null = null;
    setFailed(false);
    setPlayer(null);
    setPlaying(false);
    setSelection(INITIAL_SELECTION);

    api.track
      .getModule(track.id, token)
      .then((bytes) =>
        ModulePlayer.create(bytes, usableCheckpoints(track), track.duration!)
      )
      .then((created) => {
        loaded = created;
        if (cancelled) {
          created.close();
          return;
        }
        setPlayer(created);
      })
      .catch((error) => {
        console.error("The module player couldn't load; using the MP3s:", error);
        if (!cancelled) setFailed(true);
      });

    return () => {
      cancelled = true;
      loaded?.close();
    };
    // Reload only when the track or how it was rendered changes, not each
    // time the track is fetched again or the token is refreshed
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [track.id, track.renderEngine, track.originalUrl, playable]);

  // Follow the player's state
  useEffect(() => {
    if (!player) return;
    return player.subscribe(() => setPlaying(player.playing));
  }, [player]);

  // Silence the channels that the mode and selection leave out
  useEffect(() => {
    player?.setMuted(mutedChannels(player.channels, stems, mode, selection));
  }, [player, stems, mode, selection]);

  // Changes the selection, silencing the channels it leaves out straight
  // away, so that playback never starts with the wrong channels
  const select = useCallback(
    (next: Selection) => {
      setSelection(next);
      player?.setMuted(mutedChannels(player.channels, stems, mode, next));
    },
    [player, stems, mode]
  );

  const togglePlay = useCallback(
    (source: Source) => {
      if (!player) return;
      if (mode === "preview") {
        if (player.playing && sameSource(source, selection.source)) {
          player.pause();
        } else {
          select({ ...selection, source });
          void player.play();
        }
      } else {
        const next = syncPlayButton(selection, source, player.playing);
        select(next.selection);
        if (next.action === "pause") player.pause();
        else if (next.action === "play") void player.play();
      }
    },
    [player, mode, selection, select]
  );

  const toggleSolo = useCallback(
    (stemId: string) => {
      if (!player) return;
      if (mode === "preview") {
        // Preview plays one source at a time already: solo previews the stem
        select({ ...selection, source: { stemId } });
      } else {
        select({
          ...selection,
          soloStemId: selection.soloStemId === stemId ? null : stemId,
        });
      }
      if (!player.playing) void player.play();
    },
    [player, mode, selection, select]
  );

  const value = useMemo<ModulePlaybackValue | null>(() => {
    if (!playable || failed) return null;
    const audible = (source: Source) => isAudible(source, stems, mode, selection);
    // In sync mode, whether a waveform is part of what plays: the full track
    // for the whole mix, or a layered or soloed stem
    const inSync = (source: Source) =>
      source === "full"
        ? selection.layer === null
        : !!selection.layer?.includes(source.stemId) ||
          selection.soloStemId === source.stemId;
    return {
      status: player ? "ready" : "loading",
      mode,
      playing,
      isPlaying: (source) =>
        playing && (mode === "sync" ? inSync(source) : audible(source)),
      // A layered stem, or the full track, silenced by a solo
      isMuted: (source) => mode === "sync" && inSync(source) && !audible(source),
      isSoloed: (stemId) => mode === "sync" && selection.soloStemId === stemId,
      isHeard: (source) => playing && !player?.seeking && audible(source),
      togglePlay,
      stop: () => {
        if (!player) return;
        if (player.playing) player.pause();
        else player.seek(0);
      },
      toggleSolo,
      seek: (seconds) => player?.seek(seconds),
      getSeconds: () => player?.seconds ?? 0,
      subscribe: (listener) => player?.subscribe(listener) ?? (() => {}),
    };
  }, [playable, failed, player, stems, mode, playing, selection, togglePlay, toggleSolo]);

  return (
    <ModulePlaybackContext.Provider value={value}>
      {children}
    </ModulePlaybackContext.Provider>
  );
}
