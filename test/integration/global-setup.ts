import { execFileSync } from "child_process";
import path from "path";
import { integrationEnv } from "./env";

const coreStorageDir = path.resolve(__dirname, "../../packages/core-storage");

/**
 * Resets the integration test database and applies all migrations once per
 * test run. Individual tests reset the data with `resetDatabase()`.
 */
export default function setup() {
  const env = { ...process.env, ...integrationEnv };

  if (!/localhost|127\.0\.0\.1|postgres-test|_test/.test(env.DATABASE_URL!)) {
    throw new Error(
      `Refusing to reset a database that doesn't look like a test database: ${env.DATABASE_URL}`
    );
  }

  execFileSync(
    "pnpm",
    ["exec", "prisma", "migrate", "reset", "--force", "--skip-seed", "--skip-generate"],
    { cwd: coreStorageDir, env, stdio: "pipe" }
  );
}
