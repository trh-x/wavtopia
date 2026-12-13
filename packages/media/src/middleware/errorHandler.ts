import { Request, Response, NextFunction } from "express";
import { z } from "zod";

export class AppError extends Error {
  constructor(public statusCode: number, message: string) {
    super(message);
    this.name = "AppError";
  }
}

export const errorHandler = (
  err: Error,
  req: Request,
  res: Response,
  next: NextFunction
) => {
  if (res.headersSent) {
    return next(err);
  }

  if (err instanceof AppError) {
    return res.status(err.statusCode).json({
      status: "error",
      message: err.message,
    });
  }

  if (err instanceof z.ZodError) {
    return res.status(400).json({
      status: "error",
      message: "Invalid request data",
      issues: err.issues,
    });
  }

  // Malformed JSON body from express.json()
  if (
    err instanceof SyntaxError &&
    (err as SyntaxError & { status?: number }).status === 400
  ) {
    return res.status(400).json({
      status: "error",
      message: "Malformed JSON in request body",
    });
  }

  console.error("Unexpected error:", err);
  return res.status(500).json({
    status: "error",
    message: "Internal server error",
  });
};
