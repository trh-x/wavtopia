/**
 * Format seconds into a human-readable duration
 * @param seconds Total seconds to format
 * @returns Formatted string (e.g., "2h 30m", "45m 20s", "1h" or "5s")
 */
export function formatSeconds(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0s";

  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainingSeconds = Math.floor(seconds % 60);

  // Show the two largest units present (omitting a zero second unit)
  const parts: string[] = [];
  if (hours > 0) {
    parts.push(`${hours}h`);
    if (minutes > 0) parts.push(`${minutes}m`);
  } else if (minutes > 0) {
    parts.push(`${minutes}m`);
    if (remainingSeconds > 0) parts.push(`${remainingSeconds}s`);
  } else {
    parts.push(`${remainingSeconds}s`);
  }

  return parts.join(" ");
}
