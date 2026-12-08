import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { AgentAdapter } from "@orbit/adapter-sdk";
import { AcpAdapter } from "@orbit/adapter-acp";
import { DshAdapter } from "@orbit/adapter-dsh";
import { PtyAdapter } from "@orbit/adapter-pty";
import {
  getHarnessMeta,
  type HarnessKind,
  type HarnessTransport,
} from "@orbit/protocol";
import type { HarnessConfig } from "./config.js";

/**
 * Resolves a default HarnessConfig for any catalog harness when not explicitly configured in orbit.config.json.
 */
export function resolveDefaultHarnessConfig(harnessId: string): HarnessConfig {
  const meta = getHarnessMeta(harnessId);
  if (!meta) {
    return {
      command: harnessId,
      args: [],
      transport: "pty",
    };
  }
  return {
    command: meta.defaultCommand,
    args: [...meta.defaultArgs],
    ...(meta.defaultVersionCommand.length > 0
      ? { versionCommand: [...meta.defaultVersionCommand] }
      : {}),
    model: meta.defaultModel,
    transport: meta.defaultTransport,
  };
}

/**
 * Resolves the effective transport for a harness config ("acp" | "dsh" | "pty").
 */
export function resolveEffectiveTransport(
  harnessId: string,
  hConfig?: Pick<HarnessConfig, "transport">
): HarnessTransport {
  if (hConfig?.transport && hConfig.transport !== "auto") {
    return hConfig.transport;
  }
  const meta = getHarnessMeta(harnessId);
  if (meta) return meta.defaultTransport;
  if (harnessId === "dsh") return "dsh";
  if (harnessId === "pty") return "pty";
  return "acp";
}

/**
 * Instantiates the appropriate AgentAdapter (AcpAdapter, DshAdapter, or PtyAdapter) for a harness.
 */
export function createAdapterForHarness(
  harnessId: string,
  hConfig: HarnessConfig,
  opts: {
    resolvedEnv?: Record<string, string>;
    secrets?: string[];
  } = {}
): AgentAdapter {
  const transport = resolveEffectiveTransport(harnessId, hConfig);
  const meta = getHarnessMeta(harnessId);

  if (transport === "pty") {
    const effectiveArgs =
      hConfig.args && hConfig.args.length > 0
        ? hConfig.args
        : meta && hConfig.command === meta.defaultCommand
          ? [...meta.defaultArgs]
          : [];

    return new PtyAdapter({
      kind: harnessId as HarnessKind,
      command: hConfig.command,
      args: effectiveArgs,
      versionCommand:
        hConfig.versionCommand ??
        (meta && meta.defaultVersionCommand.length > 0
          ? [...meta.defaultVersionCommand]
          : undefined),
      env: opts.resolvedEnv,
      ptyMode: hConfig.ptyMode,
      promptArg: hConfig.promptArg,
      promptInput: hConfig.promptInput,
      idleSettleMs: hConfig.idleSettleMs,
      secrets: opts.secrets,
    });
  }

  if (transport === "dsh") {
    return new DshAdapter({
      binPath: hConfig.command,
      args: hConfig.args,
      env: opts.resolvedEnv,
    });
  }

  return new AcpAdapter({
    kind: harnessId as HarnessKind,
    command: hConfig.command,
    args: hConfig.args,
    env: opts.resolvedEnv,
  });
}

/**
 * Fast, non-blocking check to determine if a CLI binary exists on this machine.
 */
export function quickBinaryExists(cmd: string, timeoutMs = 1500): Promise<boolean> {
  const clean = cmd?.trim();
  if (!clean) return Promise.resolve(false);

  if (path.isAbsolute(clean)) {
    try {
      return Promise.resolve(fs.existsSync(clean));
    } catch {
      return Promise.resolve(false);
    }
  }

  return new Promise<boolean>((resolve) => {
    const isWin = process.platform === "win32";
    const checker = isWin ? "where" : "/bin/sh";
    const checkArgs = isWin
      ? [clean]
      : ["-c", `command -v -- "${clean.replace(/"/g, '\\"')}" >/dev/null 2>&1`];

    let settled = false;
    const child = spawn(checker, checkArgs, { stdio: "ignore" });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill("SIGTERM");
      } catch {}
      resolve(false);
    }, timeoutMs);
    timer.unref();

    child.once("error", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(false);
    });
    child.once("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(code === 0);
    });
  });
}
