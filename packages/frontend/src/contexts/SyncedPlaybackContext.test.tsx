import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type WaveSurfer from "wavesurfer.js";
import {
  seekToTime,
  SyncedPlaybackProvider,
  useSyncedPlayback,
} from "./SyncedPlaybackContext";

/** A minimal fake WaveSurfer that records listeners and playback state */
function createFakeWaveSurfer(duration = 100) {
  const listeners = new Map<string, Set<(...args: any[]) => void>>();
  let currentTime = 0;
  let playing = false;
  const ws = {
    volume: 1,
    on: vi.fn((event: string, cb: (...args: any[]) => void) => {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(cb);
      return () => listeners.get(event)!.delete(cb);
    }),
    emit(event: string, ...args: any[]) {
      listeners.get(event)?.forEach((cb) => cb(...args));
    },
    listenerCount: (event: string) => listeners.get(event)?.size ?? 0,
    getDuration: vi.fn(() => duration),
    getCurrentTime: vi.fn(() => currentTime),
    setCurrentTime: (t: number) => {
      currentTime = t;
    },
    seekTo: vi.fn((progress: number) => {
      currentTime = progress * duration;
    }),
    play: vi.fn(() => {
      playing = true;
    }),
    pause: vi.fn(() => {
      playing = false;
    }),
    isPlaying: vi.fn(() => playing),
    setVolume: vi.fn(function (this: { volume: number }, v: number) {
      ws.volume = v;
    }),
  };
  return ws;
}

type FakeWaveSurfer = ReturnType<typeof createFakeWaveSurfer>;
const asWs = (fake: FakeWaveSurfer) => fake as unknown as WaveSurfer;

