import { execFileSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// scripts/distribute-env.sh decides which variables each package's .env file
// gets by reading its src/config.ts. If it misses a variable, the deployed
// service silently runs without it (e.g. without JWT_SECRET).
const repoRoot = path.resolve(__dirname, "../../../..");
const CONFIG_FILES = [
  "packages/backend/src/config.ts",
  "packages/media/src/config.ts",
  "packages/core-storage/src/config.ts",
  "packages/core-storage/src/cli/config.ts",
];

const SOURCE_ENV = `# Database
DATABASE_URL=postgresql://db
REDIS_HOST=redis
BACKEND_SERVICE_PORT=3002
MEDIA_SERVICE_PORT=3001
MEDIA_SERVICE_URL=http://media:3001
MEDIA_SERVICE_TOKEN=media-secret
JWT_SECRET=jwt-secret
TRUST_PROXY=loopback
UPLOAD_DIR=/tmp/uploads
PUBLIC_URL=http://example.com
MILKYCLI_PATH=/usr/local/bin/milkycli
`;

function readVars(file: string) {
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => /^[A-Z_]+=/.test(line))
    .map((line) => line.split("=")[0]);
}

describe("scripts/distribute-env.sh", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "distribute-env-"));
    for (const file of CONFIG_FILES) {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.copyFileSync(path.join(repoRoot, file), path.join(dir, file));
    }
    distribute(".env.production");
  });

  function distribute(sourceName: string) {
    fs.writeFileSync(path.join(dir, sourceName), SOURCE_ENV);
    execFileSync("bash", [path.join(repoRoot, "scripts/distribute-env.sh"), sourceName], {
      cwd: dir,
      stdio: "pipe",
    });
  }

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("gives the backend every variable its config reads, plus core-storage's", () => {
    const vars = readVars(path.join(dir, "packages/backend/.env.production"));
    expect(vars).toEqual(
      expect.arrayContaining([
        "JWT_SECRET",
        "MEDIA_SERVICE_URL",
        "MEDIA_SERVICE_TOKEN",
        "TRUST_PROXY",
        "UPLOAD_DIR",
        "BACKEND_SERVICE_PORT",
        "PUBLIC_URL",
        "DATABASE_URL",
        "REDIS_HOST",
      ])
    );
    expect(vars).not.toContain("MILKYCLI_PATH");
  });

  it("gives the media service every variable its config reads, plus core-storage's", () => {
    const vars = readVars(path.join(dir, "packages/media/.env.production"));
    expect(vars).toEqual(
      expect.arrayContaining([
        "MEDIA_SERVICE_TOKEN",
        "MEDIA_SERVICE_PORT",
        "UPLOAD_DIR",
        "MILKYCLI_PATH",
        "DATABASE_URL",
      ])
    );
    expect(vars).not.toContain("JWT_SECRET");
  });

  // dotenv and the Prisma CLI load .env, so the local environment's package
  // copies must have that name for pnpm dev and the CLI tools to see them
  it("names the package copies of .env.local .env", () => {
    distribute(".env.local");
    for (const pkg of ["backend", "media", "core-storage"]) {
      expect(readVars(path.join(dir, `packages/${pkg}/.env`))).toContain("DATABASE_URL");
      expect(fs.existsSync(path.join(dir, `packages/${pkg}/.env.local`))).toBe(false);
    }
  });
});
