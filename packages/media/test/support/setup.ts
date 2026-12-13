import { vi } from "vitest";

// Never connect to Redis or start workers in tests
vi.mock("bullmq", async () => (await import("./bullmq")).bullmqMock);
