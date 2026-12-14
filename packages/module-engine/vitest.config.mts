import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "module-engine",
    environment: "node",
    include: ["test/**/*.test.ts"],
  },
});
