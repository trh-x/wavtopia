import { Track } from "@/types";
import { useTrackPolling } from "./useTrackPolling";
import { hasNewTrackAudio } from "./useTrackAudioProcessingPolling";

interface UseTrackRegenerationPollingProps {
  trackId: string;
  isRegenerating: boolean;
  /**
   * The track before regeneration started. Regeneration is complete once the
   * track's audio differs from this.
   */
  track?: Pick<Track, "waveformData" | "fullTrackMp3Url"> | null;
  onRegenerationComplete?: () => void;
  onRegenerationTimeout?: () => void;
}

export function useTrackRegenerationPolling({
  trackId,
  isRegenerating,
  track,
  onRegenerationComplete,
  onRegenerationTimeout,
}: UseTrackRegenerationPollingProps) {
  return useTrackPolling({
    pollKey: `regeneration:${trackId}`,
    trackId,
    enabled: isRegenerating,
    baseline: track ?? null,
    isComplete: hasNewTrackAudio,
    intervalMs: 2000,
    onComplete: onRegenerationComplete,
    onGiveUp: onRegenerationTimeout,
  });
}
