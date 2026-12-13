import { Prisma } from ".prisma/client";
export type Stem = Prisma.StemGetPayload<{}>;
export type Track = Prisma.TrackGetPayload<{
    include: {
        user: {
            select: {
                id: true;
                username: true;
                email: true;
            };
        };
        stems: true;
        sharedWith: {
            include: {
                user: {
                    select: {
                        id: true;
                        username: true;
                        email: true;
                    };
                };
            };
        };
    };
}>;
export type TrackShare = Prisma.TrackShareGetPayload<{
    include: {
        user: true;
    };
}>;
export type Genre = Prisma.GenreGetPayload<{}>;
export interface PaginatedResponse<T> {
    items: T[];
    metadata: {
        hasNextPage: boolean;
        nextCursor?: string;
    };
}
export interface PaginationParams {
    cursor?: string;
    limit?: number;
}
export type CursorSortValue = string | number | Date | null;
export interface SortedCursor {
    sortValue: CursorSortValue;
    createdAt: Date;
}
export declare class InvalidCursorError extends Error {
    constructor(message?: string);
}
/**
 * Encodes a pagination cursor as base64 JSON. JSON (rather than a delimited
 * string) is used so that arbitrary string sort values, e.g. titles containing
 * ":" or "_", round-trip safely.
 *
 * The id is part of the cursor and is used as the final tiebreaker so that
 * pagination is stable when (sortValue, createdAt) are not unique.
 */
export declare function encodeCursor(sortValue: CursorSortValue, id: string, createdAt: Date): string;
/**
 * Decodes a cursor produced by encodeCursor. Throws InvalidCursorError if the
 * cursor is malformed. Cursors in the legacy delimited format are still
 * accepted.
 */
export declare function decodeCursor(cursor: string): SortedCursor & {
    id: string;
};
export type TrackUsageResponse = Prisma.TrackEventGetPayload<{
    select: {
        id: true;
        trackId: true;
        stemId: true;
        userId: true;
        eventType: true;
        playbackSource: true;
        duration: true;
        format: true;
        createdAt: true;
    };
}>;
