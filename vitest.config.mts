import { defineConfig } from "vitest/config";

// Unit test projects. Integration tests (which need the services in
// docker-compose.test.yml) are run separately with `pnpm test:integration`.
export default defineConfig({
  test: {
    projects: [
      "packages/core-storage/vitest.config.mts",
      "packages/backend/vitest.config.mts",
      "packages/media/vitest.config.mts",
      "packages/module-engine/vitest.config.mts",
      "packages/frontend/vitest.config.ts",
    ],
    coverage: {
      provider: "v8",
      include: ["packages/*/src/**"],
      exclude: ["**/*.test.*", "**/test/**", "packages/*/src/cli/**"],
    },
  },
});
