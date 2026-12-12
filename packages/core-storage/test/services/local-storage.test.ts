import fs from "fs/promises";
import os from "os";
import path from "path";
import { pathToFileURL } from "url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  deleteLocalFile,
  ensureDirectoryExists,
  normalizeFilePath,
} from "../../src/services/local-storage";

describe("normalizeFilePath", () => {
  it("returns plain paths unchanged", () => {
    expect(normalizeFilePath("/tmp/uploads/a.wav")).toBe("/tmp/uploads/a.wav");
  });

  it("converts file:// URLs to paths, decoding escapes", () => {
    expect(normalizeFilePath("file:///tmp/uploads/my%20song.wav")).toBe(
      "/tmp/uploads/my song.wav"
    );
  });

  it("round-trips paths produced by pathToFileURL", () => {
    const p = "/tmp/uploads/100% #1 ?.wav";
    expect(normalizeFilePath(pathToFileURL(p).href)).toBe(p);
  });

  it("does not throw on a malformed escape", () => {
    expect(normalizeFilePath("file:///tmp/100%.wav")).toBe("/tmp/100%.wav");
  });
});

describe("deleteLocalFile / ensureDirectoryExists", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "core-storage-test-"));
  });

  afterEach(async () => {
    await fs.chmod(dir, 0o700).catch(() => {});
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("deletes a file given a path", async () => {
    const file = path.join(dir, "a.wav");
    await fs.writeFile(file, "x");
    await deleteLocalFile(file);
    await expect(fs.access(file)).rejects.toThrow();
  });

  it("deletes a file given a file:// URL", async () => {
    const file = path.join(dir, "with space.wav");
    await fs.writeFile(file, "x");
    await deleteLocalFile(pathToFileURL(file).href);
    await expect(fs.access(file)).rejects.toThrow();
  });

  it("treats a missing file as success", async () => {
    await expect(
      deleteLocalFile(path.join(dir, "missing.wav"))
    ).resolves.toBeUndefined();
  });

  it.skipIf(process.getuid?.() === 0)(
    "rethrows other errors with the original error code",
    async () => {
      const file = path.join(dir, "locked.wav");
      await fs.writeFile(file, "x");
      await fs.chmod(dir, 0o500);
      await expect(deleteLocalFile(file)).rejects.toMatchObject({
        code: "EACCES",
      });
    }
  );

  it("creates nested directories", async () => {
    const nested = path.join(dir, "a", "b", "c");
    await ensureDirectoryExists(nested);
    expect((await fs.stat(nested)).isDirectory()).toBe(true);
  });
});
