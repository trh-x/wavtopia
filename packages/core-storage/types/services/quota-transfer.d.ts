import type { Notification } from ".prisma/client";
import { Prisma } from ".prisma/client";
/**
 * Adds to a track's totalQuotaSeconds atomically. Tracks created before
 * totalQuotaSeconds was tracked have NULL, which is treated as 0 (incrementing
 * NULL would leave it NULL).
 */
export declare function incrementTrackQuotaSeconds(tx: Prisma.TransactionClient, trackId: string, secondsChange: number): Promise<void>;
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
export declare function lockStemCharge(tx: Prisma.TransactionClient, stemId: string): Promise<ReleasedStem | null>;
/** As lockStemCharge, for a track's full track audio and its total charge */
export declare function lockTrackCharge(tx: Prisma.TransactionClient, trackId: string): Promise<(ReleasedFullTrack & {
    totalQuotaSeconds: number;
    userId: string;
}) | null>;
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
export declare function transferReleasedCharges(tx: Prisma.TransactionClient, released: {
    stems?: ReleasedStem[];
    fullTracks?: ReleasedFullTrack[];
}, { excludeTrackIds }?: {
    excludeTrackIds?: string[];
}): Promise<Notification[]>;
