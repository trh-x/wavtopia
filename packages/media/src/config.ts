import { z } from "zod";

export const ServerConfigSchema = z.object({
  port: z.number().int().positive().default(3001),
  // Directory the backend stores uploads in. Local files referenced in
  // requests must be inside it.
  uploadDir: z.string().min(1).default("/tmp/uploads"),
  // Shared secret the backend must send with every request. Unset in
  // development, where requests aren't checked.
  serviceToken: z.string().min(1).optional(),
});

export const ToolsConfigSchema = z.object({
  milkyCliPath: z.string().default("/usr/local/bin/milkycli"),
  schismTrackerPath: z.string().default("/usr/local/bin/schismtracker"),
});

export const SharedConfigSchema = z.object({
  server: ServerConfigSchema,
  tools: ToolsConfigSchema,
});

export type ToolsConfig = z.infer<typeof ToolsConfigSchema>;
export type SharedConfig = z.infer<typeof SharedConfigSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): SharedConfig {
  // Without a token, anything that can reach the service could queue jobs or
  // delete tracks.
  if (env.NODE_ENV === "production" && !env.MEDIA_SERVICE_TOKEN) {
    throw new Error("MEDIA_SERVICE_TOKEN must be set in production");
  }

  return SharedConfigSchema.parse({
    server: {
      port: env.MEDIA_SERVICE_PORT ? Number(env.MEDIA_SERVICE_PORT) : undefined,
      uploadDir: env.UPLOAD_DIR || undefined,
      serviceToken: env.MEDIA_SERVICE_TOKEN || undefined,
    },
    tools: {
      milkyCliPath: env.MILKYCLI_PATH || undefined,
      schismTrackerPath: env.SCHISMTRACKER_PATH || undefined,
    },
  });
}

export const config = loadConfig();
