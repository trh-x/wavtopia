import os from "os";
import path from "path";

/**
 * Environment for the integration tests. These match docker-compose.test.yml
 * and can be overridden (e.g. in CI) by setting the variables beforehand.
 */
export const integrationEnv: Record<string, string> = {
  NODE_ENV: "test",
  DATABASE_URL:
    process.env.TEST_DATABASE_URL ??
    "postgresql://wavtopia:wavtopia@localhost:5433/wavtopia_test",
  REDIS_HOST: process.env.TEST_REDIS_HOST ?? "localhost",
  REDIS_PORT: process.env.TEST_REDIS_PORT ?? "6380",
  REDIS_USERNAME: "",
  REDIS_PASSWORD: "",
  JWT_SECRET: "integration-test-secret",
  MEDIA_SERVICE_URL: "http://media.test",
  UPLOAD_DIR: path.join(os.tmpdir(), "wavtopia-test-uploads"),
};
