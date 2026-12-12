import type { PrismaClient } from ".prisma/client";
import { Prisma } from ".prisma/client";
/**
 * Whether a transaction failed because of a deadlock or a serialization
 * failure, in which case Postgres rolled it back and it can safely be retried.
 * (Quota transactions lock several users' rows, whose order can't always be
 * fixed in advance, e.g. when the charge for shared audio is passed on.)
 */
export declare function isRetryableTransactionError(error: unknown): boolean;
/**
 * Runs an interactive transaction, retrying it if it fails because of a
 * deadlock or a serialization failure. The callback may run more than once,
 * so it must not have side effects outside the database.
 */
export declare function runTransactionWithRetry<T>(client: PrismaClient, fn: (tx: Prisma.TransactionClient) => Promise<T>, { attempts, timeout }?: {
    attempts?: number;
    timeout?: number;
}): Promise<T>;
