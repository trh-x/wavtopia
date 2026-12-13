import { useEffect, useRef, useState } from "react";
import { Track } from "@/types";
import { auth } from "@/utils/auth";

export const DEFAULT_POLL_TIMEOUT_MS = 10 * 60 * 1000; // 10 minutes

export interface UseTrackPollingOptions<B> {
  /**
   * Identifies what is being polled for. Only one hook instance polls for a
   * key at a time; others with the same key wait for it.
   */
  pollKey: string;
  trackId: string;
  /** Whether to poll */
  enabled: boolean;
  /**
   * The state before processing started. It's captured when polling starts,
   * so changes to it while polling are ignored.
   */
  baseline: B;
  /** Returns true once the fetched track shows processing has finished */
  isComplete: (track: Track, baseline: B) => boolean;
  onComplete?: () => void;
  /** Called if polling stops without completing (timeout or request error) */
  onGiveUp?: (reason: "timeout" | "error") => void;
  intervalMs?: number;
  timeoutMs?: number;
}

// Which hook instance (if any) is polling for each key
const activePollers = new Map<string, symbol>();

/** For tests */
export function resetActivePollers() {
  activePollers.clear();
}

/**
 * Polls a track until `isComplete` returns true, then calls `onComplete`.
 *
 * - The latest callbacks are always used, so callers can pass inline
 *   functions without restarting polling.
 * - Polling stops on completion, after `timeoutMs`, or if the track can't be
 *   fetched due to a client error (e.g. it no longer exists or access was
 *   lost); transient errors are retried.
 * - If several instances poll for the same key, only one polls, and only that
 *   instance stopping releases the key.
 */
export function useTrackPolling<B>({
  pollKey,
  trackId,
  enabled,
  baseline,
  isComplete,
  onComplete,
  onGiveUp,
  intervalMs = 3000,
  timeoutMs = DEFAULT_POLL_TIMEOUT_MS,
}: UseTrackPollingOptions<B>) {
  const [isPolling, setIsPolling] = useState(false);

  // Keep the latest callbacks and baseline in refs, so they don't need to be
  // effect dependencies
  const isCompleteRef = useRef(isComplete);
  const onCompleteRef = useRef(onComplete);
  const onGiveUpRef = useRef(onGiveUp);
  const baselineRef = useRef(baseline);
  isCompleteRef.current = isComplete;
  onCompleteRef.current = onComplete;
  onGiveUpRef.current = onGiveUp;
  if (!enabled) {
    baselineRef.current = baseline;
  }

  useEffect(() => {
    if (!enabled || activePollers.has(pollKey)) {
      return;
    }

    const owner = Symbol(pollKey);
    activePollers.set(pollKey, owner);
    setIsPolling(true);

    // Capture the baseline when polling starts
    const startBaseline = baselineRef.current;
    const startedAt = Date.now();
    let stopped = false;
    let inFlight: AbortController | null = null;
    let intervalId: ReturnType<typeof setInterval> | undefined = undefined;

    const stop = () => {
      stopped = true;
      if (intervalId !== undefined) clearInterval(intervalId);
      inFlight?.abort();
      if (activePollers.get(pollKey) === owner) {
        activePollers.delete(pollKey);
      }
      setIsPolling(false);
    };

    const check = async () => {
      if (stopped || inFlight) return;

      if (Date.now() - startedAt >= timeoutMs) {
        stop();
        onGiveUpRef.current?.("timeout");
        return;
      }

      inFlight = new AbortController();
      try {
        const token = auth.getToken();
        const response = await fetch(
          `/api/track/${encodeURIComponent(trackId)}?_t=${Date.now()}`,
          {
            headers: {
              ...(token && { Authorization: `Bearer ${token}` }),
              "Cache-Control": "no-cache",
            },
            signal: inFlight.signal,
          }
        );
        if (stopped) return;

        if (!response.ok) {
          // A client error won't fix itself, so stop. Other errors may be
          // transient, so keep polling.
          if (response.status >= 400 && response.status < 500) {
            stop();
            onGiveUpRef.current?.("error");
          } else {
            console.error(`Failed to fetch track data: ${response.status}`);
          }
          return;
        }

        const track: Track = await response.json();
        if (stopped) return;

        if (isCompleteRef.current(track, startBaseline)) {
          stop();
          onCompleteRef.current?.();
        }
      } catch (error) {
        if ((error as Error)?.name !== "AbortError") {
          console.error("Track polling error:", error);
        }
      } finally {
        inFlight = null;
      }
    };

    intervalId = setInterval(check, intervalMs);
    // Check immediately
    check();

    return stop;
  }, [enabled, pollKey, trackId, intervalMs, timeoutMs]);

  return { isPolling };
}
