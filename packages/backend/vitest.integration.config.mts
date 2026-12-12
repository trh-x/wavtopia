import { defineConfig } from "vitest/config";
import { nodeAliases } from "../../vitest.shared";
import { integrationEnv } from "../../test/integration/env";

export default defineConfig({
  resolve: { alias: nodeAliases },
  test: {
    name: "backend:integration",
    environment: "node",
    include: ["test/**/*.int.test.ts"],
    env: integrationEnv,
    globalSetup: ["../../test/integration/global-setup.ts"],
    setupFiles: ["./test/integration/setup.ts"],
    // Tests share one database, so run files one at a time
    fileParallelism: false,
    testTimeout: 20000,
    hookTimeout: 60000,
  },
});
