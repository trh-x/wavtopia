// TODO: Reconcile with packages/frontend/src/utils/formatDuration.ts

const SECONDS_PER_DAY = 86400;

// Each unit with its size in seconds, smallest first
const TIME_UNITS: ReadonlyArray<{ label: string; seconds: number }> = [
  { label: "s", seconds: 1 },
  { label: "m", seconds: 60 },
  { label: "h", seconds: 3600 },
  { label: "d", seconds: SECONDS_PER_DAY },
  { label: "w", seconds: 7 * SECONDS_PER_DAY },
  { label: "mo", seconds: 30.4375 * SECONDS_PER_DAY }, // average month
  { label: "y", seconds: 365.25 * SECONDS_PER_DAY }, // average year
];

function roundToOneDecimal(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * Formats seconds into a compact human readable string using the largest
 * unit that fits, with at most 1 decimal place (e.g. "1.5 h", "45 m", "2 d").
 *
 * - Values that would round up to the next unit are promoted
 *   (e.g. 59.96 seconds -> "1 m", not "60 s").
 * - Negative values are formatted by magnitude and keep their sign.
 * - Non-finite values are formatted as "0 s".
 */
export function formatSeconds(seconds: number): string {
  if (!Number.isFinite(seconds)) {
    return "0 s";
  }

  const sign = seconds < 0 ? "-" : "";
  const magnitude = Math.abs(seconds);

  let unitIndex = 0;
  for (let i = TIME_UNITS.length - 1; i > 0; i--) {
    // Compare against the next-smaller unit's rounded value so that e.g.
    // 59.96s (which would display as "60 s") is promoted to minutes.
    const smaller = TIME_UNITS[i - 1];
    if (
      roundToOneDecimal(magnitude / smaller.seconds) * smaller.seconds >=
      TIME_UNITS[i].seconds
    ) {
      unitIndex = i;
      break;
    }
  }

  const value = roundToOneDecimal(magnitude / TIME_UNITS[unitIndex].seconds);
  return `${value === 0 ? "" : sign}${value} ${TIME_UNITS[unitIndex].label}`;
}
