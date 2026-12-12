import { prisma } from "../lib/prisma";
import { AppError } from "../middleware/errorHandler";

/**
 * Gets the default free storage quota from system settings
 */
export async function getDefaultFreeQuota(): Promise<number> {
  const setting = await prisma.systemSetting.findUnique({
    where: { key: "FREE_STORAGE_QUOTA_SECONDS" },
    select: { numberValue: true },
  });

  // Note: 0 is a valid configured quota
  if (setting?.numberValue === null || setting?.numberValue === undefined) {
    throw new AppError(500, "System storage quota not configured");
  }

  return Number(setting.numberValue);
}
