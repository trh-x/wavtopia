import {
  AudioFileConversionStatus,
  SourceFormat,
  TrackStatus,
  runTransactionWithRetry,
  updateUserStorage,
} from "@wavtopia/core-storage";
import { convertModuleToWAV } from "./module-converter";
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
  stemCount: number;
  quotaSecondsChange: number;
}

const MODULE_FORMATS: SourceFormat[] = [
  SourceFormat.XM,
  SourceFormat.IT,
  SourceFormat.S3M,
  SourceFormat.MOD,
];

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
 * Renders a converted module track again from its original file, with the
 * converter for its current original format, and replaces the audio of its
 * full track and each of its stems in place. Track and stem IDs, names and
 * stats are kept. Use it after correcting a track's original format.
 *
 * It refuses tracks whose audio may be shared with another track (forks and
 * tracks that have forks), and renders whose stem count differs from the
 * track's, as the stems are matched up by position. With dryRun, it renders
 * and checks the track, but uploads and changes nothing.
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
  if (!MODULE_FORMATS.includes(track.originalFormat)) {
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

  console.log(`Rendering "${track.title}" as ${track.originalFormat}...`);
  const original = await readObject(track.originalUrl);
  const { fullTrackWavBuffer, stems } = await convertModuleToWAV(
    original,
    track.originalFormat
  );
  if (stems.length !== track.stems.length) {
    throw new Error(
      `The render has ${stems.length} stems, but track ${trackId} has ${track.stems.length}, so they can't be matched up`
    );
  }

  const summary: RerenderSummary = {
    trackId,
    title: track.title,
    originalFormat: track.originalFormat,
    dryRun,
    previousDuration: track.duration,
    newDuration: 0,
    stemCount: stems.length,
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
    const totalQuotaSeconds = stemQuotaSeconds.reduce(
      (sum, seconds) => sum + seconds,
      fullTrackQuotaSeconds
    );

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
            fullTrackQuotaSeconds,
            totalQuotaSeconds,
            ...RESET_WAV_AND_FLAC,
          },
        });
        for (const [index, stem] of track.stems.entries()) {
          const upload = newStems[index];
          await tx.stem.update({
            where: { id: stem.id },
            data: {
              mp3Url: upload.mp3Url,
              mp3SizeBytes: upload.mp3SizeBytes,
              waveformData: upload.waveformData,
              duration: upload.duration,
              quotaSeconds: stemQuotaSeconds[index],
              wavUrl: null,
              flacUrl: null,
              ...RESET_WAV_AND_FLAC,
            },
          });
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

    // The track no longer references its previous audio
    await deleteUnreferencedFiles([
      track.fullTrackMp3Url,
      track.fullTrackWavUrl,
      track.fullTrackFlacUrl,
      ...track.stems.flatMap((stem) => [stem.mp3Url, stem.wavUrl, stem.flacUrl]),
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