function renderPlayback() {
  return renderHook(() => useSyncedPlayback(), {
    wrapper: SyncedPlaybackProvider,
  });
}

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("SyncedPlaybackProvider", () => {
  it("mutes stems when the full track plays, and vice versa", () => {
    const { result } = renderPlayback();
    const full = createFakeWaveSurfer();
    const stem = createFakeWaveSurfer();
    act(() => {
      result.current.registerWaveform(asWs(full), { isFullTrack: true });
      result.current.registerWaveform(asWs(stem), { isFullTrack: false });
    });

    act(() => result.current.startPlayback(asWs(full)));
    expect(full.play).toHaveBeenCalled();
    expect(result.current.isMuted(asWs(stem))).toBe(true);
    expect(result.current.isMuted(asWs(full))).toBe(false);

    act(() => result.current.startPlayback(asWs(stem)));
    expect(result.current.isMuted(asWs(full))).toBe(true);
    expect(result.current.isMuted(asWs(stem))).toBe(false);
    expect(result.current.isAnyPlaying).toBe(true);
  });

  it("solos a stem by muting everything else, and unsolos it", () => {
    const { result } = renderPlayback();
    const full = createFakeWaveSurfer();
    const a = createFakeWaveSurfer();
    const b = createFakeWaveSurfer();
    act(() => {
      result.current.registerWaveform(asWs(full), { isFullTrack: true });
      result.current.registerWaveform(asWs(a), { isFullTrack: false });
      result.current.registerWaveform(asWs(b), { isFullTrack: false });
    });

    act(() => result.current.soloStem(asWs(a)));
    expect(result.current.isSoloed(asWs(a))).toBe(true);
    expect(result.current.isMuted(asWs(b))).toBe(true);
    expect(result.current.isMuted(asWs(full))).toBe(true);

    act(() => result.current.soloStem(asWs(a)));
    expect(result.current.isSoloed(asWs(a))).toBe(false);
    expect(result.current.isMuted(asWs(b))).toBe(false);
    expect(result.current.isMuted(asWs(full))).toBe(true);
  });

  it("syncs other waveforms when the user seeks", () => {
    const { result } = renderPlayback();
    const a = createFakeWaveSurfer(100);
    const b = createFakeWaveSurfer(50);
    act(() => {
      result.current.registerWaveform(asWs(a), { isFullTrack: true });
      result.current.registerWaveform(asWs(b), { isFullTrack: false });
    });

    act(() => a.emit("interaction", 25));
    expect(b.seekTo).toHaveBeenCalledWith(0.5);
    expect(result.current.globalPlaybackTime).toBe(25);
  });

  it("doesn't seek waveforms that haven't loaded (zero duration)", () => {
    const { result } = renderPlayback();
    const a = createFakeWaveSurfer(100);
    const loading = createFakeWaveSurfer(0);
    act(() => {
      result.current.registerWaveform(asWs(a), { isFullTrack: true });
      result.current.registerWaveform(asWs(loading), { isFullTrack: false });
    });
    act(() => a.emit("interaction", 25));
    expect(loading.seekTo).not.toHaveBeenCalled();
  });

  it("removes its listeners when a waveform is unregistered", () => {
    const { result } = renderPlayback();
    const a = createFakeWaveSurfer();
    act(() => result.current.registerWaveform(asWs(a), { isFullTrack: true }));
    expect(a.listenerCount("interaction")).toBe(1);
    expect(a.listenerCount("audioprocess")).toBe(1);

    act(() => result.current.unregisterWaveform(asWs(a)));
    expect(a.listenerCount("interaction")).toBe(0);
    expect(a.listenerCount("audioprocess")).toBe(0);
  });

  it("doesn't add duplicate listeners when a waveform is re-registered", () => {
    const { result } = renderPlayback();
    const a = createFakeWaveSurfer();
    act(() => {
      result.current.registerWaveform(asWs(a), { isFullTrack: true });
      result.current.registerWaveform(asWs(a), { isFullTrack: true });
    });
    expect(a.listenerCount("interaction")).toBe(1);
  });

  it("keeps playing waveforms in sync using the latest playback time", async () => {
    vi.useFakeTimers();
    const { result } = renderPlayback();
    const a = createFakeWaveSurfer();
    const b = createFakeWaveSurfer();
    act(() => {
      result.current.registerWaveform(asWs(a), { isFullTrack: false });
      result.current.registerWaveform(asWs(b), { isFullTrack: false });
    });
    act(() => {
      result.current.startPlayback(asWs(a));
      result.current.startPlayback(asWs(b));
    });

    a.setCurrentTime(10);
    b.setCurrentTime(10);
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(result.current.globalPlaybackTime).toBe(10);

    // Once in sync, no further updates are needed
    b.seekTo.mockClear();
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(b.seekTo).not.toHaveBeenCalled();

    // When one drifts, it's brought back in sync
    a.setCurrentTime(12);
    b.setCurrentTime(11);
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(result.current.globalPlaybackTime).toBe(12);
    expect(b.seekTo).toHaveBeenCalledWith(0.12);
  });

  it("stopAll pauses everything, and a second stop rewinds", () => {
    const { result } = renderPlayback();
    const a = createFakeWaveSurfer();
    act(() => result.current.registerWaveform(asWs(a), { isFullTrack: true }));
    act(() => result.current.startPlayback(asWs(a)));

    act(() => result.current.stopAll());
    expect(a.pause).toHaveBeenCalled();
    expect(result.current.isAnyPlaying).toBe(false);
    expect(a.seekTo).not.toHaveBeenCalled();

    act(() => result.current.stopAll());
    expect(a.seekTo).toHaveBeenCalledWith(0);
  });
});

describe("seekToTime", () => {
  it("clamps the progress between 0 and 1", () => {
    const ws = createFakeWaveSurfer(10);
    seekToTime(asWs(ws), 20);
    expect(ws.seekTo).toHaveBeenLastCalledWith(1);
    seekToTime(asWs(ws), -1);
    expect(ws.seekTo).toHaveBeenLastCalledWith(0);
  });
});
