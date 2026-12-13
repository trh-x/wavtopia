import { useRef, useEffect } from "react";
import { api } from "@/api/client";
import { useAuthToken } from "@/hooks/useAuthToken";
import { storage } from "@/utils/storage";
import { getTokenUserId } from "@/utils/auth";
import { session } from "@/utils/session";

// FIXME: Increase this to a longer duration e.g. 30 seconds.
// Minimum duration in seconds before we record a play event.
const MIN_PLAY_DURATION = 5;

// One hour cooldown between plays
const PLAY_COOLDOWN_MS = 60 * 60 * 1000;

interface PlayUsageOptions {
  trackId: string;
  stemId?: string;
  isStreamable?: boolean;
}

// Create a namespaced storage for play tracking
const playStorage = storage.namespace("play-tracking");

// The cooldown is per track (or stem) and per user (or anonymous session).
// Note: the user ID is used rather than the token, so that the cooldown
// survives logging in again, and tokens aren't written to storage.
function getPlayKey(trackId: string, stemId: string | undefined, token: string | null) {
  const resource = stemId ? `${trackId}_stem_${stemId}` : trackId;
  const userId = getTokenUserId(token);
  return userId
    ? `${resource}_user_${userId}`
    : `${resource}_anon_${session.getAnonId()}`;
}

function isWithinCooldown(value: string | null, now = Date.now()): boolean {
  if (!value) return false;
  const lastPlayTime = Number(value);
  // A missing or corrupt timestamp doesn't block recording
  if (!Number.isFinite(lastPlayTime)) return false;
  return now - lastPlayTime < PLAY_COOLDOWN_MS;
}

// Helper function to check if we can record a play event
export const canRecordPlay = (
  trackId: string,
  stemId: string | undefined,
  token: string | null
) => !isWithinCooldown(playStorage.get(getPlayKey(trackId, stemId, token)));

// Helper function to record last play time
export const recordLastPlayTime = (
  trackId: string,
  stemId: string | undefined,
  token: string | null
) => {
  const now = Date.now();

  // Remove expired entries, so that storage doesn't grow forever
  for (const key of playStorage.keys()) {
    if (!isWithinCooldown(playStorage.get(key), now)) {
      playStorage.remove(key);
    }
  }

  playStorage.set(getPlayKey(trackId, stemId, token), now.toString());
};

export function usePlayUsage({
  trackId,
  stemId,
  isStreamable,
}: PlayUsageOptions) {
  const playStartTimeRef = useRef<number | null>(null);
  // Total time played, across pauses, for the current track/stem
  const playDurationRef = useRef<number>(0);
  const playTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasRecordedRef = useRef(false);
  const { token } = useAuthToken();

  // Record play event
  const recordPlayUsage = async (duration: number) => {
    if (hasRecordedRef.current) return;
    // Mark as recorded straight away, so that it can't be recorded twice
    hasRecordedRef.current = true;

    // Check if we can record a play event
    if (!canRecordPlay(trackId, stemId, token)) {
      console.log("Play event already recorded within the last hour");
      return;
    }

    try {
      await api.track.recordUsage(
        trackId,
        {
          eventType: "PLAY",
          playbackSource: isStreamable ? "STREAM" : "SYNCED",
          duration,
        },
        token,
        stemId
      );

      // Record the play time after successful tracking
      recordLastPlayTime(trackId, stemId, token);
    } catch (error) {
      console.error("Failed to record play usage:", error);
    }
  };

  const clearTimer = () => {
    if (playTimerRef.current) {
      clearTimeout(playTimerRef.current);
      playTimerRef.current = null;
    }
  };

  // Adds the time since playback (re)started to the total
  const accumulatePlayTime = () => {
    if (playStartTimeRef.current !== null) {
      playDurationRef.current += (Date.now() - playStartTimeRef.current) / 1000;
      playStartTimeRef.current = null;
    }
  };

  // Start monitoring play duration
  const startMonitoring = () => {
    if (hasRecordedRef.current) return;

    // Account for any time already played (e.g. resuming after a pause)
    accumulatePlayTime();
    clearTimer();
    playStartTimeRef.current = Date.now();

    // Set timer to check once the total play time reaches MIN_PLAY_DURATION
    const remainingMs = Math.max(
      0,
      (MIN_PLAY_DURATION - playDurationRef.current) * 1000
    );
    playTimerRef.current = setTimeout(() => {
      accumulatePlayTime();
      playStartTimeRef.current = Date.now();
      if (playDurationRef.current >= MIN_PLAY_DURATION) {
        recordPlayUsage(playDurationRef.current);
      }
    }, remainingMs);
  };

  // Stop monitoring play duration (e.g. on pause)
  const stopMonitoring = () => {
    clearTimer();
    accumulatePlayTime();
  };

  // Clean up function to handle final recording and timer cleanup
  const cleanup = () => {
    // Update the total first, so that a play in progress is counted
    stopMonitoring();

    // If we haven't recorded yet but have played more than minimum duration, record it
    if (playDurationRef.current >= MIN_PLAY_DURATION) {
      recordPlayUsage(playDurationRef.current);
    }
  };

  // Reset monitoring when trackId or stemId changes
  useEffect(() => {
    // Stop monitoring first, then reset, so that play time from the previous
    // track isn't carried over to the new one
    clearTimer();
    playStartTimeRef.current = null;
    hasRecordedRef.current = false;
    playDurationRef.current = 0;
  }, [trackId, stemId]);

  // Cleanup on unmount
  useEffect(() => {
    return clearTimer;
  }, []);

  return {
    startMonitoring,
    stopMonitoring,
    cleanup,
  };
}
