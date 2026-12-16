import {
  AudioFileConversionStatus,
  Prisma,
  TrackStatus,
  runTransactionWithRetry,
  updateUserStorage,
} from "@wavtopia/core-storage";
import {
  channelFromStemName,
  convertModuleToWAV,
  isModuleFormat,
} from "./module-converter";
import { deleteFile, getObject } from "./storage";
import { deleteUnreferencedFiles } from "./storage/references";
import { processFullTrack, processStem } from "./track-audio";
import { prisma, quotaSecondsFor } from "./queue/common";

export interface RerenderSummary {
  trackId: string;
  title: string;
  originalFormat: string;
  dryRun: boolean;
  previousDuration: number | null;
  newDuration: number;
  /** Existing stems whose audio is replaced. */
  stemsUpdated: number;
  /** Channels with sound that had no stem, which get a new one. */
  stemsAdded: string[];
  /**
   * Existing stems with no channel in the new render. They keep their audio
   * and stats; their owner can delete them.
   */
  stemsUnmatched: string[];
  quotaSecondsChange: number;
}

// Forgets a track's or stem's WAV/FLAC files (their URLs are cleared
// separately, as tracks and stems name them differently), which were rendered
// from the previous audio. They are converted again from the new audio when
// someone requests them.
const RESET_WAV_AND_FLAC = {
  isFlacSource: false,
  wavSizeBytes: null,
  flacSizeBytes: null,
  wavConversionStatus: AudioFileConversionStatus.NOT_STARTED,
  flacConversionStatus: AudioFileConversionStatus.NOT_STARTED,
  wavCreatedAt: null,
  flacCreatedAt: null,
  wavLastRequestedAt: null,
  flacLastRequestedAt: null,
};

async function readObject(key: string): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of await getObject(key)) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

/**
 * Renders a converted module track again from its original file with
 * libopenmpt, and replaces the audio of its full track and its stems in place.
 * Track and stem IDs, names and stats are kept. It also records the render's
 * engine version and seek checkpoints, and each stem's channel. Use it to
 * move a track rendered by milkycli or Schism Tracker onto libopenmpt, or
 * after an engine upgrade.
 *
 * Stems are matched by channel. A stem rendered before channels were recorded
 * is matched by its name ("Track 05" is channel 4). A channel with sound and
 * no stem gets a new stem, and a stem whose channel has no sound in the new
 * render keeps its audio and is reported.
 *
 * It refuses tracks whose audio may be shared with another track (forks and
 * tracks that have forks), and tracks with a stem whose channel it can't tell
 * (renamed, with no recorded channel), which would otherwise be added a second
 * time. With dryRun, it renders and checks the track, but
 * uploads and changes nothing.
 */
