import { SyncedPlaybackProvider } from "@/contexts/SyncedPlaybackContext";
import { TrackListPlaybackProvider } from "@/contexts/TrackListPlaybackContext";
import { createContext, useState, ReactNode } from "react";
import { ModulePlaybackProvider } from "../module-player/ModulePlaybackContext";
import { useTrack } from "./TrackContext";

export type PlayMode = "preview" | "sync";

export interface PlaybackContextType {
  playMode: PlayMode;
  setPlayMode: (playMode: PlayMode) => void;
}

export const PlaybackContext = createContext<PlaybackContextType | null>(null);

export function TrackDetailsPlaybackProvider({
  children,
}: {
  children: ReactNode;
}) {
  const [playMode, setPlayMode] = useState<PlayMode>("preview");

  const PlaybackProvider =
    playMode === "preview" ? TrackListPlaybackProvider : SyncedPlaybackProvider;

  const { track } = useTrack();

  // The module player sits outside the MP3 players, which are swapped when
  // the mode changes, so that changing mode keeps it playing.
  return (
    <PlaybackContext.Provider value={{ playMode, setPlayMode }}>
      <ModulePlaybackProvider track={track} mode={playMode}>
        <PlaybackProvider>{children}</PlaybackProvider>
      </ModulePlaybackProvider>
    </PlaybackContext.Provider>
  );
}
