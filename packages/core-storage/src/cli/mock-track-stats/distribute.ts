import { faker } from "@faker-js/faker";

/**
 * Distributes a total (e.g. plays or downloads) across a number of users.
 *
 * The result always has `userCount` entries that sum to `total`. When
 * `total >= userCount` every user gets at least 1. The distribution is
 * deterministic for a given seed.
 */
export function distributeStats(
  total: number,
  userCount: number,
  seed: number
): number[] {
  if (userCount <= 0) return [];
  if (userCount === 1) return [total];
  if (total <= 0) return Array(userCount).fill(0);

  faker.seed(seed);
  const distribution: number[] = Array(userCount).fill(0);
  let remaining = total;

  // Give each user at least 1 if possible
  if (total >= userCount) {
    distribution.fill(1);
    remaining -= userCount;
  }

  // Randomly distribute remaining
  while (remaining > 0) {
    const idx = faker.number.int({ min: 0, max: userCount - 1 });
    distribution[idx]++;
    remaining--;
  }

  return faker.helpers.shuffle(distribution);
}
