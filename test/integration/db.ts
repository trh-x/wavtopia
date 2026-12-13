import type { PrismaClient } from ".prisma/client";
import { seedFeatureFlags } from "../../packages/core-storage/prisma/seeds/feature-flags";
import { seedLicenses } from "../../packages/core-storage/prisma/seeds/licenses";
import { seedSystemSettings } from "../../packages/core-storage/prisma/seeds/system-settings";

/**
 * Removes all data and re-seeds the reference data (system settings, feature
 * flags and licenses), so each test starts from the same state.
 */
export async function resetDatabase(prisma: PrismaClient): Promise<void> {
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'
  `;

  if (tables.length > 0) {
    const tableList = tables.map((t) => `"public"."${t.tablename}"`).join(", ");
    await prisma.$executeRawUnsafe(
      `TRUNCATE TABLE ${tableList} RESTART IDENTITY CASCADE`
    );
  }

  const log = console.log;
  console.log = () => {};
  try {
    await seedSystemSettings();
    await seedFeatureFlags();
    await seedLicenses();
  } finally {
    console.log = log;
  }
}
