import { User, Role, InviteCode, Prisma } from "@wavtopia/core-storage";
import { hashPassword, comparePassword } from "@wavtopia/core-storage";
import { prisma } from "../lib/prisma";
import jwt from "jsonwebtoken";
import { AppError } from "../middleware/errorHandler";
import { isEarlyAccessRequired } from "./featureFlags";
import { config } from "../config";
import { getDefaultFreeQuota } from "./settings";

interface UserSignupData {
  email: string;
  username: string;
  password: string;
  inviteCode?: string;
}

interface UserLoginData {
  email: string;
  password: string;
}

interface JWTPayload {
  userId: string;
  role: Role;
}

export async function signup(
  data: UserSignupData
): Promise<{ user: User; token: string }> {
  // Emails are case-insensitive, so store them normalised
  const email = data.email.trim().toLowerCase();

  const existingUser = await prisma.user.findFirst({
    where: {
      OR: [
        { email: { equals: email, mode: "insensitive" } },
        { username: data.username },
      ],
    },
  });

  if (existingUser) {
    throw new AppError(400, "Email or username already exists");
  }

  // Check if early access is required
  const earlyAccessRequired = await isEarlyAccessRequired();

  if (earlyAccessRequired && !data.inviteCode) {
    throw new AppError(400, "Invite code is required for registration");
  }

  const hashedPassword = await hashPassword(data.password);
  const freeQuotaSeconds = await getDefaultFreeQuota();

  let user: User;
  try {
    user = await prisma.$transaction(async (tx) => {
      let inviteCode: InviteCode | null = null;

      if (earlyAccessRequired) {
        inviteCode = await tx.inviteCode.findUnique({
          where: { code: data.inviteCode },
        });

        if (!inviteCode || !inviteCode.isActive) {
          throw new AppError(400, "Invalid invite code");
        }

        if (inviteCode.expiresAt && inviteCode.expiresAt < new Date()) {
          throw new AppError(400, "Invite code has expired");
        }

        // Claim a use of the invite code atomically, so concurrent signups
        // can't exceed maxUses. A maxUses of 0 means unlimited.
        const claimed = await tx.inviteCode.updateMany({
          where: {
            id: inviteCode.id,
            ...(inviteCode.maxUses > 0 && {
              usedCount: { lt: inviteCode.maxUses },
            }),
          },
          data: { usedCount: { increment: 1 } },
        });

        if (claimed.count === 0) {
          throw new AppError(400, "Invite code has reached maximum usage");
        }
      }

      return tx.user.create({
        data: {
          email,
          username: data.username,
          password: hashedPassword,
          freeQuotaSeconds,
          // If an invite code was provided and validated, link it to the user
          ...(inviteCode && { inviteCodeId: inviteCode.id }),
        },
      });
    });
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      // A concurrent signup claimed the email or username
      throw new AppError(400, "Email or username already exists");
    }
    console.error("Error creating user:", error);
    throw new AppError(500, "Failed to create user");
  }

  const token = generateToken(user);
  return { user, token };
}

export async function login(
  data: UserLoginData
): Promise<{ user: User; token: string }> {
  const user = await prisma.user.findFirst({
    where: { email: { equals: data.email.trim(), mode: "insensitive" } },
  });

  if (!user) {
    throw new AppError(401, "Invalid credentials");
  }

  const isValidPassword = await comparePassword(data.password, user.password);
  if (!isValidPassword) {
    throw new AppError(401, "Invalid credentials");
  }

  const token = generateToken(user);
  return { user, token };
}

export function generateToken(user: Pick<User, "id" | "role">): string {
  const payload: JWTPayload = {
    userId: user.id,
    role: user.role,
  };

  return jwt.sign(payload, config.server.jwtSecret, { expiresIn: "7d" });
}

export function verifyToken(token: string): JWTPayload {
  try {
    return jwt.verify(token, config.server.jwtSecret) as JWTPayload;
  } catch (error) {
    throw new AppError(401, "Invalid token");
  }
}

export async function getUserById(id: string): Promise<User | null> {
  return prisma.user.findUnique({
    where: { id },
  });
}
