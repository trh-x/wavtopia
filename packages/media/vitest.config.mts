import { defineConfig } from "vitest/config";
import { nodeAliases } from "../../vitest.shared";

export default defineConfig({
  resolve: { alias: nodeAliases },
  test: {
    name: "media",
    environment: "node",
    include: ["test/**/*.test.ts"],
    exclude: ["test/**/*.int.test.ts", "node_modules/**", "dist/**"],
    setupFiles: ["./test/support/setup.ts"],
    env: {
      NODE_ENV: "test",
      UPLOAD_DIR: "/tmp/wavtopia-media-test-uploads",
    },
  },
});
