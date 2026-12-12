import { z } from "zod";

export const ServerConfigSchema = z.object({
  port: z.number().int().positive().default(3002),
  jwtSecret: z.string().min(1).default("your-secret-key"),
  uploadDir: z.string().min(1).default("/tmp/uploads"),
});

export const ServicesConfigSchema = z.object({
  mediaServiceUrl: z.string().url().default("http://localhost:3001"),
});

export const ClientConfigSchema = z.object({
  publicUrl: z.string().url().default("http://localhost:5173"),
  storageUrlTransformEnabled: z.boolean().default(false),
});

export const SharedConfigSchema = z.object({
  server: ServerConfigSchema,
  services: ServicesConfigSchema,
  client: ClientConfigSchema,
});

export type ServerConfig = z.infer<typeof ServerConfigSchema>;
export type ServicesConfig = z.infer<typeof ServicesConfigSchema>;
export type SharedConfig = z.infer<typeof SharedConfigSchema>;

const DEV_JWT_SECRET = "your-secret-key";

export function loadConfig(env: NodeJS.ProcessEnv = process.env): SharedConfig {
  // Never fall back to a well-known JWT secret in production, as anyone could
  // forge tokens with it.
  if (env.NODE_ENV === "production" && !env.JWT_SECRET) {
    throw new Error("JWT_SECRET must be set in production");
  }

  return SharedConfigSchema.parse({
    server: {
      port: env.BACKEND_SERVICE_PORT
        ? Number(env.BACKEND_SERVICE_PORT)
        : undefined,
      jwtSecret: env.JWT_SECRET || DEV_JWT_SECRET,
      uploadDir: env.UPLOAD_DIR || undefined,
    },
    services: {
      mediaServiceUrl: env.MEDIA_SERVICE_URL || "http://localhost:3001",
    },
    client: {
      publicUrl: env.PUBLIC_URL || "http://localhost:5173",
      storageUrlTransformEnabled: env.STORAGE_URL_TRANSFORM_ENABLED === "true",
    },
  });
}

export const config = loadConfig();
