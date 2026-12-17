import { describe, expect, it, vi } from "vitest";

const presignedGetObject = vi.fn(async () => "https://signed.example/url");

vi.mock("minio", () => ({
  Client: vi.fn().mockImplementation(() => ({ presignedGetObject })),
}));

import {
  buildAttachmentContentDisposition,
  StorageService,
} from "../../src/services/storage";

const config = {
  endpoint: "localhost",
  port: 9000,
  useSSL: false,
  accessKey: "key",
  secretKey: "secret-key",
  bucket: "bucket",
};

describe("buildAttachmentContentDisposition", () => {
  it("includes a plain filename and an RFC 5987 filename*", () => {
    expect(buildAttachmentContentDisposition("song.mp3")).toBe(
      `attachment; filename="song.mp3"; filename*=UTF-8''song.mp3`
    );
  });

  it("escapes quotes so the header cannot be broken", () => {
    const header = buildAttachmentContentDisposition('my "song".mp3');
    expect(header).toContain('filename="my _song_.mp3"');
    expect(header).toContain("filename*=UTF-8''my%20%22song%22.mp3");
  });

  it("replaces non-ASCII characters in the fallback and encodes them in filename*", () => {
    const header = buildAttachmentContentDisposition("café\n.mp3");
    expect(header).toContain('filename="caf__.mp3"');
    expect(header).toContain("filename*=UTF-8''caf%C3%A9%0A.mp3");
  });
});

describe("StorageService", () => {
  it("doesn't log any part of the secret key", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    new StorageService({ ...config, secretKey: "Qx7-hidden-Zj4" });

    const logged = JSON.stringify(log.mock.calls);
    expect(logged).toContain("localhost");
    expect(logged).not.toContain("secretKey");
    // Not even its first or last characters
    expect(logged).not.toMatch(/Qx|Z?j4/);
    log.mockRestore();
  });
});

describe("StorageService.getFileUrl", () => {
  it("adds a safe content-disposition for attachments using the base name", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const service = new StorageService(config);
    await service.getFileUrl('tracks/123-my "song".mp3', {
      isAttachment: true,
    });
    expect(presignedGetObject).toHaveBeenLastCalledWith(
      "bucket",
      'tracks/123-my "song".mp3',
      expect.any(Number),
      {
        "response-content-disposition":
          buildAttachmentContentDisposition('123-my "song".mp3'),
      }
    );
  });

  it("honours a cache expiry of 0", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const service = new StorageService(config);
    await service.getFileUrl("a.mp3", { cacheExpiryInSeconds: 0 });
    expect(presignedGetObject).toHaveBeenLastCalledWith(
      "bucket",
      "a.mp3",
      expect.any(Number),
      { "response-cache-control": "private, max-age=0" }
    );
  });
});
