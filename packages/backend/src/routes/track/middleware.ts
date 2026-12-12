import { Request, Response, NextFunction, RequestHandler } from "express";
import { AppError } from "../../middleware/errorHandler";
import { getUserById, verifyToken } from "../../services/auth";
import { Role, TrackStatus } from "@wavtopia/core-storage";
import { prisma } from "../../lib/prisma";
import { RequestUser, toRequestUser } from "../../middleware/auth";

/**
 * Resolves the user for a token. Returns undefined if the token is invalid,
 * expired, or the user no longer exists. Other errors (e.g. database errors)
 * are rethrown.
 */
async function getUserForToken(
  token: string
): Promise<RequestUser | undefined> {
  let userId: string;
  try {
    userId = verifyToken(token).userId;
  } catch {
    return undefined;
  }

  const user = await getUserById(userId);
  return user ? toRequestUser(user) : undefined;
}

// Authentication helper that checks both header and query token
export const authenticateTrackAccess: RequestHandler = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    // Get track ID from URL path
    const trackId = req.params.id;
    if (!trackId) {
      return next(new AppError(400, "Track ID is required"));
    }

    // Fetch track with all fields but minimal relations
    const track = await prisma.track.findUnique({
      where: {
        id: trackId,
        status: TrackStatus.ACTIVE,
      },
      include: {
        sharedWith: {
          select: {
            userId: true,
          },
        },
      },
    });

    if (!track) {
      return next(new AppError(404, "Track not found"));
    }

    const queryToken =
      typeof req.query.token === "string" ? req.query.token : undefined;
    const authHeader = req.headers.authorization;
    const headerToken = authHeader?.startsWith("Bearer ")
      ? authHeader.slice("Bearer ".length).trim()
      : undefined;
    const token = queryToken || headerToken || undefined;

    if (!track.isPublic && !token) {
      return next(new AppError(401, "No token provided"));
    }

    if (token) {
      const user = await getUserForToken(token);

      if (user) {
        // Check if user has access to track
        const hasAccess =
          track.isPublic ||
          user.role === Role.ADMIN ||
          track.userId === user.id ||
          track.sharedWith.some((share) => share.userId === user.id);

        if (!hasAccess) {
          return next(new AppError(403, "You don't have access to this track"));
        }

        req.user = user;
      } else if (!track.isPublic) {
        // Note: the token is deliberately not included in the message
        return next(new AppError(401, "Invalid or expired token"));
      }
      // An invalid token on a public track falls back to anonymous access
    }

    // Only the owner (or an admin) may see who a track is shared with
    const canSeeShares =
      !!req.user &&
      (req.user.id === track.userId || req.user.role === Role.ADMIN);

    if (canSeeShares) {
      (req as any).track = track; // TODO: Fix this `any`
    } else {
      const { sharedWith, ...trackWithoutShares } = track;
      (req as any).track = trackWithoutShares; // TODO: Fix this `any`
    }

    next();
  } catch (error) {
    next(error);
  }
};

/**
 * Returns true if the user may view the track's share list and owner details.
 */
export function canManageTrack(
  user: RequestUser | undefined,
  track: { userId: string }
): boolean {
  return !!user && (user.id === track.userId || user.role === Role.ADMIN);
}
