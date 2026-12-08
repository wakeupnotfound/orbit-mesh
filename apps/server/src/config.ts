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
  disabled: z.boolean().optional(),
  transport: z.enum(["auto", "acp", "dsh", "pty"]).optional(),
  ptyMode: z.enum(["one-shot", "persistent"]).optional(),
  promptArg: z.string().optional(),
  promptInput: z.enum(["arg", "stdin"]).optional(),
  idleSettleMs: z.number().int().positive().optional(),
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
  disabled: z.boolean().optional(),
});
export type SeatConfig = z.infer<typeof SeatConfigSchema>;

export const OrbitConfigSchema = z.object({
  server: z
    .object({
      host: z.string().default("127.0.0.1"),
      // 0 is allowed: means "random kernel-assigned port" (same as CLI --port 0).
      port: z.number().int().min(0).max(65535).default(53292),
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
  logging: z
    .object({
      level: z.enum(["debug", "info", "warn", "error"]).default("info"),
      maxFileBytes: z.number().int().positive().default(5 * 1024 * 1024),
      maxRotatedFiles: z.number().int().min(0).max(20).default(3),
      maxMemoryEntries: z.number().int().positive().default(2000),
    })
    .optional(),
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

export type ConfigSource = "explicit" | "cwd" | "home" | "default";

export interface ResolvedConfigPath {
  configPath?: string;
  source: ConfigSource;
  /** All candidate paths that were probed, in search order. */
  searchedPaths: string[];
}

/** F6: Resolve which config file would be used, without reading it. */
export function resolveConfigPath(explicitPath?: string): ResolvedConfigPath {
  const cwdCandidate = path.resolve("./orbit.config.json");
  const homeCandidate = path.join(homedir(), ".orbit", "config.json");
  const searchedPaths = explicitPath
    ? [path.resolve(explicitPath)]
    : [cwdCandidate, homeCandidate];

  if (explicitPath) {
    return { configPath: path.resolve(explicitPath), source: "explicit", searchedPaths };
  }
  if (existsSync(cwdCandidate)) {
    return { configPath: cwdCandidate, source: "cwd", searchedPaths };
  }
  if (existsSync(homeCandidate)) {
    return { configPath: homeCandidate, source: "home", searchedPaths };
  }
  return { source: "default", searchedPaths };
}

export interface LoadedConfig {
  config: OrbitConfig;
  source: ConfigSource;
  configPath?: string;
  searchedPaths: string[];
}

/** F6-P3-2: Format a zod validation error into readable per-field messages. */
export function formatZodError(err: unknown): string {
  if (err && typeof err === "object" && "issues" in err && Array.isArray((err as any).issues)) {
    const issues = (err as any).issues as Array<{ path: (string | number)[]; message: string; code?: string }>;
    const details = issues
      .map((iss) => {
        const field = iss.path.length > 0 ? iss.path.join(".") : "(root)";
        return `${field}: ${iss.message}`;
      })
      .join("; ");
    return `invalid config (${details})`;
  }
  return err instanceof Error ? err.message : String(err);
}

/** F6: loadConfig variant that reports where the config came from (or that it fell back to defaults). */
export function loadConfigDetailed(explicitPath?: string): LoadedConfig {
  const resolved = resolveConfigPath(explicitPath);

  if (resolved.configPath && existsSync(resolved.configPath)) {
    try {
      const raw = JSON.parse(readFileSync(resolved.configPath, "utf8"));
      const interpolated = interpolateConfig(raw);
      return {
        config: OrbitConfigSchema.parse(interpolated),
        source: resolved.source,
        configPath: resolved.configPath,
        searchedPaths: resolved.searchedPaths,
      };
    } catch (err: any) {
      console.warn(`[config] Failed to load config from ${resolved.configPath}: ${formatZodError(err)}, using defaults`);
    }
  }

  return {
    config: OrbitConfigSchema.parse({}),
    source: "default",
    searchedPaths: resolved.searchedPaths,
  };
}

export function loadConfig(explicitPath?: string): OrbitConfig {
  return loadConfigDetailed(explicitPath).config;
}