export async function rerenderTrack(
  trackId: string,
  { dryRun = false }: { dryRun?: boolean } = {}
): Promise<RerenderSummary> {
  const track = await prisma.track.findUnique({
    where: { id: trackId },
    include: { stems: { orderBy: { index: "asc" } } },
  });
  if (!track) {
    throw new Error(`Track ${trackId} not found`);
  }
  if (track.status !== TrackStatus.ACTIVE) {
    throw new Error(`Track ${trackId} is ${track.status}, not ACTIVE`);
  }
  if (!isModuleFormat(track.originalFormat)) {
    throw new Error(
      `Track ${trackId} is ${track.originalFormat}, not a module format`
    );
  }
  if (!track.originalUrl || track.originalUrl.startsWith("file://")) {
    throw new Error(`Track ${trackId} hasn't been converted yet`);
  }
  const forkCount = await prisma.track.count({
    where: { forkedFromId: trackId },
  });
  if (track.isFork || forkCount > 0) {
    throw new Error(
      `Track ${trackId} is a fork or has forks, so its audio may be shared`
    );
  }
  const inProgress = [track, ...track.stems].some(
    (item) =>
      item.wavConversionStatus === AudioFileConversionStatus.IN_PROGRESS ||
      item.flacConversionStatus === AudioFileConversionStatus.IN_PROGRESS
  );
  if (inProgress) {
    throw new Error(
      `Track ${trackId} has a WAV or FLAC conversion in progress; try again later`
    );
  }
  const unidentified = track.stems.filter(
    (stem) => stem.channel === null && channelFromStemName(stem.name) === null
  );
  if (unidentified.length > 0) {
    const names = unidentified.map((stem) => `"${stem.name}"`).join(", ");
    throw new Error(
      `Can't tell which module channel these stems of track ${trackId} play: ${names}. ` +
        `Set their channel in the database, then try again`
    );
  }

  console.log(`Rendering "${track.title}" as ${track.originalFormat}...`);
  const original = await readObject(track.originalUrl);
  const { fullTrackWavBuffer, stems, checkpoints, renderEngine } =
    await convertModuleToWAV(original);

  // Match the rendered stems to the track's by channel
  const existingByChannel = new Map<number, (typeof track.stems)[number]>();
  const unmatched = new Set<string>(); // stem IDs
  for (const stem of track.stems) {
    const channel = stem.channel ?? channelFromStemName(stem.name);
    if (channel === null || existingByChannel.has(channel)) {
      unmatched.add(stem.id);
    } else {
      existingByChannel.set(channel, stem);
    }
  }
  const renderedChannels = new Set(stems.map((stem) => stem.channel));
  for (const [channel, stem] of existingByChannel) {
    if (!renderedChannels.has(channel)) {
      unmatched.add(stem.id);
      existingByChannel.delete(channel);
    }
  }
  const stemsUnmatched = track.stems
    .filter((stem) => unmatched.has(stem.id))
    .map((stem) => stem.name);
  const stemsAdded = stems
    .filter((stem) => !existingByChannel.has(stem.channel))
    .map((stem) => stem.name);

  const summary: RerenderSummary = {
    trackId,
    title: track.title,
    originalFormat: track.originalFormat,
    dryRun,
    previousDuration: track.duration,
    newDuration: 0,
    stemsUpdated: stems.length - stemsAdded.length,
    stemsAdded,
    stemsUnmatched,
    quotaSecondsChange: 0,
  };

  if (dryRun) {
    return summary;
  }

  const name = track.title.replace(/[^a-zA-Z0-9._-]/g, "_");
  const uploaded: string[] = [];
  try {
    const fullTrack = await processFullTrack(fullTrackWavBuffer, name);
    uploaded.push(fullTrack.mp3Url);
    const newStems: Awaited<ReturnType<typeof processStem>>[] = [];
    for (const [index, stem] of stems.entries()) {
      const upload = await processStem(stem, name, index, stems.length);
      uploaded.push(upload.mp3Url);
      newStems.push(upload);
    }

    const fullTrackQuotaSeconds = quotaSecondsFor(fullTrack.duration);
    const stemQuotaSeconds = newStems.map((stem) =>
      quotaSecondsFor(stem.duration)
    );
    // Unmatched stems keep their audio, and what they were charged for it
    const unmatchedQuotaSeconds = track.stems
      .filter((stem) => unmatched.has(stem.id))
      .reduce((sum, stem) => sum + stem.quotaSeconds, 0);
    const totalQuotaSeconds = stemQuotaSeconds.reduce(
      (sum, seconds) => sum + seconds,
      fullTrackQuotaSeconds + unmatchedQuotaSeconds
    );
    let nextIndex = Math.max(-1, ...track.stems.map((stem) => stem.index)) + 1;

    const quotaSecondsChange = await runTransactionWithRetry(
      prisma,
      async (tx) => {
        // Charge the difference from what the track was charged before
        const previous = await tx.track.findUniqueOrThrow({
          where: { id: trackId },
          select: { totalQuotaSeconds: true },
        });
        const change = totalQuotaSeconds - (previous.totalQuotaSeconds ?? 0);

        await tx.track.update({
          where: { id: trackId },
          data: {
            fullTrackMp3Url: fullTrack.mp3Url,
            fullTrackWavUrl: null,
            fullTrackFlacUrl: null,
            mp3SizeBytes: fullTrack.mp3SizeBytes,
            waveformData: fullTrack.waveformData,
            duration: fullTrack.duration,
            renderEngine,
            seekCheckpoints: checkpoints as unknown as Prisma.InputJsonValue,
            fullTrackQuotaSeconds,
            totalQuotaSeconds,
            ...RESET_WAV_AND_FLAC,
          },
        });
        for (const [i, upload] of newStems.entries()) {
          const audio = {
            mp3Url: upload.mp3Url,
            mp3SizeBytes: upload.mp3SizeBytes,
            waveformData: upload.waveformData,
            duration: upload.duration,
            quotaSeconds: stemQuotaSeconds[i],
            channel: upload.channel,
          };
          const existing = existingByChannel.get(upload.channel);
          if (existing) {
            await tx.stem.update({
              where: { id: existing.id },
              data: {
                ...audio,
                wavUrl: null,
                flacUrl: null,
                ...RESET_WAV_AND_FLAC,
              },
            });
          } else {
            await tx.stem.create({
              data: {
                ...audio,
                trackId,
                name: upload.name,
                type: upload.type,
                index: nextIndex++,
              },
            });
          }
        }
        if (change !== 0) {
          await updateUserStorage(
            { userId: track.userId, secondsChange: change },
            tx
          );
        }
        return change;
      }
    );

    // The track no longer references its previous audio, apart from the
    // unmatched stems'
    await deleteUnreferencedFiles([
      track.fullTrackMp3Url,
      track.fullTrackWavUrl,
      track.fullTrackFlacUrl,
      ...track.stems
        .filter((stem) => !unmatched.has(stem.id))
        .flatMap((stem) => [stem.mp3Url, stem.wavUrl, stem.flacUrl]),
    ]);

    return {
      ...summary,
      newDuration: fullTrack.duration,
      quotaSecondsChange,
    };
  } catch (error) {
    // Remove what this run uploaded; the track still has its previous audio
    for (const url of uploaded) {
      await deleteFile(url).catch((deleteError) =>
        console.error(`Failed to delete ${url}:`, deleteError)
      );
    }
    throw error;
  }
}
