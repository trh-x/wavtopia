import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const upload = vi.hoisted(() => vi.fn());
vi.mock("@/api/client", () => ({
  api: { track: { upload } },
  NotificationType: { STORAGE_QUOTA_WARNING: "STORAGE_QUOTA_WARNING" },
}));

import { useFileProcessing } from "./useFileProcessing";

const file = (name: string, type = "") => new File(["x"], name, { type });

beforeEach(() => {
  upload.mockReset();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

function setup() {
  return renderHook(() => useFileProcessing(() => "token"));
}

describe("useFileProcessing", () => {
  it("de-duplicates files dropped in quick succession", () => {
    const { result } = setup();
    act(() => {
      result.current.handlers.handleFileSelect([file("a.xm")]);
      result.current.handlers.handleFileSelect([file("a.xm")]);
    });
    expect(result.current.state.matches).toHaveLength(1);
  });

  it("returns displaced art to the unmatched pool when dropping art on a track", () => {
    const { result } = setup();
    act(() =>
      result.current.handlers.handleFileSelect([
        file("a.xm"),
        file("a.png", "image/png"),
        file("other.png", "image/png"),
      ])
    );
    expect(result.current.state.matches[0].coverArt?.name).toBe("a.png");
    const other = result.current.state.unmatchedCoverArt[0];

    act(() =>
      result.current.setDraggedCoverArt({ sourceId: "unmatched-0", file: other })
    );
    act(() => result.current.handlers.handleCoverArtDrop("a.xm"));

    expect(result.current.state.matches[0].coverArt).toBe(other);
    expect(result.current.state.unmatchedCoverArt.map((f) => f.name)).toEqual([
      "a.png",
    ]);
  });

  it("ignores dropping a track's art onto itself", () => {
    const { result } = setup();
    act(() =>
      result.current.handlers.handleFileSelect([file("a.xm"), file("a.png", "image/png")])
    );
    const art = result.current.state.matches[0].coverArt!;
    act(() => result.current.setDraggedCoverArt({ sourceId: "a.xm", file: art }));
    act(() => result.current.handlers.handleCoverArtDrop("a.xm"));
    expect(result.current.state.matches[0].coverArt).toBe(art);
    expect(result.current.state.unmatchedCoverArt).toEqual([]);
  });

  it("tracks upload progress through the batch", async () => {
    const { result } = setup();
    act(() => result.current.handlers.handleFileSelect([file("a.xm"), file("b.xm")]));

    const progress: [boolean, number, number][] = [];
    let resolveUpload: (value: unknown) => void = () => {};
    upload.mockImplementation(
      () =>
        new Promise((resolve) => {
          progress.push([
            result.current.state.isUploading,
            result.current.state.currentUploadIndex,
            result.current.state.uploadTotal,
          ]);
          resolveUpload = resolve;
        })
    );

    let done: Promise<void> = Promise.resolve();
    act(() => {
      done = result.current.handlers.uploadTracks();
    });
    await vi.waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    expect(result.current.state).toMatchObject({
      isUploading: true,
      currentUploadIndex: 0,
      uploadTotal: 2,
      currentUploadPath: "a.xm",
    });

    await act(async () => resolveUpload({ track: { id: "1" } }));
    await vi.waitFor(() => expect(upload).toHaveBeenCalledTimes(2));
    expect(result.current.state).toMatchObject({
      currentUploadIndex: 1,
      uploadTotal: 2,
      currentUploadPath: "b.xm",
    });

    await act(async () => {
      resolveUpload({ track: { id: "2" } });
      await done;
    });
    expect(result.current.state).toMatchObject({
      isUploading: false,
      uploadedTracks: ["1", "2"],
    });
    expect(result.current.state.matches.every((m) => m.uploaded)).toBe(true);
  });

  it("stops and explains when the user goes over quota", async () => {
    const { result } = setup();
    act(() => result.current.handlers.handleFileSelect([file("a.xm"), file("b.xm")]));
    upload.mockResolvedValue({
      track: { id: "1" },
      notification: { type: "STORAGE_QUOTA_WARNING", userId: "u", message: "m" },
    });

    await act(() => result.current.handlers.uploadTracks());

    expect(upload).toHaveBeenCalledTimes(1);
    expect(result.current.state.isUploading).toBe(false);
    expect(result.current.state.error).toMatch(/storage quota/);
  });

  it("reports a failed upload with the error message", async () => {
    const { result } = setup();
    act(() => result.current.handlers.handleFileSelect([file("a.xm")]));
    upload.mockRejectedValue(new Error("API request failed: Invalid license"));

    await act(() => result.current.handlers.uploadTracks().catch(() => {}));

    expect(result.current.state.error).toBe(
      "Failed to upload a: API request failed: Invalid license"
    );
    expect(result.current.state.isUploading).toBe(false);
  });
});
