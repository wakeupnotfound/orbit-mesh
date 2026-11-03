import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { HarnessKindSchema } from "@orbit/protocol";

export const HarnessConfigSchema = z.object({
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  versionCommand: z.array(z.string()).optional(),
  model: z.string().optional(),
  env: z.record(z.string(), z.string()).optional(),
});
export type HarnessConfig = z.infer<typeof HarnessConfigSchema>;

export const SeatConfigSchema = z.object({
  seatId: z.string().min(1),
  harness: HarnessKindSchema,
  cwd: z.string().min(1),
  role: z.enum(["lead", "worker"]).default("worker"),
  label: z.string().optional(),
  model: z.string().optional(),
  env: z.record(z.string(), z.string()).optional(),
});
export type SeatConfig = z.infer<typeof SeatConfigSchema>;

export const OrbitConfigSchema = z.object({
  server: z
    .object({
      host: z.string().default("127.0.0.1"),
      port: z.number().int().positive().default(53292),
      token: z.string().default("auto"),
    })
    .default({
      host: "127.0.0.1",
      port: 53292,
      token: "auto",
    }),
  harnesses: z.record(z.string(), HarnessConfigSchema).default({}),
  seats: z.array(SeatConfigSchema).default([]),
  dispatcher: z
    .object({
      globalConcurrency: z.number().int().positive().default(4),
      maxQueuePerSeat: z.number().int().positive().default(8),
    })
    .default({
      globalConcurrency: 4,
      maxQueuePerSeat: 8,
    }),
});
export type OrbitConfig = z.infer<typeof OrbitConfigSchema>;

function interpolateEnv(val: string): string {
  return val.replace(/\${([A-Za-z0-9_]+)(?::-([^}]*))?\}/g, (_, key, def) => {
    return process.env[key] !== undefined ? process.env[key]! : def !== undefined ? def : "";
  });
}

function interpolateConfig<T>(obj: T): T {
  if (typeof obj === "string") {
    return interpolateEnv(obj) as unknown as T;
  }
  if (Array.isArray(obj)) {
    return obj.map((item) => interpolateConfig(item)) as unknown as T;
  }
  if (obj && typeof obj === "object") {
    const res: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      res[k] = interpolateConfig(v);
    }
    return res as unknown as T;
  }
  return obj;
}

export function loadConfig(explicitPath?: string): OrbitConfig {
  let configPath: string | undefined;

  if (explicitPath) {
    configPath = path.resolve(explicitPath);
  } else if (existsSync(path.resolve("./orbit.config.json"))) {
    configPath = path.resolve("./orbit.config.json");
  } else if (existsSync(path.join(homedir(), ".orbit", "config.json"))) {
    configPath = path.join(homedir(), ".orbit", "config.json");
  }

  if (configPath && existsSync(configPath)) {
    try {
      const raw = JSON.parse(readFileSync(configPath, "utf8"));
      const interpolated = interpolateConfig(raw);
      return OrbitConfigSchema.parse(interpolated);
    } catch (err: any) {
      console.warn(`[config] Failed to load config from ${configPath}: ${err.message}, using defaults`);
    }
  }

  return OrbitConfigSchema.parse({});
}
