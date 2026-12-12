import type { Notification } from ".prisma/client";
import { NotificationType, Prisma, TrackStatus } from ".prisma/client";
import { createNotification } from "./notifications";
import { updateUserStorage } from "./user-storage";
import { formatSeconds } from "../utils/formatSeconds";

/**
 * Adds to a track's totalQuotaSeconds atomically. Tracks created before
 * totalQuotaSeconds was tracked have NULL, which is treated as 0 (incrementing
 * NULL would leave it NULL).
 */
export async function incrementTrackQuotaSeconds(
  tx: Prisma.TransactionClient,
  trackId: string,
  secondsChange: number
): Promise<void> {
  if (secondsChange === 0) return;
  await tx.track.updateMany({
    where: { id: trackId, totalQuotaSeconds: null },
    data: { totalQuotaSeconds: 0 },
  });
  await tx.track.update({
    where: { id: trackId },
    data: { totalQuotaSeconds: { increment: secondsChange } },
  });
}

/** A stem that was charged for its audio, and no longer uses it */
export interface ReleasedStem {
  id: string;
  mp3Url: string | null;
  flacUrl: string | null;
  wavUrl: string | null;
  quotaSeconds: number;
}

/** A track that was charged for its full track audio, and no longer uses it */
export interface ReleasedFullTrack {
  id: string;
  fullTrackMp3Url: string | null;
  fullTrackFlacUrl: string | null;
  fullTrackWavUrl: string | null;
  fullTrackQuotaSeconds: number;
}

/**
 * Reads a stem's charge and audio files, locking the row until the end of the
 * transaction, so that they can't change (e.g. by a charge being passed on to
 * the stem) between being read and the stem being updated. Returns null if
 * the stem doesn't exist.
 */
export async function lockStemCharge(
  tx: Prisma.TransactionClient,
  stemId: string
): Promise<ReleasedStem | null> {
  const rows = await tx.$queryRaw<
    {
      id: string;
      mp3_url: string | null;
      flac_url: string | null;
      wav_url: string | null;
      quota_seconds: number;
    }[]
  >`SELECT id, mp3_url, flac_url, wav_url, quota_seconds FROM stems WHERE id = ${stemId} FOR UPDATE`;
  const row = rows[0];
  return row
    ? {
        id: row.id,
        mp3Url: row.mp3_url,
        flacUrl: row.flac_url,
        wavUrl: row.wav_url,
        quotaSeconds: row.quota_seconds,
      }
    : null;
}

/** As lockStemCharge, for a track's full track audio and its total charge */
export async function lockTrackCharge(
  tx: Prisma.TransactionClient,
  trackId: string
): Promise<
  (ReleasedFullTrack & { totalQuotaSeconds: number; userId: string }) | null
> {
  const rows = await tx.$queryRaw<
    {
      id: string;
      user_id: string;
      full_track_mp3_url: string | null;
      full_track_flac_url: string | null;
      full_track_wav_url: string | null;
      full_track_quota_seconds: number;
      total_quota_seconds: number | null;
    }[]
  >`SELECT id, user_id, full_track_mp3_url, full_track_flac_url, full_track_wav_url, full_track_quota_seconds, total_quota_seconds FROM tracks WHERE id = ${trackId} FOR UPDATE`;
  const row = rows[0];
  return row
    ? {
        id: row.id,
        userId: row.user_id,
        fullTrackMp3Url: row.full_track_mp3_url,
        fullTrackFlacUrl: row.full_track_flac_url,
        fullTrackWavUrl: row.full_track_wav_url,
        fullTrackQuotaSeconds: row.full_track_quota_seconds,
        totalQuotaSeconds: row.total_quota_seconds ?? 0,
      }
    : null;
}

interface Transfer {
  userId: string;
  trackId: string;
  trackTitle: string;
  seconds: number;
}

/**
 * Forks share their audio with their upstream track (and the upstream track
 * with its forks) until it's replaced, but only one of the tracks sharing a
 * piece of audio is charged for it: the one it was uploaded to. When that
 * track stops using the audio (it's deleted, or the audio is replaced) while
 * other tracks still use it, the charge passes to the oldest of those tracks,
 * whose owner is notified. That way the audio is always paid for by exactly
 * one track while it's stored.
 *
 * Any track that still stores the audio (i.e. isn't DELETED) can inherit a
 * charge, matching the tracks whose files are kept (see
 * isFileReferencedElsewhere), except those in excludeTrackIds (e.g. other
 * tracks being deleted at the same time, which would only pass it on again).
 *
 * Call this in the same transaction that refunds the released audio, after
 * the released stems and tracks have been updated or deleted. The new owners
 * may go over their quota, in which case they're notified as usual. Run the
 * transaction with runTransactionWithRetry, as passing a charge on locks
 * another user's row.
 */
export async function transferReleasedCharges(
  tx: Prisma.TransactionClient,
  released: {
    stems?: ReleasedStem[];
    fullTracks?: ReleasedFullTrack[];
  },
  { excludeTrackIds = [] }: { excludeTrackIds?: string[] } = {}
): Promise<Notification[]> {
  const transfers: Transfer[] = [];

  for (const stem of released.stems ?? []) {
    const transfer = await transferStemCharge(tx, stem, excludeTrackIds);
    if (transfer) transfers.push(transfer);
  }
  for (const track of released.fullTracks ?? []) {
    const transfer = await transferFullTrackCharge(tx, track, excludeTrackIds);
    if (transfer) transfers.push(transfer);
  }

  return notifyTransfers(tx, transfers);
}

function audioUrls(...urls: (string | null)[]): string[] {
  return [...new Set(urls.filter((url): url is string => !!url))];
}

