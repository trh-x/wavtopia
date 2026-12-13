import { Stem } from "@/types";
import { useTrackPolling } from "./useTrackPolling";

interface UseStemProcessingByIdProps {
  trackId: string;
  stemId: string;
  isProcessing: boolean;
  /** The stem before processing started, if it already existed */
  stem?: Pick<Stem, "waveformData"> | null;
  onProcessingComplete?: () => void;
  /** Called if processing doesn't complete in time */
  onProcessingTimeout?: () => void;
}

/**
 * Returns true if the stem has been processed: it has a waveform (different
 * from the baseline's, if there was one) and a duration.
 */
export function hasProcessedStem(
  stem: Pick<Stem, "waveformData" | "duration"> | undefined,
  baseline: Pick<Stem, "waveformData"> | null | undefined
): boolean {
  if (!stem) return false;
  const hasWaveformData = !!stem.waveformData?.length;
  const hasDuration = !!stem.duration && stem.duration > 0;
  const initialWaveformData = baseline?.waveformData;
  const hasNewWaveformData = !initialWaveformData?.length
    ? hasWaveformData
    : JSON.stringify(stem.waveformData) !== JSON.stringify(initialWaveformData);

  return hasWaveformData && hasDuration && hasNewWaveformData;
}

export function useStemProcessingById({
  trackId,
  stemId,
  isProcessing,
  stem,
  onProcessingComplete,
  onProcessingTimeout,
}: UseStemProcessingByIdProps) {
  return useTrackPolling({
    pollKey: `stem:${stemId}`,
    trackId,
    enabled: isProcessing,
    baseline: stem ?? null,
    isComplete: (track, baseline) =>
      hasProcessedStem(
        track.stems?.find((s) => s.id === stemId),
        baseline
      ),
    intervalMs: 3000,
    onComplete: onProcessingComplete,
    onGiveUp: onProcessingTimeout,
  });
}
