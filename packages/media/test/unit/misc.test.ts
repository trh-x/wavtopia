import { afterEach, describe, expect, it, vi } from "vitest";

const { deleteFile, deleteLocalFile } = vi.hoisted(() => ({
  deleteFile: vi.fn(),
  deleteLocalFile: vi.fn(),
}));

vi.mock("../../src/services/storage", () => ({ deleteFile }));
vi.mock("@wavtopia/core-storage", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  deleteLocalFile,
}));

import {
  FileCleanupError,
  processBatchedDeletions,
  retryableDeleteFile,
} from "../../src/services/storage/deletion";
import { getThresholdDate } from "../../src/services/queue/file-cleanup-queue";
import {
  COMPLETED_JOB_RETENTION_SECONDS,
  FAILED_JOB_RETENTION_SECONDS,
  calculateTotalQuotaSeconds,
  createQueue,
  quotaSecondsFor,
} from "../../src/services/queue/common";
import type { FakeQueue } from "../support/bullmq";
import { isUploadFileUrl } from "../../src/routes/media";
import { getAudioFileConversionJobId } from "../../src/services/queue/audio-file-conversion-queue";
import { isModuleFormat } from "../../src/services/module-converter";
import { loadConfig } from "../../src/config";

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("retryableDeleteFile", () => {
  it("deletes storage objects and local files with the right function", async () => {
    await retryableDeleteFile("tracks/a.mp3");
    await retryableDeleteFile("file:///tmp/uploads/a.wav");
    expect(deleteFile).toHaveBeenCalledWith("tracks/a.mp3");
    expect(deleteLocalFile).toHaveBeenCalledWith("file:///tmp/uploads/a.wav");
  });

  it("retries with exponential backoff before giving up", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "log").mockImplementation(() => {});
    deleteFile.mockRejectedValue(new Error("unavailable"));

    const result = retryableDeleteFile("tracks/a.mp3", 3);
    const assertion = expect(result).rejects.toThrow(FileCleanupError);
    await vi.advanceTimersByTimeAsync(999);
    expect(deleteFile).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(deleteFile).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(2000);
    expect(deleteFile).toHaveBeenCalledTimes(3);
    await assertion;
  });

  it("succeeds if a retry succeeds", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "log").mockImplementation(() => {});
    deleteFile.mockRejectedValueOnce(new Error("blip")).mockResolvedValue(undefined);
    const result = retryableDeleteFile("tracks/a.mp3");
    await vi.advanceTimersByTimeAsync(1000);
    await expect(result).resolves.toBeUndefined();
  });
});

describe("processBatchedDeletions", () => {
  it("skips empty URLs and reports failures", async () => {
    deleteFile.mockImplementation(async (url: string) => {
      if (url === "bad") throw new Error("nope");
    });
    const failures = await processBatchedDeletions(
      ["a", null, "bad", undefined, "b"],
      2,
      1
    );
    expect(deleteFile).toHaveBeenCalledTimes(3);
    expect(failures).toEqual([
      expect.objectContaining({ fileUrl: "bad" }),
    ]);
  });
});

describe("getThresholdDate", () => {
  const now = Date.UTC(2025, 2, 30, 12); // Just after a DST change in Europe

  it("defaults to 7 days of elapsed time", () => {
    expect(getThresholdDate(undefined, now).getTime()).toBe(
      now - 7 * 24 * 3600 * 1000
    );
  });

  it.each([
    [{ value: 2, unit: "days" as const }, 2 * 24 * 3600 * 1000],
    [{ value: 3, unit: "hours" as const }, 3 * 3600 * 1000],
    [{ value: 5, unit: "minutes" as const }, 5 * 60 * 1000],
    [{ value: 30, unit: "seconds" as const }, 30 * 1000],
  ])("subtracts %j", (timeframe, ms) => {
    expect(getThresholdDate(timeframe, now).getTime()).toBe(now - ms);
  });
});

