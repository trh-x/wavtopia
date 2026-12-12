import { Router, Request, Response } from "express";
import { authenticate } from "../middleware/auth";
import { prisma } from "../lib/prisma";
import {
  PaginatedResponse,
  SortedCursor,
  encodeCursor,
  decodeCursor,
  Prisma,
  TrackStatus,
  updateUserStorage,
} from "@wavtopia/core-storage";
import { AppError, asyncHandler } from "../middleware/errorHandler";
import { z } from "zod";
import { config } from "../config";
import { Role } from "@wavtopia/core-storage";

const router = Router();
export const DEFAULT_PAGE_SIZE = 24;
export const MAX_PAGE_SIZE = 100;

export const SORT_FIELDS = [
  "createdAt",
  "title",
  "duration",
  "primaryArtistName",
] as const;
export type SortField = (typeof SORT_FIELDS)[number];

// Sort fields that can be NULL in the database. NULLs are always sorted last.
const NULLABLE_SORT_FIELDS: ReadonlySet<SortField> = new Set<SortField>([
  "duration",
  "primaryArtistName",
]);

export const paginationQuerySchema = z.object({
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).optional(),
  sortField: z.enum(SORT_FIELDS).optional(),
  sortDirection: z.enum(["asc", "desc"]).optional(),
});

export type PaginationQuery = z.infer<typeof paginationQuerySchema>;

// Helper function to extract and validate pagination and sorting parameters
export function extractPaginationParams(req: Request): PaginationQuery {
  return paginationQuerySchema.parse({
    cursor: req.query.cursor,
    limit: req.query.limit,
    sortField: req.query.sortField,
    sortDirection: req.query.sortDirection,
  });
}

/**
 * Builds the Prisma orderBy and cursor where-clause for keyset pagination.
 *
 * Tracks are ordered by (sortField, createdAt, id), all in the requested
 * direction, with NULL sort values last. The id tiebreaker makes the order
 * total, so no rows are skipped or repeated between pages.
 */
export function buildPaginationQuery(
  sortField: SortField,
  sortDirection: "asc" | "desc",
  cursor: (SortedCursor & { id: string }) | null
): {
  orderBy: Prisma.TrackOrderByWithRelationInput[];
  cursorCondition: Prisma.TrackWhereInput;
} {
  const isNullable = NULLABLE_SORT_FIELDS.has(sortField);
  const after = sortDirection === "desc" ? "lt" : "gt";

  const orderBy: Prisma.TrackOrderByWithRelationInput[] = [
    isNullable
      ? { [sortField]: { sort: sortDirection, nulls: "last" } }
      : { [sortField]: sortDirection },
    // Use createdAt as stable secondary sort with millisecond precision
    { createdAt: sortDirection },
    // And id as the final tiebreaker
    { id: sortDirection },
  ];

  if (!cursor) {
    return { orderBy, cursorCondition: {} };
  }

  const sameSortValue: Prisma.TrackWhereInput = {
    [sortField]: cursor.sortValue,
  };

  const conditions: Prisma.TrackWhereInput[] = [
    { ...sameSortValue, createdAt: { [after]: cursor.createdAt } },
    {
      ...sameSortValue,
      createdAt: cursor.createdAt,
      id: { [after]: cursor.id },
    },
  ];

  if (cursor.sortValue !== null) {
    conditions.unshift({ [sortField]: { [after]: cursor.sortValue } });
    if (isNullable) {
      // NULLs sort after every non-null value
      conditions.push({ [sortField]: null });
    }
  }

  return { orderBy, cursorCondition: { OR: conditions } };
}

