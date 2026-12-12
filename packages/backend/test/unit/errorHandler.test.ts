import express from "express";
import multer from "multer";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { InvalidCursorError, Prisma } from "@wavtopia/core-storage";
import {
  AppError,
  asyncHandler,
  errorHandler,
  toHttpError,
} from "../../src/middleware/errorHandler";

function prismaError(code: string) {
  return new Prisma.PrismaClientKnownRequestError("db error", {
    code,
    clientVersion: "5.22.0",
  });
}

describe("toHttpError", () => {
  it.each([
    ["AppError", new AppError(418, "teapot"), 418, "teapot"],
    ["ZodError", new z.ZodError([]), 400, "Invalid request data"],
    ["InvalidCursorError", new InvalidCursorError(), 400, "Invalid cursor"],
    ["file too large", new multer.MulterError("LIMIT_FILE_SIZE"), 413, undefined],
    ["too many files", new multer.MulterError("LIMIT_UNEXPECTED_FILE"), 400, undefined],
    ["record not found", prismaError("P2025"), 404, "Not found"],
    ["unique constraint", prismaError("P2002"), 409, "Resource already exists"],
    ["foreign key", prismaError("P2003"), 400, "Referenced resource not found"],
  ])("maps %s", (_, error, statusCode, message) => {
    const result = toHttpError(error);
    expect(result?.statusCode).toBe(statusCode);
    if (message) expect(result?.message).toBe(message);
  });

  it("maps body parser errors", () => {
    const syntax = Object.assign(new SyntaxError("Unexpected token"), {
      status: 400,
    });
    const tooLarge = Object.assign(new Error("too large"), {
      type: "entity.too.large",
    });
    expect(toHttpError(syntax)?.statusCode).toBe(400);
    expect(toHttpError(tooLarge)?.statusCode).toBe(413);
  });

  it("returns undefined for unexpected errors", () => {
    expect(toHttpError(new Error("boom"))).toBeUndefined();
    expect(toHttpError(prismaError("P1001"))).toBeUndefined();
    expect(toHttpError(new SyntaxError("not from the body parser"))).toBeUndefined();
  });
});

describe("errorHandler", () => {
  function appThatThrows(error: unknown) {
    const app = express();
    app.get(
      "/",
      asyncHandler(async () => {
        throw error;
      })
    );
    app.use(errorHandler);
    return app;
  }

  it("sends a JSON error for known errors", async () => {
    const res = await request(appThatThrows(new AppError(404, "Nope"))).get("/");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ status: "error", message: "Nope" });
  });

  it("hides the details of unexpected errors", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await request(appThatThrows(new Error("secret details"))).get("/");
    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      status: "error",
      message: "Internal server error",
    });
  });

  it("delegates to Express when the response has already started", () => {
    const next = vi.fn();
    const res = { headersSent: true, status: vi.fn() } as any;
    const error = new Error("mid-stream");
    errorHandler(error, {} as any, res, next);
    expect(next).toHaveBeenCalledWith(error);
    expect(res.status).not.toHaveBeenCalled();
  });
});

describe("asyncHandler", () => {
  it("passes rejected promises to next", async () => {
    const error = new Error("async failure");
    const next = vi.fn();
    asyncHandler(async () => {
      throw error;
    })({} as any, {} as any, next);
    await vi.waitFor(() => expect(next).toHaveBeenCalledWith(error));
  });
});
