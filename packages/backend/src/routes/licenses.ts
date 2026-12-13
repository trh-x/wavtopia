import { Router } from "express";
import { prisma } from "../lib/prisma";
import { authenticate } from "../middleware/auth";
import { LicenseType } from "@wavtopia/core-storage";
import { z } from "zod";
import { AppError, asyncHandler } from "../middleware/errorHandler";

const router = Router();

// Licenses are sorted in this order (lower first)
export const TYPE_ORDER: Record<LicenseType, number> = {
  [LicenseType.CC_BY_NC_SA]: 1,
  [LicenseType.CC_BY_SA]: 2,
  [LicenseType.CC_BY_NC]: 3,
  [LicenseType.CC_BY]: 4,
  [LicenseType.CC_BY_ND]: 7,
  [LicenseType.CC_BY_NC_ND]: 8,
  [LicenseType.ALL_RIGHTS_RESERVED]: 5,
  [LicenseType.CUSTOM]: 6,
};

/**
 * Get all enabled licenses
 * GET /licenses
 *
 * Orders licenses to encourage collaborative sharing:
 * 1. CC BY-NC-SA (recommended for most users)
 * 2. CC BY-SA (for those okay with commercial use)
 * 3. CC BY-NC (for non-commercial without share requirement)
 * 4. CC BY (most permissive)
 * 5. All Rights Reserved
 * 6. Custom
 * 7. CC BY-ND, 8. CC BY-NC-ND (no derivatives, so least collaborative)
 */
router.get(
  "/",
  authenticate,
  asyncHandler(async (req, res) => {
  // First get all enabled licenses
  const licenses = await prisma.license.findMany({
    where: {
      enabled: true,
    },
  });

  const sortedLicenses = licenses.sort(
    (a, b) => TYPE_ORDER[a.type] - TYPE_ORDER[b.type]
  );

  res.json(sortedLicenses);
  })
);

const getLicenseParams = z.object({
  id: z.string().uuid(),
});

router.get(
  "/:id",
  // TODO: authenticate track access?
  asyncHandler(async (req, res) => {
    const { id } = getLicenseParams.parse(req.params);

    const license = await prisma.license.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        type: true,
        description: true,
        usageDescription: true,
        allowsCommercialUse: true,
        allowsRemixing: true,
      },
    });

    if (!license) {
      throw new AppError(404, "License not found");
    }

    res.json(license);
  })
);

export default router;
