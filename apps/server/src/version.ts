import { spawn } from "node:child_process";
import {
  HARNESS_CATALOG,
  type HarnessCategory,
  type HarnessTransport,
} from "@orbit/protocol";
import type { OrbitConfig } from "./config.js";
import type { SeatRegistry } from "@orbit/orchestrator";

export interface HarnessView {
  id: string;
  name: string;
  category?: HarnessCategory;
  transport?: HarnessTransport;
  configured: boolean;
  disabled?: boolean;
  status: "ok" | "missing" | "error";
  cliVersion?: string;
  adapterName?: string;
  adapterVersion?: string;
  checkedAt: string;
  installCommand?: string;
  error?: string;
}

export interface KnownHarnessMeta {
  id: string;
  name: string;
  category: HarnessCategory;
  transport: HarnessTransport;
  defaultModel: string;
  defaultVersionCommand: string[];
  installCommand: string;
}

export const KNOWN_HARNESSES: KnownHarnessMeta[] = HARNESS_CATALOG.map((entry) => ({
  id: entry.id,
  name: entry.name,
  category: entry.category,
  transport: entry.defaultTransport,
  defaultModel: entry.defaultModel,
  defaultVersionCommand: [...entry.defaultVersionCommand],
  installCommand: entry.installCommand,
}));

/**
 * Semver regex supporting pre-releases like 0.2.1-rc.5 or 2.1.309-beta.1
 */
export const VERSION_REGEX = /\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/;

/**
 * Pure parsing function: extracts semver from command output.
 * Rule 1: Takes the last non-empty line of output to skip noise/warnings.
 * Rule 2: Extracts full semver including pre-release tag.
 */
export function parseVersionFromOutput(output: string): string | null {
  const lines = output
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length === 0) return null;
  const lastLine = lines[lines.length - 1]!;

  const match = lastLine.match(VERSION_REGEX);
  return match ? match[0] : null;
}

export interface ProbeResult {
  status: "ok" | "missing" | "error";
  cliVersion?: string;
  error?: string;
}

/**
 * Probe a harness CLI version with timeout. Never throws.
 */
export function probeCliVersion(
  cmd: string[],
  timeoutMs = 5000,
  env?: Record<string, string>
): Promise<ProbeResult> {
  if (!cmd || cmd.length === 0) {
    return Promise.resolve({
      status: "missing",
      error: "No version command specified",
    });
  }

  const [bin, ...args] = cmd;

  return new Promise<ProbeResult>((resolve) => {
    let stdout = "";
    let stderr = "";
    let isSettled = false;
    let timer: NodeJS.Timeout | undefined;

    const child = spawn(bin!, args, {
      stdio: ["ignore", "pipe", "pipe"],
      env: env ? { ...process.env, ...env } : process.env,
    });

    const finish = (result: ProbeResult) => {
      if (isSettled) return;
      isSettled = true;
      if (timer) clearTimeout(timer);
      try {
        child.kill("SIGTERM");
      } catch {}
      resolve(result);
    };

    timer = setTimeout(() => {
      finish({
        status: "error",
        error: `Version probe timed out (>${timeoutMs}ms)`,
      });
    }, timeoutMs);

    child.stdout?.on("data", (d: Buffer) => {
      stdout += d.toString("utf8");
    });

    child.stderr?.on("data", (d: Buffer) => {
      stderr += d.toString("utf8");
    });

    child.on("error", (err: any) => {
      if (err.code === "ENOENT") {
        finish({
          status: "missing",
          error: `Command not found: ${bin}`,
        });
      } else {
        finish({
          status: "error",
          error: err.message,
        });
      }
    });

    child.on("close", (code) => {
      const combined = stdout.trim() ? stdout : stderr;
      const parsed = parseVersionFromOutput(combined);

      if (parsed) {
        finish({
          status: "ok",
          cliVersion: parsed,
        });
      } else if (code !== 0) {
        finish({
          status: "missing",
          error: combined.trim() || `Process exited with code ${code}`,
        });
      } else {
        finish({
          status: "error",
          error: combined.trim() || "Could not parse version from output",
        });
      }
    });
  });
}

export class HarnessVersionService {
  private cache: {
    views: HarnessView[];
    expiresAt: number;
  } | null = null;

  private isProbing = false;
  private pendingPromise: Promise<HarnessView[]> | null = null;

  async getHarnessViews(
    config: OrbitConfig,
    registry: SeatRegistry,
    forceRefresh = false
  ): Promise<HarnessView[]> {
    const now = Date.now();
    if (!forceRefresh && this.cache && now < this.cache.expiresAt) {
      return this.cache.views;
    }

    if (this.isProbing && this.pendingPromise) {
      return this.pendingPromise;
    }

    this.isProbing = true;
    this.pendingPromise = this.probeAll(config, registry)
      .then((views) => {
        this.cache = {
          views,
          expiresAt: Date.now() + 10 * 60 * 1000, // 10 minutes cache
        };
        this.isProbing = false;
        this.pendingPromise = null;
        return views;
      })
      .catch((err) => {
        this.isProbing = false;
        this.pendingPromise = null;
        throw err;
      });

    return this.pendingPromise;
  }

  /** Update cached views' configured/disabled flags after runtime config changes without re-probing. */
  syncConfigState(config: OrbitConfig): void {
    if (!this.cache) return;
    for (const view of this.cache.views) {
      const harnessCfg = config.harnesses[view.id];
      view.configured = Boolean(harnessCfg);
      view.disabled = harnessCfg?.disabled ? true : undefined;
    }
  }

  private async probeAll(
    config: OrbitConfig,
    registry: SeatRegistry
  ): Promise<HarnessView[]> {
    const seats = registry.list();
    const checkedAt = new Date().toISOString();

    const tasks = KNOWN_HARNESSES.map(async (meta): Promise<HarnessView> => {
      const harnessCfg = config.harnesses[meta.id];
      const isConfigured = Boolean(harnessCfg);

      // Find if any registered seat has adapter info
      const matchingSeat = seats.find((s) => s.harness === meta.id);
      const adapterName = matchingSeat?.handle?.agentInfo?.name;
      const adapterVersion = matchingSeat?.handle?.agentInfo?.version;

      const versionCmd =
        harnessCfg?.versionCommand || meta.defaultVersionCommand;

      const effectiveTransport: HarnessTransport =
        harnessCfg?.transport && harnessCfg.transport !== "auto"
          ? harnessCfg.transport
          : meta.transport;

      if (meta.id === "pty" && (!versionCmd || versionCmd.length === 0)) {
        return {
          id: meta.id,
          name: meta.name,
          category: meta.category,
          transport: effectiveTransport,
          configured: isConfigured,
          disabled: harnessCfg?.disabled ? true : undefined,
          status: "ok",
          cliVersion: "builtin",
          adapterName,
          adapterVersion,
          checkedAt,
          installCommand: meta.installCommand,
        };
      }

      const probe = await probeCliVersion(
        versionCmd,
        5000,
        harnessCfg?.env
      );

      return {
        id: meta.id,
        name: meta.name,
        category: meta.category,
        transport: effectiveTransport,
        configured: isConfigured,
        disabled: harnessCfg?.disabled ? true : undefined,
        status: probe.status,
        cliVersion: probe.cliVersion,
        adapterName,
        adapterVersion,
        checkedAt,
        installCommand: meta.installCommand,
        error: probe.error,
      };
    });

    return Promise.all(tasks);
  }
}