// Helper function to handle cursor-based pagination
async function getPaginatedTracks<I extends Prisma.TrackInclude>(
  where: Prisma.TrackWhereInput,
  include: I,
  params: PaginationQuery
): Promise<PaginatedResponse<Prisma.TrackGetPayload<{ include: I }>>> {
  const { sortField = "createdAt", sortDirection = "desc" } = params;
  const cursor = params.cursor ? decodeCursor(params.cursor) : null;

  const { orderBy, cursorCondition } = buildPaginationQuery(
    sortField,
    sortDirection,
    cursor
  );

  const limit = params.limit ?? DEFAULT_PAGE_SIZE;

  const items = await prisma.track.findMany({
    where: {
      AND: [where, cursorCondition],
    },
    include,
    orderBy,
    take: limit + 1,
  });

  const hasNextPage = items.length > limit;
  const paginatedItems = hasNextPage ? items.slice(0, -1) : items;

  const lastItem = paginatedItems[paginatedItems.length - 1];

  return {
    items: paginatedItems,
    metadata: {
      hasNextPage,
      nextCursor:
        hasNextPage && lastItem
          ? encodeCursor(
              (lastItem[sortField] as string | number | Date | null) ?? null,
              lastItem.id,
              lastItem.createdAt
            )
          : undefined,
    },
  };
}

const deletedStatusSchema = z
  .enum([TrackStatus.DELETED, TrackStatus.PENDING_DELETION])
  .optional();

// Get public tracks
router.get(
  "/public",
  asyncHandler(async (req: Request, res: Response) => {
  const params = extractPaginationParams(req);
  const result = await getPaginatedTracks(
    { isPublic: true, status: TrackStatus.ACTIVE },
    {
      user: {
        select: {
          id: true,
          username: true,
        },
      },
    },
    params
  );

  res.json(result);
  })
);

// Apply authentication middleware for all other routes
router.use(authenticate);

// Get all tracks owned by the current user
router.get("/", async (req, res, next) => {
  try {
    const params = extractPaginationParams(req);
    const result = await getPaginatedTracks(
      { userId: req.user!.id, status: TrackStatus.ACTIVE },
      {
        user: {
          select: {
            id: true,
            username: true,
            email: true,
          },
        },
      },
      params
    );

    res.json(result);
  } catch (error) {
    next(error);
  }
});

// Get tracks shared with the current user
router.get("/shared", async (req: Request, res: Response, next) => {
  try {
    const params = extractPaginationParams(req);
    const result = await getPaginatedTracks(
      {
        sharedWith: {
          some: {
            userId: req.user!.id,
          },
        },
        status: TrackStatus.ACTIVE,
      },
      {
        user: {
          select: {
            id: true,
            username: true,
            email: true,
          },
        },
        stems: true,
        sharedWith: {
          include: {
            user: {
              select: {
                id: true,
                username: true,
                email: true,
              },
            },
          },
        },
      },
      params
    );

    res.json(result);
  } catch (error) {
    next(error);
  }
});

// Get all tracks accessible to the current user
router.get("/available", async (req: Request, res: Response, next) => {
  try {
    const params = extractPaginationParams(req);
    const result = await getPaginatedTracks(
      {
        OR: [
          { userId: req.user!.id },
          { isPublic: true },
          { sharedWith: { some: { userId: req.user!.id } } },
        ],
        status: TrackStatus.ACTIVE,
      },
      {
        user: {
          select: {
            id: true,
            username: true,
            email: true,
          },
        },
      },
      params
    );

    res.json(result);
  } catch (error) {
    next(error);
  }
});

// Get deleted tracks (admin only)
router.get("/deleted", async (req: Request, res: Response, next) => {
  try {
    // Verify admin status
    if (req.user?.role !== Role.ADMIN) {
      throw new AppError(403, "Unauthorized");
    }

    const params = extractPaginationParams(req);

    // Allow filtering by deletion status
    const status = deletedStatusSchema.parse(req.query.status);
    const result = await getPaginatedTracks(
      {
        status: status || {
          in: [TrackStatus.DELETED, TrackStatus.PENDING_DELETION],
        },
      },
      {
        user: {
          select: {
            id: true,
            username: true,
          },
        },
      },
      // TODO: Add a select arg to only return the needed fields
      params
    );

    res.json(result);
  } catch (error) {
    next(error);
  }
});

