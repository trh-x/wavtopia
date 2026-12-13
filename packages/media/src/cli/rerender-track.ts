import "dotenv/config";
import { rerenderTrack } from "../services/rerender-track";
import { prisma } from "../services/queue/common";

// Renders converted module tracks again from their original files, replacing
// the audio of their full track and stems. See rerenderTrack for the checks.
//
// Usage, in the media container:
//   node dist/cli/rerender-track.js [--dry-run] <track id>...

const USAGE = "Usage: rerender-track [--dry-run] <track id>...";

async function main(args: string[]): Promise<number> {
  const dryRun = args.includes("--dry-run");
  const trackIds = args.filter((arg) => arg !== "--dry-run");
  if (trackIds.length === 0 || trackIds.some((id) => id.startsWith("-"))) {
    console.error(USAGE);
    return 2;
  }

  let failed = 0;
  for (const trackId of trackIds) {
    try {
      const result = await rerenderTrack(trackId, { dryRun });
      if (result.dryRun) {
        console.log(
          `OK (dry run) "${result.title}" (${trackId}): renders as ${result.originalFormat} with ${result.stemCount} stems, matching the track; nothing was changed`
        );
      } else {
        console.log(
          `Done "${result.title}" (${trackId}): ${result.stemCount} stems, duration ${result.previousDuration}s -> ${result.newDuration}s, quota change ${result.quotaSecondsChange}s`
        );
      }
    } catch (error) {
      failed++;
      console.error(
        `Failed ${trackId}:`,
        error instanceof Error ? error.message : error
      );
    }
  }
  return failed > 0 ? 1 : 0;
}

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .finally(() => prisma.$disconnect());
