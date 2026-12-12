import type { Notification, PrismaClient, User } from ".prisma/client";
import { NotificationType, Prisma } from ".prisma/client";
import { createNotification } from "./notifications";
import { formatSeconds } from "../utils/formatSeconds";

interface StorageUser {
  id: string;
  currentUsedQuotaSeconds: number;
  freeQuotaSeconds: number;
  paidQuotaSeconds: number;
  isOverQuota: boolean;
}

export type UpdateStorageParams = {
  secondsChange: number;
} & ({ user: StorageUser } | { userId: string });

export interface StorageUpdateResult {
  user: User;
  notification?: Notification;
}

/**
 * Updates a user's storage usage and checks quota status
 * @param params The parameters for updating storage
 * @param prismaClient A PrismaClient instance or transaction client from PrismaService
 */
export async function updateUserStorage(
  params: UpdateStorageParams,
  prismaClient: PrismaClient | Prisma.TransactionClient
): Promise<StorageUpdateResult> {
  const userId = "user" in params ? params.user.id : params.userId;
  const secondsChange = Number.isFinite(params.secondsChange)
    ? params.secondsChange
    : 0;

  // Apply the change atomically (rather than read-modify-write) so that
  // concurrent updates don't lose each other's changes.
  const updated = await prismaClient.user.update({
    where: { id: userId },
    data: {
      currentUsedQuotaSeconds: { increment: secondsChange },
    },
  });

  // isOverQuota on the returned row is still the value from before this change
  const wasOverQuota = updated.isOverQuota;
  const totalQuotaSeconds = updated.freeQuotaSeconds + updated.paidQuotaSeconds;

  // Usage can never be negative, e.g. if more is refunded than was charged
  const newTotalUsage = Math.max(0, updated.currentUsedQuotaSeconds);
  const isOverQuota = newTotalUsage > totalQuotaSeconds;

  let user = updated;
  if (
    newTotalUsage !== updated.currentUsedQuotaSeconds ||
    isOverQuota !== wasOverQuota
  ) {
    user = await prismaClient.user.update({
      where: { id: userId },
      data: {
        ...(newTotalUsage !== updated.currentUsedQuotaSeconds && {
          currentUsedQuotaSeconds: newTotalUsage,
        }),
        isOverQuota,
      },
    });
  }

  // Create a notification if the user just went over quota
  if (isOverQuota && !wasOverQuota) {
    const notification = await createNotification(
      {
        userId: user.id,
        type: NotificationType.STORAGE_QUOTA_WARNING,
        title: "Storage Quota Warning",
        message: `You have exceeded your storage quota of ${formatSeconds(
          totalQuotaSeconds
        )}. Your current usage is ${formatSeconds(
          newTotalUsage
        )}. Please free up some space to continue uploading.`,
        // TODO: ", or upgrade your account."
        metadata: {
          currentUsage: newTotalUsage,
          quota: totalQuotaSeconds,
        },
      },
      prismaClient
    );

    return {
      user,
      notification,
    };
  }

  return {
    user,
  };
}

export async function checkUserHasCapacity(
  params: UpdateStorageParams,
  prismaClient: PrismaClient | Prisma.TransactionClient
): Promise<boolean> {
  // Get user state either from params or by fetching
  const user =
    "user" in params
      ? params.user
      : await prismaClient.user.findUniqueOrThrow({
          where: { id: params.userId },
          select: {
            currentUsedQuotaSeconds: true,
            freeQuotaSeconds: true,
            paidQuotaSeconds: true,
          },
        });

  const totalQuotaSeconds = user.freeQuotaSeconds + user.paidQuotaSeconds;

  return (
    user.currentUsedQuotaSeconds + params.secondsChange <= totalQuotaSeconds
  );
}
