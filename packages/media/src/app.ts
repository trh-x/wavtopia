import express from "express";
import { router as mediaRouter } from "./routes/media";
import { errorHandler } from "./middleware/errorHandler";
import { requireServiceToken } from "./middleware/serviceAuth";
import { config } from "./config";

export interface AppOptions {
  // Token the backend must send; see ServerConfigSchema.serviceToken
  serviceToken?: string;
}

/**
 * Creates the Express application without starting the server or scheduled
 * jobs, so it can be used directly in tests.
 */
export function createApp({
  serviceToken = config.server.serviceToken,
}: AppOptions = {}) {
  const app = express();

  // Middleware
  app.use(express.json());

  // Health check endpoint
  app.get("/health", (req, res) => {
    res.json({ status: "ok" });
  });

  // Routes
  app.use("/api/media", requireServiceToken(serviceToken), mediaRouter);

  // Error handling
  app.use(errorHandler);

  return app;
}