// Tracks that still store their audio, and so can inherit a charge
function storingTracks(excludeTrackIds: string[]) {
  return {
    status: { not: TrackStatus.DELETED },
    ...(excludeTrackIds.length > 0 && { id: { notIn: excludeTrackIds } }),
  };
}

// A track's original file (e.g. a module) isn't matched, as a fork keeps its
// upstream track's original even once it has its own full track audio, and
// the original isn't charged for separately
function sharingStemAudio(urls: string[]): Prisma.StemWhereInput {
  return {
    OR: [
      { mp3Url: { in: urls } },
      { flacUrl: { in: urls } },
      { wavUrl: { in: urls } },
    ],
  };
}

function sharingFullTrackAudio(urls: string[]): Prisma.TrackWhereInput {
  return {
    OR: [
      { fullTrackMp3Url: { in: urls } },
      { fullTrackFlacUrl: { in: urls } },
      { fullTrackWavUrl: { in: urls } },
    ],
  };
}

async function transferStemCharge(
  tx: Prisma.TransactionClient,
  released: ReleasedStem,
  excludeTrackIds: string[]
): Promise<Transfer | undefined> {
  const urls = audioUrls(released.mp3Url, released.flacUrl, released.wavUrl);
  if (released.quotaSeconds <= 0 || urls.length === 0) return undefined;

  const holders = await tx.stem.findMany({
    where: {
      id: { not: released.id },
      ...sharingStemAudio(urls),
      track: storingTracks(excludeTrackIds),
    },
    select: {
      id: true,
      quotaSeconds: true,
      track: { select: { id: true, title: true, userId: true } },
    },
    orderBy: [{ track: { createdAt: "asc" } }, { id: "asc" }],
  });

  // Nothing to do if no one else uses the audio, or someone already pays
  if (holders.some((holder) => holder.quotaSeconds > 0)) return undefined;

  for (const holder of holders) {
    // Only charge a stem that is still uncharged and still uses the audio,
    // in case it changed concurrently (the conditions are rechecked once
    // any concurrent update of the row has committed)
    const { count } = await tx.stem.updateMany({
      where: { id: holder.id, quotaSeconds: 0, ...sharingStemAudio(urls) },
      data: { quotaSeconds: released.quotaSeconds },
    });
    if (count === 0) continue;

    await incrementTrackQuotaSeconds(
      tx,
      holder.track.id,
      released.quotaSeconds
    );
    return {
      userId: holder.track.userId,
      trackId: holder.track.id,
      trackTitle: holder.track.title,
      seconds: released.quotaSeconds,
    };
  }
  return undefined;
}

async function transferFullTrackCharge(
  tx: Prisma.TransactionClient,
  released: ReleasedFullTrack,
  excludeTrackIds: string[]
): Promise<Transfer | undefined> {
  const urls = audioUrls(
    released.fullTrackMp3Url,
    released.fullTrackFlacUrl,
    released.fullTrackWavUrl
  );
  if (released.fullTrackQuotaSeconds <= 0 || urls.length === 0) {
    return undefined;
  }

  const holders = await tx.track.findMany({
    where: {
      AND: [
        { id: { not: released.id } },
        storingTracks(excludeTrackIds),
        sharingFullTrackAudio(urls),
      ],
    },
    select: {
      id: true,
      title: true,
      userId: true,
      fullTrackQuotaSeconds: true,
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });

  if (holders.some((holder) => holder.fullTrackQuotaSeconds > 0)) {
    return undefined;
  }

  for (const holder of holders) {
    const { count } = await tx.track.updateMany({
      where: {
        id: holder.id,
        fullTrackQuotaSeconds: 0,
        ...sharingFullTrackAudio(urls),
      },
      data: { fullTrackQuotaSeconds: released.fullTrackQuotaSeconds },
    });
    if (count === 0) continue;

    await incrementTrackQuotaSeconds(
      tx,
      holder.id,
      released.fullTrackQuotaSeconds
    );
    return {
      userId: holder.userId,
      trackId: holder.id,
      trackTitle: holder.title,
      seconds: released.fullTrackQuotaSeconds,
    };
  }
  return undefined;
}

/**
 * Charges each new owner, and sends them one notification per track (rather
 * than one per stem). Returns the notifications sent, including any quota
 * warnings.
 */
async function notifyTransfers(
  tx: Prisma.TransactionClient,
  transfers: Transfer[]
): Promise<Notification[]> {
  const notifications: Notification[] = [];

  const secondsByUser = new Map<string, number>();
  const byTrack = new Map<string, Transfer>();
  for (const transfer of transfers) {
    secondsByUser.set(
      transfer.userId,
      (secondsByUser.get(transfer.userId) ?? 0) + transfer.seconds
    );
    const existing = byTrack.get(transfer.trackId);
    byTrack.set(
      transfer.trackId,
      existing
        ? { ...existing, seconds: existing.seconds + transfer.seconds }
        : transfer
    );
  }

  for (const transfer of byTrack.values()) {
    notifications.push(
      await createNotification(
        {
          userId: transfer.userId,
          type: NotificationType.STORAGE_CHARGE_TRANSFERRED,
          title: "Storage Usage Updated",
          message: `"${transfer.trackTitle}" now counts ${formatSeconds(
            transfer.seconds
          )} towards your storage usage. It shares audio with the track it was forked from (or a fork of it), and that track no longer uses the audio.`,
          metadata: { trackId: transfer.trackId, seconds: transfer.seconds },
        },
        tx
      )
    );
  }

  for (const [userId, seconds] of secondsByUser) {
    const { notification } = await updateUserStorage(
      { userId, secondsChange: seconds },
      tx
    );
    if (notification) notifications.push(notification);
  }

  return notifications;
}
