import { Router, Request, Response } from "express";
import { AppError } from "../../middleware/errorHandler";
import { authenticate } from "../../middleware/auth";
import { z } from "zod";
import { Role, TrackStatus } from "@wavtopia/core-storage";
import { prisma } from "../../lib/prisma";

// TODO: Extend Request type to include user property

const router = Router();

// Schema for track sharing
const shareTrackSchema = z.object({
  userIds: z
    .array(z.string().uuid())
    .min(1)
    .transform((ids) => [...new Set(ids)]),
});

// Share a track with other users
router.post(
  "/:id/share",
  authenticate,
  async (req: Request, res: Response, next) => {
    try {
      const { userIds } = shareTrackSchema.parse(req.body);

      // Verify track ownership
      const track = await prisma.track.findUnique({
        where: {
          id: req.params.id,
          userId: req.user!.id,
          status: TrackStatus.ACTIVE,
        },
      });

      if (!track) {
        throw new AppError(404, "Track not found or you don't have permission");
      }

      if (userIds.includes(req.user!.id)) {
        throw new AppError(400, "You can't share a track with yourself");
      }

      const existingUsers = await prisma.user.count({
        where: { id: { in: userIds } },
      });
      if (existingUsers !== userIds.length) {
        throw new AppError(400, "One or more users not found");
      }

      // Create share records, ignoring users it's already shared with
      await prisma.trackShare.createMany({
        data: userIds.map((userId) => ({ trackId: track.id, userId })),
        skipDuplicates: true,
      });

      const shares = await prisma.trackShare.findMany({
        where: { trackId: track.id, userId: { in: userIds } },
      });

      res.json({ message: "Track shared successfully", shares });
    } catch (error) {
      next(error);
    }
  }
);

// Remove track sharing for specific users
router.delete(
  "/:id/share",
  authenticate,
  async (req: Request, res: Response, next) => {
    try {
      const { userIds } = shareTrackSchema.parse(req.body);

      // Verify track ownership
      const track = await prisma.track.findUnique({
        where: {
          id: req.params.id,
          userId: req.user!.id,
          status: TrackStatus.ACTIVE,
        },
      });

      if (!track) {
        throw new AppError(404, "Track not found or you don't have permission");
      }

      // Remove share records
      await prisma.trackShare.deleteMany({
        where: {
          trackId: track.id,
          userId: {
            in: userIds,
          },
        },
      });

      res.json({ message: "Track sharing removed successfully" });
    } catch (error) {
      next(error);
    }
  }
);

// Update track visibility
router.patch(
  "/:id/visibility",
  authenticate,
  async (req: Request, res: Response, next) => {
    try {
      const { isPublic } = z.object({ isPublic: z.boolean() }).parse(req.body);

      // First check if the track exists and is visible to the user
      const isAdmin = req.user!.role === Role.ADMIN;
      const existingTrack = await prisma.track.findFirst({
        where: {
          id: req.params.id,
          status: TrackStatus.ACTIVE,
          ...(!isAdmin && {
            OR: [
              { userId: req.user!.id },
              { sharedWith: { some: { userId: req.user!.id } } },
              { isPublic: true },
            ],
          }),
        },
      });

      if (!existingTrack) {
        throw new AppError(404, "Track not found or you don't have permission");
      }

      // Only allow the owner (or an admin) to change visibility
      if (existingTrack.userId !== req.user!.id && !isAdmin) {
        throw new AppError(
          403,
          "Only the track owner can change visibility settings"
        );
      }

      // Then update the track
      const track = await prisma.track.update({
        where: {
          id: req.params.id,
        },
        data: {
          isPublic,
        },
      });

      res.json(track);
    } catch (error) {
      next(error);
    }
  }
);

export { router as trackSharingRoutes };
