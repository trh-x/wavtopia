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
  convertModuleToWAV: vi.fn(async () => ({
    fullTrackWavBuffer: createWav({ samples: sine(3.5) }),
    stems: [
      {
        name: "Track 1",
        type: "audio",
        filename: "track_1.wav",
        buffer: createWav({ samples: sine(3.5) }),
      },
      {
        name: "Track 2",
        type: "audio",
        filename: "track_2.wav",
        buffer: createWav({ samples: sine(3.2) }),
      },
    ],
  })),
};
