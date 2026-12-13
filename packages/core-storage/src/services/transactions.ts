import type { PrismaClient } from ".prisma/client";
import { Prisma } from ".prisma/client";

/**
 * Whether a transaction failed because of a deadlock or a serialization
 * failure, in which case Postgres rolled it back and it can safely be retried.
 * (Quota transactions lock several users' rows, whose order can't always be
 * fixed in advance, e.g. when the charge for shared audio is passed on.)
 */
export function isRetryableTransactionError(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === "P2034") return true;
    const dbCode = (error.meta as { code?: string } | undefined)?.code;
    if (dbCode === "40P01" || dbCode === "40001") return true;
  }
  const message = error instanceof Error ? error.message : "";
  return /deadlock detected|could not serialize access|40P01|40001/.test(
    message
  );
}

/**
 * Runs an interactive transaction, retrying it if it fails because of a
 * deadlock or a serialization failure. The callback may run more than once,
 * so it must not have side effects outside the database.
 */
export async function runTransactionWithRetry<T>(
  client: PrismaClient,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
  { attempts = 3, timeout = 30_000 }: { attempts?: number; timeout?: number } = {}
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await client.$transaction(fn, { timeout });
    } catch (error) {
      if (attempt >= attempts || !isRetryableTransactionError(error)) {
        throw error;
      }
      console.warn(
        `Transaction failed with a retryable error (attempt ${attempt} of ${attempts}), retrying:`,
        error
      );
      // Back off briefly, with jitter, so the conflicting transactions don't
      // collide again
      await new Promise((resolve) =>
        setTimeout(resolve, 50 * attempt + Math.random() * 50)
      );
    }
  }
}
