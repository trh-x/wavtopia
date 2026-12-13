/**
 * Formats bytes into human readable string (e.g., "1.5 GB", "750 MB", "2.1 KB").
 *
 * - Uses binary (1024) multiples and at most 1 decimal place.
 * - Rounding never produces "1024 <unit>"; the value is promoted to the next
 *   unit instead (e.g. 1048575 bytes -> "1 MB").
 * - Negative values are formatted by magnitude and keep their sign.
 * - Non-finite values (NaN, Infinity) are formatted as "0 B".
 */
export declare function formatBytes(bytes: number): string;
