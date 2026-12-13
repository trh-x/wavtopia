import { describe, expect, it, vi } from "vitest";
import { Prisma } from ".prisma/client";
import {
  isRetryableTransactionError,
  runTransactionWithRetry,
} from "../../src/services/transactions";

const knownError = (code: string, meta?: Record<string, unknown>) =>
  new Prisma.PrismaClientKnownRequestError("Transaction failed", {
    code,
    clientVersion: "test",
    meta,
  });

describe("isRetryableTransactionError", () => {
  it.each([
    [knownError("P2034"), true],
    [knownError("P2010", { code: "40P01" }), true],
    [knownError("P2010", { code: "40001" }), true],
    [new Error("ERROR: deadlock detected"), true],
    [new Error("could not serialize access due to concurrent update"), true],
    [knownError("P2025"), false],
    [new Error("Stem was deleted during processing"), false],
    ["not an error", false],
  ])("%s -> %s", (error, expected) => {
    expect(isRetryableTransactionError(error)).toBe(expected);
  });
});

describe("runTransactionWithRetry", () => {
  const clientFor = (impl: () => Promise<unknown>) => {
    const $transaction = vi.fn(impl);
    return { client: { $transaction } as any, $transaction };
  };

  it("retries a deadlocked transaction until it succeeds", async () => {
    let calls = 0;
    const { client, $transaction } = clientFor(async () => {
      calls++;
      if (calls < 3) throw knownError("P2034");
      return "done";
    });

    await expect(runTransactionWithRetry(client, async () => {})).resolves.toBe(
      "done"
    );
    expect($transaction).toHaveBeenCalledTimes(3);
    expect($transaction.mock.calls[0][1]).toEqual({ timeout: 30_000 });
  });

  it("gives up after the last attempt", async () => {
    const { client, $transaction } = clientFor(async () => {
      throw knownError("P2034");
    });

    await expect(
      runTransactionWithRetry(client, async () => {}, { attempts: 2 })
    ).rejects.toThrow("Transaction failed");
    expect($transaction).toHaveBeenCalledTimes(2);
  });

  it("doesn't retry other errors", async () => {
    const { client, $transaction } = clientFor(async () => {
      throw new Error("boom");
    });

    await expect(runTransactionWithRetry(client, async () => {})).rejects.toThrow(
      "boom"
    );
    expect($transaction).toHaveBeenCalledTimes(1);
  });
});
