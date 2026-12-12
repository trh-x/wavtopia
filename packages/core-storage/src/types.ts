import { Prisma } from ".prisma/client";

// Base Stem type - matches what Prisma gives us in track.stems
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
  // null is a valid sort value for nullable sort columns (e.g. duration)
  sortValue: CursorSortValue;
  createdAt: Date;
}

export class InvalidCursorError extends Error {
  constructor(message = "Invalid cursor") {
    super(message);
    this.name = "InvalidCursorError";
  }
}

type EncodedCursorPayload = {
  t: "s" | "n" | "d" | "z"; // string, number, date, null
  v: string | number | null;
  c: number; // createdAt (ms)
  i: string; // id
};

// TODO: Move these functions out of types.ts

/**
 * Encodes a pagination cursor as base64 JSON. JSON (rather than a delimited
 * string) is used so that arbitrary string sort values, e.g. titles containing
 * ":" or "_", round-trip safely.
 *
 * The id is part of the cursor and is used as the final tiebreaker so that
 * pagination is stable when (sortValue, createdAt) are not unique.
 */
export function encodeCursor(
  sortValue: CursorSortValue,
  id: string,
  createdAt: Date
): string {
  let payload: EncodedCursorPayload;

  if (sortValue === null || sortValue === undefined) {
    payload = { t: "z", v: null, c: createdAt.getTime(), i: id };
  } else if (sortValue instanceof Date) {
    payload = { t: "d", v: sortValue.getTime(), c: createdAt.getTime(), i: id };
  } else if (typeof sortValue === "number") {
    payload = { t: "n", v: sortValue, c: createdAt.getTime(), i: id };
  } else {
    payload = { t: "s", v: String(sortValue), c: createdAt.getTime(), i: id };
  }

  return Buffer.from(JSON.stringify(payload)).toString("base64");
}

function decodeLegacyCursor(decoded: string): SortedCursor & { id: string } {
  // Legacy format: `${type}:${value}:${createdAtMs}_${id}`. The value may itself
  // contain ":" or "_", so split on the last "_" and the first/last ":".
  const idSeparator = decoded.lastIndexOf("_");
  if (idSeparator === -1) throw new InvalidCursorError();
  const encoded = decoded.slice(0, idSeparator);
  const id = decoded.slice(idSeparator + 1);

  const firstColon = encoded.indexOf(":");
  const lastColon = encoded.lastIndexOf(":");
  if (firstColon === -1 || lastColon === firstColon) {
    throw new InvalidCursorError();
  }
  const type = encoded.slice(0, firstColon);
  const value = encoded.slice(firstColon + 1, lastColon);
  const createdAtMs = Number(encoded.slice(lastColon + 1));

  return buildDecodedCursor(type, value, createdAtMs, id);
}

function buildDecodedCursor(
  type: string,
  value: unknown,
  createdAtMs: unknown,
  id: unknown
): SortedCursor & { id: string } {
  if (typeof id !== "string" || id.length === 0) {
    throw new InvalidCursorError();
  }
  const createdAt = new Date(Number(createdAtMs));
  if (Number.isNaN(createdAt.getTime())) {
    throw new InvalidCursorError();
  }

  switch (type) {
    case "z":
      return { sortValue: null, id, createdAt };
    case "d": {
      const date = new Date(Number(value));
      if (Number.isNaN(date.getTime())) throw new InvalidCursorError();
      return { sortValue: date, id, createdAt };
    }
    case "n": {
      const num = Number(value);
      if (!Number.isFinite(num)) throw new InvalidCursorError();
      return { sortValue: num, id, createdAt };
    }
    case "s":
      if (typeof value !== "string") throw new InvalidCursorError();
      return { sortValue: value, id, createdAt };
    default:
      throw new InvalidCursorError();
  }
}

/**
 * Decodes a cursor produced by encodeCursor. Throws InvalidCursorError if the
 * cursor is malformed. Cursors in the legacy delimited format are still
 * accepted.
 */
export function decodeCursor(cursor: string): SortedCursor & { id: string } {
  const decoded = Buffer.from(cursor, "base64").toString();

  if (decoded.startsWith("{")) {
    let payload: Partial<EncodedCursorPayload>;
    try {
      payload = JSON.parse(decoded);
    } catch {
      throw new InvalidCursorError();
    }
    return buildDecodedCursor(
      String(payload.t),
      payload.v,
      payload.c,
      payload.i
    );
  }

  return decodeLegacyCursor(decoded);
}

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
