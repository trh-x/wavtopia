import { Request, Response, NextFunction } from "express";
import { Role, User } from "@wavtopia/core-storage";
import { verifyToken, getUserById } from "../services/auth";
import { AppError } from "./errorHandler";

export type RequestUser = Omit<User, "password">;

declare global {
  namespace Express {
    interface Request {
      user?: RequestUser;
    }
  }
}

/**
 * Strips sensitive fields (the password hash) from a user record before it is
 * attached to the request.
 */
export function toRequestUser(user: User): RequestUser {
  const { password, ...rest } = user;
  return rest;
}

function getBearerToken(req: Request): string | undefined {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith("Bearer ")) {
    return undefined;
  }
  return authHeader.slice("Bearer ".length).trim() || undefined;
}

async function resolveUser(token: string): Promise<RequestUser> {
  const payload = verifyToken(token);

  const user = await getUserById(payload.userId);
  if (!user) {
    throw new AppError(401, "User not found");
  }

  return toRequestUser(user);
}

export async function authenticate(
  req: Request,
  res: Response,
  next: NextFunction
) {
  try {
    const token = getBearerToken(req);
    if (!token) {
      throw new AppError(401, "No token provided");
    }

    req.user = await resolveUser(token);

    next();
  } catch (error) {
    next(error);
  }
}

/**
 * Attaches the user to the request if a valid token is provided, but allows
 * anonymous requests. An invalid or expired token is treated as anonymous.
 */
export async function optionalAuthenticate(
  req: Request,
  res: Response,
  next: NextFunction
) {
  const token = getBearerToken(req);
  if (!token) {
    return next();
  }

  try {
    req.user = await resolveUser(token);
    next();
  } catch (error) {
    if (error instanceof AppError && error.statusCode === 401) {
      return next();
    }
    next(error);
  }
}

export function requireRole(role: Role) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      return next(new AppError(401, "Authentication required"));
    }

    if (req.user.role !== role && req.user.role !== Role.ADMIN) {
      return next(new AppError(403, "Insufficient permissions"));
    }

    next();
  };
}