// Get count of deleted tracks (admin only)
router.get("/deleted/count", async (req, res, next) => {
  try {
    if (req.user?.role !== Role.ADMIN) {
      throw new AppError(403, "Unauthorized");
    }
    const status = deletedStatusSchema.parse(req.query.status);
    const where = status
      ? { status }
      : { status: { in: [TrackStatus.DELETED, TrackStatus.PENDING_DELETION] } };
    const count = await prisma.track.count({ where });
    res.json({ count });
  } catch (error) {
    next(error);
  }
});

// Schema for track deletion
const deleteTrackSchema = z.object({
  trackIds: z.array(z.string().uuid()).min(1),
});

// Delete one or more tracks
router.delete("/", async (req, res, next) => {
  try {
    const parsed = deleteTrackSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new AppError(400, "trackIds must be a non-empty array of track IDs");
    }
    // Ignore duplicate IDs
    const trackIds = [...new Set(parsed.data.trackIds)];

    // Find all tracks and verify ownership/admin status
    const tracks = await prisma.track.findMany({
      where: {
        id: { in: trackIds },
        status: TrackStatus.ACTIVE,
      },
      select: {
        id: true,
        userId: true,
        totalQuotaSeconds: true,
      },
    });

    // Check if all tracks exist
    if (tracks.length !== trackIds.length) {
      throw new AppError(404, "One or more tracks not found");
    }

    // Check if user has permission to delete all tracks
    const isAdmin = req.user!.role === Role.ADMIN;
    if (!isAdmin && tracks.some((track) => track.userId !== req.user!.id)) {
      throw new AppError(
        403,
        "You don't have permission to delete one or more tracks"
      );
    }

    const mediaServiceUrl = config.services.mediaServiceUrl;
    if (!mediaServiceUrl) {
      throw new AppError(500, "Media service URL not configured");
    }

    // Update tracks status to PENDING_DELETION. Only ACTIVE tracks are updated,
    // so that a concurrent delete can't queue (and refund) the same track twice.
    // If any track isn't ACTIVE, another request got there first: throwing
    // rolls back the transaction, which undoes only this request's changes
    // (not the tracks the other request marked).
    await prisma.$transaction(async (tx) => {
      const marked = await tx.track.updateMany({
        where: { id: { in: trackIds }, status: TrackStatus.ACTIVE },
        data: { status: TrackStatus.PENDING_DELETION },
      });

      if (marked.count !== trackIds.length) {
        throw new AppError(
          409,
          "One or more tracks are already being deleted"
        );
      }
    });

    // Queue tracks for deletion via media service
    let response: globalThis.Response | undefined;
    try {
      response = await fetch(`${mediaServiceUrl}/api/media/tracks/delete`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          trackIds,
        }),
      });
    } catch (error) {
      console.error("Error calling media service:", error);
    }

    if (!response?.ok) {
      // The deletion wasn't queued, so restore the tracks
      await prisma.track.updateMany({
        where: { id: { in: trackIds }, status: TrackStatus.PENDING_DELETION },
        data: { status: TrackStatus.ACTIVE },
      });
      const body = response
        ? ((await response.json().catch(() => ({}))) as { error?: string })
        : {};
      throw new AppError(502, body.error || "Failed to queue track deletion");
    }

    // Preemptively remove the tracks' quota usage from each owner's storage,
    // although the space won't actually be freed until the scheduled deletion
    // job has run. Note that an admin may delete other users' tracks.
    const secondsByOwner = new Map<string, number>();
    for (const track of tracks) {
      secondsByOwner.set(
        track.userId,
        (secondsByOwner.get(track.userId) ?? 0) + (track.totalQuotaSeconds ?? 0)
      );
    }
    for (const [userId, seconds] of secondsByOwner) {
      if (seconds > 0) {
        await updateUserStorage({ userId, secondsChange: -seconds }, prisma);
      }
    }

    const data = await response.json().catch(() => ({}));
    res.status(202).json(data);
  } catch (error) {
    next(error);
  }
});

export { router as tracksRoutes };
