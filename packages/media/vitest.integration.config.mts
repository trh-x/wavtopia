import { defineConfig } from "vitest/config";
import { nodeAliases } from "../../vitest.shared";
import { integrationEnv } from "../../test/integration/env";

export default defineConfig({
  resolve: { alias: nodeAliases },
  test: {
    name: "media:integration",
    environment: "node",
    include: ["test/**/*.int.test.ts"],
    env: integrationEnv,
    globalSetup: ["../../test/integration/global-setup.ts"],
    setupFiles: ["./test/support/setup.ts", "./test/integration/setup.ts"],
    fileParallelism: false,
    testTimeout: 20000,
    hookTimeout: 60000,
  },
});
