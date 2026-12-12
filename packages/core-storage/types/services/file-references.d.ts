import type { PrismaClient } from ".prisma/client";
import { Prisma } from ".prisma/client";
/**
 * Returns true if a track or stem (other than those excluded) still
 * references the file, in which case the file must not be deleted. Forks
 * share their files with their upstream track until they're replaced, and
 * vice versa, so a file may be referenced by tracks anywhere in a fork tree.
 *
 * Deleted tracks (and their stems) don't count as references.
 */
export declare function isFileReferencedElsewhere(prismaClient: PrismaClient | Prisma.TransactionClient, fileUrl: string, exclude?: {
    trackId?: string;
    stemId?: string;
}): Promise<boolean>;
