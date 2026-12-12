// TODO: This is duplicated from @wavtopia/core-storage/src/utils/formatBytes.ts
// When the module type compatibility issues are resolved, we should import it from there instead.
const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB"];

/**
 * Formats bytes into human readable string (e.g., "1.5 GB", "750 MB", "2.1 KB").
 *
 * - Uses binary (1024) multiples and at most 1 decimal place.
 * - Rounding never produces "1024 <unit>"; the value is promoted to the next
 *   unit instead (e.g. 1048575 bytes -> "1 MB").
 * - Negative values are formatted by magnitude and keep their sign.
 * - Non-finite values (NaN, Infinity) are formatted as "0 B".
 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes)) {
    return "0 B";
  }

  const sign = bytes < 0 ? "-" : "";
  let value = Math.abs(bytes);
  let unitIndex = 0;

  while (unitIndex < BYTE_UNITS.length - 1) {
    const rounded = Math.round(value * 10) / 10;
    if (rounded < 1024) break;
    value /= 1024;
    unitIndex++;
  }

  const rounded = Math.round(value * 10) / 10;
  return `${rounded === 0 ? "" : sign}${rounded} ${BYTE_UNITS[unitIndex]}`;
}
