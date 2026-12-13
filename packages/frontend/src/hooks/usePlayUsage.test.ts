import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const recordUsage = vi.hoisted(() => vi.fn());
vi.mock("@/api/client", () => ({ api: { track: { recordUsage } } }));

import { usePlayUsage } from "./usePlayUsage";
import { auth } from "@/utils/auth";
import { storage } from "@/utils/storage";

function jwtFor(userId: string, nonce = "1") {
  const payload = btoa(JSON.stringify({ userId, nonce }));
  return `header.${payload}.sig`;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "log").mockImplementation(() => {});
  recordUsage.mockReset().mockResolvedValue({});
});

async function flush() {
  // Let the recordUsage promise chain settle
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

describe("usePlayUsage", () => {
  it("records a play after 5 seconds of playback", async () => {
    const { result } = renderHook(() => usePlayUsage({ trackId: "t1", isStreamable: true }));
    act(() => result.current.startMonitoring());
    await act(() => vi.advanceTimersByTimeAsync(4999));
    expect(recordUsage).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(recordUsage).toHaveBeenCalledWith(
      "t1",
      expect.objectContaining({ eventType: "PLAY", playbackSource: "STREAM" }),
      null,
      undefined
    );
  });

  it("counts play time across pauses", async () => {
    const { result } = renderHook(() => usePlayUsage({ trackId: "t1" }));
    act(() => result.current.startMonitoring());
    await act(() => vi.advanceTimersByTimeAsync(3000));
    act(() => result.current.stopMonitoring());
    await act(() => vi.advanceTimersByTimeAsync(60000));
    act(() => result.current.startMonitoring());
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(recordUsage).toHaveBeenCalledTimes(1);
    expect(recordUsage.mock.calls[0][1].duration).toBeCloseTo(5);
  });

  it("doesn't record a play shorter than 5 seconds", async () => {
    const { result } = renderHook(() => usePlayUsage({ trackId: "t1" }));
    act(() => result.current.startMonitoring());
    await act(() => vi.advanceTimersByTimeAsync(4000));
    act(() => result.current.cleanup());
    await flush();
    expect(recordUsage).not.toHaveBeenCalled();
  });

  it("counts a play in progress when cleanup is called (e.g. when the track finishes)", async () => {
    const { result } = renderHook(() => usePlayUsage({ trackId: "t1" }));
    act(() => result.current.startMonitoring());
    await act(() => vi.advanceTimersByTimeAsync(3000));
    // A pause and resume reschedules the timer for the remaining 2 seconds
    act(() => result.current.stopMonitoring());
    act(() => result.current.startMonitoring());
    // The clock moves on without the timer firing (e.g. a throttled tab)
    vi.setSystemTime(Date.now() + 2500);
    act(() => result.current.cleanup());
    await flush();
    expect(recordUsage).toHaveBeenCalledTimes(1);
    expect(recordUsage.mock.calls[0][1].duration).toBeCloseTo(5.5);
  });

  it("records a play at most once, even if cleanup is called repeatedly", async () => {
    const { result } = renderHook(() => usePlayUsage({ trackId: "t1" }));
    act(() => result.current.startMonitoring());
    await act(() => vi.advanceTimersByTimeAsync(5000));
    act(() => result.current.cleanup());
    act(() => result.current.cleanup());
    await flush();
    expect(recordUsage).toHaveBeenCalledTimes(1);
  });

  it("doesn't carry play time over to the next track", async () => {
    const { result, rerender } = renderHook(
      ({ trackId }) => usePlayUsage({ trackId }),
      { initialProps: { trackId: "t1" } }
    );
    act(() => result.current.startMonitoring());
    await act(() => vi.advanceTimersByTimeAsync(4000));
    rerender({ trackId: "t2" });
    act(() => result.current.cleanup());
    await flush();
    expect(recordUsage).not.toHaveBeenCalled();
  });

  it("applies a one hour cooldown per user, keyed by user ID rather than token", async () => {
    auth.setToken(jwtFor("user-1", "a"));
    const first = renderHook(() => usePlayUsage({ trackId: "t1" }));
    act(() => first.result.current.startMonitoring());
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(recordUsage).toHaveBeenCalledTimes(1);
    first.unmount();

    // Log in again (a new token for the same user)
    auth.setToken(jwtFor("user-1", "b"));
    const second = renderHook(() => usePlayUsage({ trackId: "t1" }));
    act(() => second.result.current.startMonitoring());
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(recordUsage).toHaveBeenCalledTimes(1);

    // The token itself is never stored
    for (const key of storage.keys()) {
      expect(key).not.toContain(jwtFor("user-1", "a"));
    }
  });

  it("records again after the cooldown", async () => {
    const first = renderHook(() => usePlayUsage({ trackId: "t1" }));
    act(() => first.result.current.startMonitoring());
    await act(() => vi.advanceTimersByTimeAsync(5000));
    first.unmount();

    vi.setSystemTime(Date.now() + 60 * 60 * 1000);
    const second = renderHook(() => usePlayUsage({ trackId: "t1" }));
    act(() => second.result.current.startMonitoring());
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(recordUsage).toHaveBeenCalledTimes(2);
  });

  it("treats a corrupt stored timestamp as no previous play", async () => {
    const first = renderHook(() => usePlayUsage({ trackId: "t1" }));
    act(() => first.result.current.startMonitoring());
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(recordUsage).toHaveBeenCalledTimes(1);

    // Corrupt the stored timestamp for this track
    const ns = storage.namespace("play-tracking");
    const [key] = ns.keys();
    ns.set(key, "not-a-number");

    const second = renderHook(() => usePlayUsage({ trackId: "t1" }));
    act(() => second.result.current.startMonitoring());
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(recordUsage).toHaveBeenCalledTimes(2);
  });

  it("tracks stems separately from the full track", async () => {
    const track = renderHook(() => usePlayUsage({ trackId: "t1" }));
    act(() => track.result.current.startMonitoring());
    await act(() => vi.advanceTimersByTimeAsync(5000));

    const stem = renderHook(() => usePlayUsage({ trackId: "t1", stemId: "s1" }));
    act(() => stem.result.current.startMonitoring());
    await act(() => vi.advanceTimersByTimeAsync(5000));

    expect(recordUsage).toHaveBeenCalledTimes(2);
    expect(recordUsage.mock.calls[1][3]).toBe("s1");
  });

  it("removes expired cooldown entries", async () => {
    const ns = storage.namespace("play-tracking");
    ns.set("old_anon_x", String(Date.now() - 2 * 60 * 60 * 1000));
    const { result } = renderHook(() => usePlayUsage({ trackId: "t1" }));
    act(() => result.current.startMonitoring());
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(ns.get("old_anon_x")).toBeNull();
  });
});
