import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetActivePollers, useTrackPolling } from "./useTrackPolling";
import { hasNewTrackAudio } from "./useTrackAudioProcessingPolling";
import { hasProcessedStem } from "./useStemProcessingById";

type Baseline = { fullTrackMp3Url: string | null; waveformData: number[] | null };

let serverTrack: Record<string, unknown>;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  resetActivePollers();
  serverTrack = { id: "t1", fullTrackMp3Url: "old.mp3", waveformData: [1], duration: 10 };
  fetchMock = vi.fn(async () => Response.json(serverTrack));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function renderPolling(
  overrides: Partial<Parameters<typeof useTrackPolling<Baseline>>[0]> = {}
) {
  const onComplete = vi.fn();
  const onGiveUp = vi.fn();
  const hook = renderHook(
    (props: Partial<Parameters<typeof useTrackPolling<Baseline>>[0]>) =>
      useTrackPolling<Baseline>({
        pollKey: "audio:t1",
        trackId: "t1",
        enabled: true,
        baseline: { fullTrackMp3Url: "old.mp3", waveformData: [1] },
        isComplete: hasNewTrackAudio,
        onComplete,
        onGiveUp,
        intervalMs: 1000,
        timeoutMs: 10000,
        ...overrides,
        ...props,
      }),
    { initialProps: {} }
  );
  return { ...hook, onComplete, onGiveUp };
}

describe("useTrackPolling", () => {
  it("polls until the track changes from the baseline, then stops", async () => {
    const { result, onComplete } = renderPolling();
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(result.current.isPolling).toBe(true);
    expect(onComplete).not.toHaveBeenCalled();

    serverTrack = { ...serverTrack, fullTrackMp3Url: "new.mp3" };
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(result.current.isPolling).toBe(false);

    const calls = fetchMock.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(fetchMock.mock.calls.length).toBe(calls);
  });

  it("completes if processing finished before the first poll", async () => {
    // The track has already changed by the time polling starts
    serverTrack = { ...serverTrack, fullTrackMp3Url: "new.mp3" };
    const { onComplete } = renderPolling();
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("doesn't restart polling when given new callbacks", async () => {
    const { rerender } = renderPolling();
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    rerender({ onComplete: vi.fn() });
    rerender({ onComplete: vi.fn() });
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("uses the latest callback", async () => {
    const { rerender, onComplete } = renderPolling();
    await act(() => vi.advanceTimersByTimeAsync(0));
    const latest = vi.fn();
    rerender({ onComplete: latest });
    serverTrack = { ...serverTrack, fullTrackMp3Url: "new.mp3" };
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(onComplete).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledTimes(1);
  });

  it("gives up after the timeout", async () => {
    const { result, onGiveUp, onComplete } = renderPolling();
    await act(() => vi.advanceTimersByTimeAsync(10000));
    expect(onGiveUp).toHaveBeenCalledWith("timeout");
    expect(onComplete).not.toHaveBeenCalled();
    expect(result.current.isPolling).toBe(false);
  });

  it("stops on client errors but retries server errors", async () => {
    fetchMock.mockImplementationOnce(async () => new Response("", { status: 503 }));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { onGiveUp, result } = renderPolling();
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(result.current.isPolling).toBe(true);

    fetchMock.mockImplementation(async () => new Response("", { status: 404 }));
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(onGiveUp).toHaveBeenCalledWith("error");
    expect(result.current.isPolling).toBe(false);
  });

  it("polls a new track when the track ID changes", async () => {
    const { rerender } = renderPolling();
    await act(() => vi.advanceTimersByTimeAsync(0));
    rerender({ trackId: "t2", pollKey: "audio:t2" });
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(fetchMock.mock.calls.at(-1)![0]).toMatch(/^\/api\/track\/t2\?/);
  });

  it("only polls once per key, and another instance unmounting doesn't stop it", async () => {
    const first = renderPolling();
    const second = renderPolling();
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    second.unmount();
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(first.result.current.isPolling).toBe(true);
  });

  it("stops polling when disabled", async () => {
    const { rerender, result } = renderPolling();
    await act(() => vi.advanceTimersByTimeAsync(0));
    rerender({ enabled: false });
    expect(result.current.isPolling).toBe(false);
    const calls = fetchMock.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(fetchMock.mock.calls.length).toBe(calls);
  });
});

describe("completion checks", () => {
  it("hasNewTrackAudio requires new audio and a duration", () => {
    const baseline = { fullTrackMp3Url: "a.mp3", waveformData: [1, 2] };
    expect(
      hasNewTrackAudio({ fullTrackMp3Url: "a.mp3", waveformData: [1, 2], duration: 5 }, baseline)
    ).toBe(false);
    expect(
      hasNewTrackAudio({ fullTrackMp3Url: "b.mp3", waveformData: [1, 2], duration: 5 }, baseline)
    ).toBe(true);
    expect(
      hasNewTrackAudio({ fullTrackMp3Url: "a.mp3", waveformData: [3], duration: 5 }, baseline)
    ).toBe(true);
    expect(
      hasNewTrackAudio({ fullTrackMp3Url: "b.mp3", waveformData: [3], duration: 0 }, baseline)
    ).toBe(false);
  });

  it("hasProcessedStem handles new and replaced stems", () => {
    expect(hasProcessedStem(undefined, null)).toBe(false);
    expect(hasProcessedStem({ waveformData: [], duration: null }, null)).toBe(false);
    expect(hasProcessedStem({ waveformData: [1], duration: 3 }, null)).toBe(true);
    expect(
      hasProcessedStem({ waveformData: [1], duration: 3 }, { waveformData: [1] })
    ).toBe(false);
    expect(
      hasProcessedStem({ waveformData: [2], duration: 3 }, { waveformData: [1] })
    ).toBe(true);
  });
});
