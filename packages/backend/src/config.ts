import { z } from "zod";

// Trust proxies on loopback and private networks. The backend only listens on
// localhost in production, so requests only arrive through the local nginx,
// via Docker's bridge network (a private address).
const DEFAULT_TRUST_PROXY = "loopback, linklocal, uniquelocal";

export const ServerConfigSchema = z.object({
  port: z.number().int().positive().default(3002),
  jwtSecret: z.string().min(1).default("your-secret-key"),
  uploadDir: z.string().min(1).default("/tmp/uploads"),
  // Express "trust proxy" setting: which proxies may set X-Forwarded-For, so
  // that req.ip is the client's IP rather than the proxy's.
  trustProxy: z
    .union([z.boolean(), z.number().int().min(0), z.string().min(1)])
    .default(DEFAULT_TRUST_PROXY),
});

export const ServicesConfigSchema = z.object({
  mediaServiceUrl: z.string().url().default("http://localhost:3001"),
  // Shared secret sent to the media service with every request
  mediaServiceToken: z.string().min(1).optional(),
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

/**
 * Parses TRUST_PROXY: "true"/"false", a number of hops, or a comma-separated
 * list of addresses, subnets or names ("loopback", "uniquelocal", ...), as
 * accepted by Express.
 */
export function parseTrustProxy(
  value: string | undefined
): boolean | number | string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  return trimmed;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): SharedConfig {
  // Never fall back to a well-known JWT secret in production, as anyone could
  // forge tokens with it.
  if (env.NODE_ENV === "production" && !env.JWT_SECRET) {
    throw new Error("JWT_SECRET must be set in production");
  }
  // Without a token, anything that can reach the media service could queue
  // jobs or delete tracks.
  if (env.NODE_ENV === "production" && !env.MEDIA_SERVICE_TOKEN) {
    throw new Error("MEDIA_SERVICE_TOKEN must be set in production");
  }

  return SharedConfigSchema.parse({
    server: {
      port: env.BACKEND_SERVICE_PORT
        ? Number(env.BACKEND_SERVICE_PORT)
        : undefined,
      jwtSecret: env.JWT_SECRET || DEV_JWT_SECRET,
      uploadDir: env.UPLOAD_DIR || undefined,
      trustProxy: parseTrustProxy(env.TRUST_PROXY),
    },
    services: {
      mediaServiceUrl: env.MEDIA_SERVICE_URL || "http://localhost:3001",
      mediaServiceToken: env.MEDIA_SERVICE_TOKEN || undefined,
    },
    client: {
      publicUrl: env.PUBLIC_URL || "http://localhost:5173",
      storageUrlTransformEnabled: env.STORAGE_URL_TRANSFORM_ENABLED === "true",
    },
  });
}

export const config = loadConfig();
