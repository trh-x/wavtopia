import express from "express";
import cors from "cors";
import { errorHandler } from "./middleware/errorHandler";
import { authRoutes } from "./routes/auth";
import { trackRoutes } from "./routes/track";
import { tracksRoutes } from "./routes/tracks";
import adminRoutes from "./routes/admin";
import { notificationRoutes } from "./routes/notifications";
import licenseRoutes from "./routes/licenses";
import storageRoutes from "./routes/storage";
import { config } from "./config";

export interface AppOptions {
  // Express "trust proxy" setting, see ServerConfigSchema.trustProxy
  trustProxy?: boolean | number | string;
}

/**
 * Creates the Express application without starting a server or connecting to
 * external services, so it can be used directly in tests.
 */
export function createApp({
  trustProxy = config.server.trustProxy,
}: AppOptions = {}) {
  const app = express();

  // Use the client's IP from X-Forwarded-For when the request comes through a
  // trusted proxy. Anonymous play rate limits are per IP.
  app.set("trust proxy", trustProxy);

  // Middleware
  app.use(express.json({ limit: "1mb" })); // Default limit is sufficient for track metadata
  app.use(cors());

  // Health check endpoint
  app.get("/health", (_, res) => {
    res.json({ status: "ok" });
  });

  // API routes
  app.use("/api/auth", authRoutes);
  app.use("/api/track", trackRoutes);
  app.use("/api/tracks", tracksRoutes);
  app.use("/api/admin", adminRoutes);
  // TODO: notifications can go under /api/user
  app.use("/api/notifications", notificationRoutes);
  // TODO: licenses can go under /api/settings
  app.use("/api/licenses", licenseRoutes);
  app.use("/api/storage", storageRoutes);

  // Error handling
  app.use(errorHandler);

  return app;
}
