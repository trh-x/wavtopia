import { defineConfig } from "vitest/config";
import { nodeAliases } from "../../vitest.shared";

export default defineConfig({
  resolve: { alias: nodeAliases },
  test: {
    name: "core-storage",
    environment: "node",
    include: ["test/**/*.test.ts"],
    exclude: ["**/*.int.test.ts", "node_modules/**", "dist/**"],
  },
});
