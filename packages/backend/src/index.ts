import "dotenv/config";
import { prismaService } from "./lib/prisma";
import { initializeStorage } from "./services/storage";
import { config } from "./config";
import { createApp } from "./app";

const app = createApp();

let server: ReturnType<typeof app.listen>;

async function shutdown() {
  console.log("Shutting down backend service...");

  try {
    // Close server first to stop accepting new requests
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) reject(err);
          else resolve();
        });
      });
      console.log("Server closed");
    }

    // Disconnect from database
    await prismaService.disconnect();
    console.log("Database disconnected");

    process.exit(0);
  } catch (error) {
    console.error("Error during shutdown:", error);
    process.exit(1);
  }
}

// Handle shutdown signals
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

async function main() {
  try {
    // Initialize storage
    await initializeStorage();
    console.log("Storage initialized");

    // Connect to database
    await prismaService.connect();
    console.log("Connected to database");

    server = app.listen(config.server.port, () => {
      console.log(`Server running at http://localhost:${config.server.port}`);
    });

    // Set timeout to 5 minutes
    server.timeout = 300000;
  } catch (error) {
    console.error("Failed to start server:", error);
    process.exit(1);
  }
}

main().catch(console.error);

export { app };
