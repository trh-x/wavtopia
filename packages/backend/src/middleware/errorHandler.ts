import { Request, Response, NextFunction, RequestHandler } from "express";
import multer from "multer";
import { z } from "zod";
import { InvalidCursorError, Prisma } from "@wavtopia/core-storage";

export class AppError extends Error {
  constructor(public statusCode: number, message: string) {
    super(message);
    this.name = "AppError";
  }
}

/**
 * Wraps an async route handler so that rejected promises are passed to
 * `next()` (Express 4 does not do this itself, which would otherwise leave the
 * request hanging and cause an unhandled rejection).
 */
export function asyncHandler<
  P = any,
  ResBody = any,
  ReqBody = any,
  ReqQuery = any
>(
  handler: (
    req: Request<P, ResBody, ReqBody, ReqQuery>,
    res: Response<ResBody>,
    next: NextFunction
  ) => Promise<unknown>
): RequestHandler<P, ResBody, ReqBody, ReqQuery> {
  return (req, res, next) => {
    handler(req, res, next).catch(next);
  };
}

const MULTER_ERROR_STATUS: Partial<Record<multer.ErrorCode, number>> = {
  LIMIT_FILE_SIZE: 413,
};

/**
 * Maps known error types to an HTTP status and a client-safe message.
 * Returns undefined for unexpected errors, which become a 500.
 */
export function toHttpError(
  err: unknown
): { statusCode: number; message: string } | undefined {
  if (err instanceof AppError) {
    return { statusCode: err.statusCode, message: err.message };
  }

  if (err instanceof z.ZodError) {
    return { statusCode: 400, message: "Invalid request data" };
  }

  if (err instanceof InvalidCursorError) {
    return { statusCode: 400, message: "Invalid cursor" };
  }

  if (err instanceof multer.MulterError) {
    return {
      statusCode: MULTER_ERROR_STATUS[err.code] ?? 400,
      message: err.message,
    };
  }

  // Malformed JSON body from express.json()
  if (
    err instanceof SyntaxError &&
    (err as SyntaxError & { status?: number }).status === 400
  ) {
    return { statusCode: 400, message: "Malformed JSON in request body" };
  }

  // Payload too large from express.json()
  if (
    typeof err === "object" &&
    err !== null &&
    (err as { type?: string }).type === "entity.too.large"
  ) {
    return { statusCode: 413, message: "Request body too large" };
  }

  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    switch (err.code) {
      case "P2025": // Record to update/delete not found
        return { statusCode: 404, message: "Not found" };
      case "P2002": // Unique constraint failed
        return { statusCode: 409, message: "Resource already exists" };
      case "P2003": // Foreign key constraint failed
        return { statusCode: 400, message: "Referenced resource not found" };
    }
  }

  return undefined;
}

export function errorHandler(
  err: Error,
  req: Request,
  res: Response,
  next: NextFunction
) {
  // If the response has already started (e.g. while streaming a file) we
  // can't send an error response, so delegate to Express' default handler
  // which closes the connection.
  if (res.headersSent) {
    return next(err);
  }

  const httpError = toHttpError(err);
  if (httpError) {
    return res.status(httpError.statusCode).json({
      status: "error",
      message: httpError.message,
    });
  }

  console.error("Unhandled error:", err);
  return res.status(500).json({
    status: "error",
    message: "Internal server error",
  });
}
