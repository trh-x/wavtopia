import crypto from "crypto";
import { Request, Response, NextFunction } from "express";
import { AppError } from "./errorHandler";

function digest(value: string) {
  return crypto.createHash("sha256").update(value).digest();
}

/**
 * Requires `Authorization: Bearer <token>` on every request. The tokens are
 * compared in constant time (hashing first, so their lengths don't leak).
 * With no token configured (development), requests aren't checked.
 */
export function requireServiceToken(token: string | undefined) {
  const expected = token ? digest(token) : undefined;

  return (req: Request, _res: Response, next: NextFunction) => {
    if (!expected) {
      return next();
    }

    const match = /^Bearer (.+)$/.exec(req.get("authorization") ?? "");
    if (!match || !crypto.timingSafeEqual(digest(match[1]), expected)) {
      return next(new AppError(401, "Invalid service token"));
    }
    next();
  };
}
