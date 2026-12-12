import express from "express";
import { router as mediaRouter } from "./routes/media";
import { errorHandler } from "./middleware/errorHandler";

/**
 * Creates the Express application without starting the server or scheduled
 * jobs, so it can be used directly in tests.
 */
export function createApp() {
  const app = express();

  // Middleware
  app.use(express.json());

  // Health check endpoint
  app.get("/health", (req, res) => {
    res.json({ status: "ok" });
  });

  // Routes
  app.use("/api/media", mediaRouter);

  // Error handling
  app.use(errorHandler);

  return app;
}
