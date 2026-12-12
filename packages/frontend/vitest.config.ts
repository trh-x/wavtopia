import { defineConfig, mergeConfig } from "vitest/config";
import viteConfig from "./vite.config";

export default defineConfig((env) =>
  mergeConfig(viteConfig(env), {
    test: {
      name: "frontend",
      environment: "jsdom",
      include: ["src/**/*.test.{ts,tsx}"],
      setupFiles: ["./src/test/setup.ts"],
      restoreMocks: true,
      // Run in a timezone behind UTC, where local-time handling of UTC dates
      // shows the previous day
      env: { TZ: "America/New_York" },
    },
  })
);
