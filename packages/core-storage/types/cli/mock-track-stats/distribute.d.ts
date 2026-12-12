/**
 * Distributes a total (e.g. plays or downloads) across a number of users.
 *
 * The result always has `userCount` entries that sum to `total`. When
 * `total >= userCount` every user gets at least 1. The distribution is
 * deterministic for a given seed.
 */
export declare function distributeStats(total: number, userCount: number, seed: number): number[];
