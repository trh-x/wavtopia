import { Readable } from "stream";
import { vi } from "vitest";
import { AppError } from "../../src/middleware/errorHandler";

/**
 * In-memory replacement for src/services/storage (MinIO).
 */
class FakeStorage {
  objects = new Map<string, Buffer>();
  deleted: string[] = [];

  reset() {
    this.objects.clear();
    this.deleted = [];
  }

  put(key: string, content: string | Buffer = "data") {
    this.objects.set(key, Buffer.from(content));
  }
}

export const fakeStorage = new FakeStorage();

export const fakeStorageModule = {
  initializeStorage: vi.fn(async () => {}),
  uploadFile: vi.fn(async (file: Express.Multer.File, prefix = "") => {
    const key = `${prefix}${Date.now()}-${file.originalname}`;
    fakeStorage.put(key, file.buffer ?? "uploaded");
    return key;
  }),
  deleteFile: vi.fn(async (key: string) => {
    fakeStorage.objects.delete(key);
    fakeStorage.deleted.push(key);
  }),
  getFileUrl: vi.fn(
    async (key: string, options: { isAttachment?: boolean } = {}) =>
      `https://storage.test/${encodeURIComponent(key)}${
        options.isAttachment ? "?attachment" : ""
      }`
  ),
  getObject: vi.fn(async (key: string) => {
    const content = fakeStorage.objects.get(key);
    if (!content) {
      throw new AppError(500, "Failed to get object");
    }
    return Readable.from([content]);
  }),
};
