import {
  StreamableWaveform,
  StreamableWaveformProps,
} from "@/components/waveform/StreamableWaveform";
import {
  SyncedWaveform,
  SyncedWaveformProps,
} from "@/components/waveform/SyncedWaveform";
import { PlaybackContext } from "../contexts/PlaybackContext";
import { useModulePlayback } from "../module-player/context";
import { ModuleWaveform } from "../module-player/ModuleWaveform";
import { useContext } from "react";

export type TrackDetailsWaveformProps = StreamableWaveformProps &
  SyncedWaveformProps;

export function TrackDetailsWaveform({
  trackId,
  stemId,
  waveformData,
  audioUrl,
  duration,
  height,
  color,
  progressColor,
  isFullTrack,
}: TrackDetailsWaveformProps) {
  const playbackContext = useContext(PlaybackContext);
  const modulePlayback = useModulePlayback();

  if (!playbackContext) {
    return null;
  }

  // Module tracks rendered with libopenmpt play in the browser's engine
  if (modulePlayback) {
    return (
      <ModuleWaveform
        trackId={trackId}
        stemId={stemId}
        waveformData={waveformData}
        duration={duration}
        height={height}
        color={color}
        progressColor={progressColor}
      />
    );
  }

  return playbackContext.playMode === "preview" ? (
    <StreamableWaveform
      trackId={trackId}
      stemId={stemId}
      waveformData={waveformData}
      audioUrl={audioUrl}
      duration={duration}
      height={height}
      color={color}
      progressColor={progressColor}
    />
  ) : (
    <SyncedWaveform
      trackId={trackId}
      stemId={stemId}
      waveformData={waveformData}
      audioUrl={audioUrl}
      duration={duration}
      height={height}
      color={color}
      progressColor={progressColor}
      isFullTrack={isFullTrack}
    />
  );
}
