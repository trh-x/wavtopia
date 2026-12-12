/**
 * Formats seconds into a compact human readable string using the largest
 * unit that fits, with at most 1 decimal place (e.g. "1.5 h", "45 m", "2 d").
 *
 * - Values that would round up to the next unit are promoted
 *   (e.g. 59.96 seconds -> "1 m", not "60 s").
 * - Negative values are formatted by magnitude and keep their sign.
 * - Non-finite values are formatted as "0 s".
 */
export declare function formatSeconds(seconds: number): string;