describe("createQueue", () => {
  it("removes finished jobs after a while, rather than keeping them forever", () => {
    const queue = createQueue("test") as unknown as FakeQueue;
    expect(queue.queueOptions.defaultJobOptions).toEqual({
      removeOnComplete: { age: COMPLETED_JOB_RETENTION_SECONDS },
      removeOnFail: { age: FAILED_JOB_RETENTION_SECONDS },
    });
    // Long enough to look up a recent job's status
    expect(COMPLETED_JOB_RETENTION_SECONDS).toBeGreaterThanOrEqual(24 * 60 * 60);
  });
});

describe("quotaSecondsFor", () => {
  it("rounds a duration up to whole seconds", () => {
    expect(quotaSecondsFor(59.1)).toBe(60);
    expect(quotaSecondsFor(60)).toBe(60);
    expect(quotaSecondsFor(0)).toBe(0);
    expect(quotaSecondsFor(null)).toBe(0);
    expect(quotaSecondsFor(undefined)).toBe(0);
  });
});

describe("calculateTotalQuotaSeconds", () => {
  it("adds the track and stem charges, each rounded up to an integer", () => {
    expect(calculateTotalQuotaSeconds(120.2, [60.1, 59.5])).toBe(
      121 + 61 + 60
    );
    expect(calculateTotalQuotaSeconds(0.1, [])).toBe(1);
    expect(calculateTotalQuotaSeconds(0, [])).toBe(0);
  });

  it("equals the full track charge plus the stem charges", () => {
    const stems = [10.2, 20.7, 0.4];
    expect(calculateTotalQuotaSeconds(31.3, stems)).toBe(
      quotaSecondsFor(31.3) +
        stems.reduce((acc, d) => acc + quotaSecondsFor(d), 0)
    );
  });
});

describe("isUploadFileUrl", () => {
  const uploadDir = "/tmp/uploads";

  it.each([
    ["file:///tmp/uploads/stems-123.wav", true],
    ["file:///tmp/uploads/sub/dir/a.flac", true],
    ["file:///tmp/uploads/with%20space.wav", true],
    ["/tmp/uploads/a.wav", false],
    ["file:///etc/passwd", false],
    ["file:///tmp/uploads/../../etc/passwd", false],
    ["file:///tmp/uploads-other/a.wav", false],
    ["file:///tmp/uploads", false],
    ["tracks/a.mp3", false],
    ["https://example.com/a.wav", false],
  ])("%s -> %s", (url, expected) => {
    expect(isUploadFileUrl(url, uploadDir)).toBe(expected);
  });
});

describe("audio file conversion helpers", () => {
  it("treats all tracker formats, including S3M, as modules", () => {
    for (const format of ["XM", "IT", "S3M", "MOD"]) {
      expect(isModuleFormat(format)).toBe(true);
    }
    expect(isModuleFormat("WAV")).toBe(false);
    expect(isModuleFormat(null)).toBe(false);
  });

  it("builds deterministic job IDs per conversion", () => {
    expect(
      getAudioFileConversionJobId({ trackId: "t", type: "full", format: "wav" })
    ).toBe("convert:full:t:full:wav");
    expect(
      getAudioFileConversionJobId({
        trackId: "t",
        type: "stem",
        stemId: "s",
        format: "flac",
      })
    ).toBe("convert:stem:t:s:flac");
  });
});

describe("loadConfig", () => {
  it("defaults the port to 3001", () => {
    expect(loadConfig({}).server.port).toBe(3001);
    expect(loadConfig({ MEDIA_SERVICE_PORT: "4001" }).server.port).toBe(4001);
  });

  it("rejects an invalid port", () => {
    expect(() => loadConfig({ MEDIA_SERVICE_PORT: "abc" })).toThrow();
  });

  it("reads the service token, and requires one in production", () => {
    expect(loadConfig({}).server.serviceToken).toBeUndefined();
    expect(
      loadConfig({ MEDIA_SERVICE_TOKEN: "tok" }).server.serviceToken
    ).toBe("tok");
    expect(() => loadConfig({ NODE_ENV: "production" })).toThrow(
      /MEDIA_SERVICE_TOKEN/
    );
    expect(() =>
      loadConfig({ NODE_ENV: "production", MEDIA_SERVICE_TOKEN: "tok" })
    ).not.toThrow();
  });
});
