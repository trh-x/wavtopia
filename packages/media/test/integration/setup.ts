import fs from "fs";
import { afterAll, afterEach, beforeEach, vi } from "vitest";
import { resetDatabase } from "../../../../test/integration/db";
import { prisma } from "../../src/services/queue/common";
import { resetQueues } from "../support/bullmq";
import { fakeConverters, fakeStorage } from "./fakes";

vi.mock("../../src/services/storage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/storage")>();
  const { fakeStorageModule } = await import("./fakes");
  // Local files are real files in the test upload directory
  return { ...fakeStorageModule, getLocalFile: actual.getLocalFile };
});
vi.mock("../../src/services/mp3-converter", async () => {
  const { fakeConverters } = await import("./fakes");
  return { convertWAVToMP3: fakeConverters.convertWAVToMP3 };
});
vi.mock("../../src/services/audio-file-converter", async () => {
  const { fakeConverters } = await import("./fakes");
  return { convertAudioToFormat: fakeConverters.convertAudioToFormat };
});
vi.mock("../../src/services/audio-mixer", async (importOriginal) => {
  const actual = await importOriginal<object>();
  const { fakeConverters } = await import("./fakes");
  return {
    ...actual,
    mixStemsToFullTrack: fakeConverters.mixStemsToFullTrack,
    convertMp3ToWav: fakeConverters.convertMp3ToWav,
  };
});
vi.mock("../../src/services/module-converter", async (importOriginal) => {
  const actual = await importOriginal<object>();
  const { fakeConverters } = await import("./fakes");
  return { ...actual, convertModuleToWAV: fakeConverters.convertModuleToWAV };
});

const uploadDir = process.env.UPLOAD_DIR!;

beforeEach(async () => {
  fs.rmSync(uploadDir, { recursive: true, force: true });
  fs.mkdirSync(uploadDir, { recursive: true });
  await resetDatabase(prisma);
  fakeStorage.reset();
  resetQueues();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const fn of Object.values(fakeConverters)) fn.mockClear();
});

afterAll(async () => {
  await prisma.$disconnect();
});
