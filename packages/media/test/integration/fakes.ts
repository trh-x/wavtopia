import fs from "fs";
import path from "path";
import { Readable } from "stream";
import { vi } from "vitest";
import { createWav, sine } from "../support/wav";

/** In-memory replacement for src/services/storage (MinIO). */
export const fakeStorage = {
  objects: new Map<string, Buffer>(),
  deleted: [] as string[],
  reset() {
    this.objects.clear();
    this.deleted = [];
  },
};

let uploadCounter = 0;

export const fakeStorageModule = {
  initializeStorage: vi.fn(async () => {}),
  uploadFile: vi.fn(
    async (file: { buffer: Buffer; originalname: string }, prefix = "") => {
      const key = `${prefix}${++uploadCounter}-${file.originalname}`;
      fakeStorage.objects.set(key, file.buffer);
      return key;
    }
  ),
  deleteFile: vi.fn(async (key: string) => {
    fakeStorage.objects.delete(key);
    fakeStorage.deleted.push(key);
  }),
  getObject: vi.fn(async (key: string) => {
    const content = fakeStorage.objects.get(key);
    if (!content) throw new Error(`No such object: ${key}`);
    return Readable.from([content]);
  }),
  getLocalFile: vi.fn(),
};

/** Fake converters: each returns a recognisable buffer. */
export const fakeConverters = {
  convertWAVToMP3: vi.fn(async (_wav: Buffer, kbps: number) =>
    Buffer.from(`mp3@${kbps}`)
  ),
  convertAudioToFormat: vi.fn(async (input: Buffer, format: "wav" | "flac") =>
    // "Converting" to WAV yields a 2 second WAV; to FLAC, a marker buffer
    format === "wav" ? createWav({ samples: sine(2) }) : Buffer.from("flac")
  ),
  mixStemsToFullTrack: vi.fn(async (stems: { buffer: Buffer }[]) =>
    createWav({ samples: sine(2) })
  ),
  convertMp3ToWav: vi.fn(async () => createWav({ samples: sine(2) })),
  // The real converter: libopenmpt is WebAssembly, so it needs no tools.
  // It's a mock so tests can check calls or make it fail.
  convertModuleToWAV: vi.fn(async (moduleBuffer: Buffer) => {
    const actual = await vi.importActual<
      typeof import("../../src/services/module-converter")
    >("../../src/services/module-converter");
    return actual.convertModuleToWAV(moduleBuffer);
  }),
};

/**
 * A test module from @wavtopia/module-engine. four.mod is about 15.5 s long,
 * with 4 channels, of which the third is empty, so it renders 3 stems
 * ("Track 01", "Track 02" and "Track 04"). mono.s3m is the same in mono.
 */
export function moduleFixture(name: "four.mod" | "mono.s3m"): Buffer {
  return fs.readFileSync(
    path.join(__dirname, "../../../module-engine/test/fixtures", name)
  );
}
