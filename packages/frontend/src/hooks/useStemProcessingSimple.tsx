import { Track, Stem } from "@/types";
import { useStemProcessingById } from "./useStemProcessingById";

interface UseStemProcessingSimpleProps {
  track: Track;
  stem: Stem;
  isProcessing: boolean;
  onProcessingComplete?: () => void;
  onProcessingTimeout?: () => void;
}

export function useStemProcessingSimple({
  track,
  stem,
  isProcessing,
  onProcessingComplete,
  onProcessingTimeout,
}: UseStemProcessingSimpleProps) {
  return useStemProcessingById({
    trackId: track.id,
    stemId: stem.id,
    stem,
    isProcessing,
    onProcessingComplete,
    onProcessingTimeout,
  });
}
