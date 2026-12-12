import { Router } from "express";
import crypto from "crypto";
import { z } from "zod";
import { Role } from "@wavtopia/core-storage";
import { prisma } from "../lib/prisma";
import { authenticate, requireRole } from "../middleware/auth";
import { asyncHandler } from "../middleware/errorHandler";

const router = Router();

// Require admin access for all routes
router.use(authenticate, requireRole(Role.ADMIN));

const idParamsSchema = z.object({ id: z.string().uuid() });

const createFeatureFlagSchema = z.object({
  name: z.string().trim().min(1),
  description: z.string().optional(),
  isEnabled: z.boolean().optional().default(false),
});

const updateFeatureFlagSchema = z.object({
  isEnabled: z.boolean().optional(),
  description: z.string().optional(),
});

const createInviteCodeSchema = z.object({
  // 0 means unlimited uses
  maxUses: z.number().int().min(0).optional().default(1),
  expiresAt: z.string().datetime().nullable().optional(),
  reference: z.string().trim().nullable().optional(),
});

const updateInviteCodeSchema = z.object({
  isActive: z.boolean(),
});

// Feature Flags
router.get(
  "/feature-flags",
  asyncHandler(async (req, res) => {
    const flags = await prisma.featureFlag.findMany({
      orderBy: { createdAt: "desc" },
    });
    res.json({ flags });
  })
);

router.post(
  "/feature-flags",
  asyncHandler(async (req, res) => {
    const { name, description, isEnabled } = createFeatureFlagSchema.parse(
      req.body
    );
    const flag = await prisma.featureFlag.create({
      data: {
        name,
        description,
        isEnabled,
      },
    });
    res.json(flag);
  })
);

router.patch(
  "/feature-flags/:id",
  asyncHandler(async (req, res) => {
    const { id } = idParamsSchema.parse(req.params);
    const { isEnabled, description } = updateFeatureFlagSchema.parse(req.body);
    const flag = await prisma.featureFlag.update({
      where: { id },
      data: { isEnabled, description },
    });
    res.json(flag);
  })
);

// Invite Codes
router.get(
  "/invite-codes",
  asyncHandler(async (req, res) => {
    const codes = await prisma.inviteCode.findMany({
      orderBy: { createdAt: "desc" },
    });
    res.json({ codes });
  })
);

router.post(
  "/invite-codes",
  asyncHandler(async (req, res) => {
    const { maxUses, expiresAt, reference } = createInviteCodeSchema.parse(
      req.body
    );
    const code = await prisma.inviteCode.create({
      data: {
        code: generateInviteCode(),
        maxUses,
        expiresAt: expiresAt ? new Date(expiresAt) : null,
        reference: reference || null,
        createdBy: req.user!.id,
      },
    });
    res.json(code);
  })
);

router.patch(
  "/invite-codes/:id",
  asyncHandler(async (req, res) => {
    const { id } = idParamsSchema.parse(req.params);
    const { isActive } = updateInviteCodeSchema.parse(req.body);
    const code = await prisma.inviteCode.update({
      where: { id },
      data: { isActive },
    });
    res.json(code);
  })
);

const INVITE_CODE_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

// Helper function to generate a random invite code using a CSPRNG
export function generateInviteCode(length = 8): string {
  let result = "";
  for (let i = 0; i < length; i++) {
    result += INVITE_CODE_CHARS.charAt(
      crypto.randomInt(INVITE_CODE_CHARS.length)
    );
  }
  return result;
}

export default router;
