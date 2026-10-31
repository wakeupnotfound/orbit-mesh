import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { HarnessKindSchema } from "@orbit/protocol";

export const HarnessConfigSchema = z.object({
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  env: z.record(z.string(), z.string()).optional(),
});
export type HarnessConfig = z.infer<typeof HarnessConfigSchema>;

export const SeatConfigSchema = z.object({
  seatId: z.string().min(1),
  harness: HarnessKindSchema,
  cwd: z.string().min(1),
  role: z.enum(["lead", "worker"]).default("worker"),
  label: z.string().optional(),
  env: z.record(z.string(), z.string()).optional(),
});
export type SeatConfig = z.infer<typeof SeatConfigSchema>;

export const OrbitConfigSchema = z.object({
  server: z
    .object({
      host: z.string().default("127.0.0.1"),
      port: z.number().int().positive().default(53290),
      token: z.string().default("auto"),
    })
    .default({
      host: "127.0.0.1",
      port: 53290,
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
      return OrbitConfigSchema.parse(raw);
    } catch (err: any) {
      console.warn(`[config] Failed to load config from ${configPath}: ${err.message}, using defaults`);
    }
  }

  return OrbitConfigSchema.parse({});
}
