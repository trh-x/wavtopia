import fs from "fs";
import { afterAll, afterEach, beforeEach, vi } from "vitest";
import { resetDatabase } from "../../../../test/integration/db";
import { prisma } from "../../src/lib/prisma";
import { redis } from "../../src/lib/redis";
import { fakeStorage } from "./fakeStorage";

// MinIO is replaced with an in-memory fake for all integration tests
vi.mock("../../src/services/storage", async () => {
  const { fakeStorageModule } = await import("./fakeStorage");
  return fakeStorageModule;
});

fs.mkdirSync(process.env.UPLOAD_DIR!, { recursive: true });

beforeEach(async () => {
  await resetDatabase(prisma);
  await redis.flushdb();
  fakeStorage.reset();
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

afterAll(async () => {
  await prisma.$disconnect();
  redis.disconnect();
});
