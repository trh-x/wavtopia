import { useQueryClient } from "@tanstack/react-query";
import { Track } from "@/types";
import { useToasts } from "./useToasts";
import { useTrackPolling } from "./useTrackPolling";

interface UseTrackAudioProcessingPollingProps {
  trackId: string;
  isProcessing: boolean;
  /**
   * The track before its audio was replaced. Processing is complete once the
   * track's audio differs from this.
   */
  track?: Pick<Track, "waveformData" | "fullTrackMp3Url"> | null;
  onProcessingComplete?: () => void;
}

/**
 * Returns true if the track has new audio (a new waveform or MP3) compared
 * with the baseline, and a duration.
 */
export function hasNewTrackAudio(
  track: Pick<Track, "waveformData" | "fullTrackMp3Url" | "duration">,
  baseline: Pick<Track, "waveformData" | "fullTrackMp3Url"> | null | undefined
): boolean {
  const hasNewWaveformData =
    !!track.waveformData?.length &&
    JSON.stringify(track.waveformData) !==
      JSON.stringify(baseline?.waveformData ?? null);
  const hasNewMp3Url =
    !!track.fullTrackMp3Url &&
    track.fullTrackMp3Url !== baseline?.fullTrackMp3Url;
  const hasDuration = !!track.duration && track.duration > 0;

  return (hasNewWaveformData || hasNewMp3Url) && hasDuration;
}

export function useTrackAudioProcessingPolling({
  trackId,
  isProcessing,
  track,
  onProcessingComplete,
}: UseTrackAudioProcessingPollingProps) {
  const queryClient = useQueryClient();
  const { addToast } = useToasts();

  return useTrackPolling({
    pollKey: `audio:${trackId}`,
    trackId,
    enabled: isProcessing,
    baseline: track ?? null,
    isComplete: hasNewTrackAudio,
    intervalMs: 3000,
    onComplete: () => {
      // Show success toast
      addToast({
        type: "success",
        title: "Audio Processing Complete",
        message:
          "The track audio has been successfully processed and the waveform has been updated.",
      });

      // Invalidate and refetch track data to get the new waveform
      queryClient.invalidateQueries({
        queryKey: ["track", trackId],
        refetchType: "active",
      });

      // Trigger completion callback
      onProcessingComplete?.();
    },
    onGiveUp: () => {
      addToast({
        type: "error",
        title: "Audio Processing",
        message:
          "We couldn't confirm that the track audio has been processed. Please refresh the page to check.",
      });
      onProcessingComplete?.();
    },
  });
}
