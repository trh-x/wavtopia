import { defineConfig } from "vitest/config";
import { nodeAliases } from "../../vitest.shared";

export default defineConfig({
  resolve: { alias: nodeAliases },
  test: {
    name: "backend",
    environment: "node",
    include: ["test/**/*.test.ts"],
    exclude: ["test/**/*.int.test.ts", "node_modules/**", "dist/**"],
    env: {
      NODE_ENV: "test",
      JWT_SECRET: "unit-test-secret",
    },
  },
});
