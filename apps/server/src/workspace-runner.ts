import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { redactSensitiveText } from "@orbit/protocol";

const MAX_COMMAND_LENGTH = 2000;
const DEFAULT_TIMEOUT_MS = 60_000;
const MIN_TIMEOUT_MS = 1_000;
const MAX_TIMEOUT_MS = 180_000;
const MAX_OUTPUT_BYTES = 256 * 1024;

export interface WorkspaceScriptPreset {
  id: string;
  label: string;
  command: string;
  source: "npm" | "cargo" | "python" | "make";
}

export interface WorkspaceExecResult {
  ok: boolean;
  command: string;
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  durationMs: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
}

const SCRIPT_PRIORITY = [
  "test",
  "typecheck",
  "check",
  "lint",
  "build",
  "dev",
  "start",
];

export function detectWorkspaceScripts(workspaceDir: string): WorkspaceScriptPreset[] {
  const presets: WorkspaceScriptPreset[] = [];
  const root = path.resolve(workspaceDir);

  const pkgPath = path.join(root, "package.json");
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
      if (pkg && typeof pkg.scripts === "object" && pkg.scripts !== null) {
        const names = Object.keys(pkg.scripts).filter(
          (k) => typeof pkg.scripts[k] === "string" && k.trim().length > 0
        );
        names.sort((a, b) => {
          const ia = SCRIPT_PRIORITY.indexOf(a);
          const ib = SCRIPT_PRIORITY.indexOf(b);
          if (ia !== -1 && ib !== -1) return ia - ib;
          if (ia !== -1) return -1;
          if (ib !== -1) return 1;
          return a.localeCompare(b);
        });
        for (const name of names.slice(0, 16)) {
          presets.push({
            id: `npm:${name}`,
            label: `npm run ${name}`,
            command: `npm run ${name}`,
            source: "npm",
          });
        }
      }
    } catch {
      // Ignore malformed package.json
    }
  }

  if (fs.existsSync(path.join(root, "Cargo.toml"))) {
    presets.push(
      { id: "cargo:check", label: "cargo check", command: "cargo check", source: "cargo" },
      { id: "cargo:test", label: "cargo test", command: "cargo test", source: "cargo" }
    );
  }

  if (fs.existsSync(path.join(root, "pyproject.toml"))) {
    presets.push({
      id: "python:pytest",
      label: "pytest",
      command: "pytest",
      source: "python",
    });
  }

  const makefilePath = path.join(root, "Makefile");
  if (fs.existsSync(makefilePath)) {
    try {
      const raw = fs.readFileSync(makefilePath, "utf8");
      const seen = new Set<string>();
      for (const line of raw.split(/\r?\n/)) {
        const match = line.match(/^([a-zA-Z0-9_-]+)\s*:/);
        if (!match?.[1]) continue;
        const target = match[1];
        if (target.startsWith(".") || seen.has(target)) continue;
        seen.add(target);
        presets.push({
          id: `make:${target}`,
          label: `make ${target}`,
          command: `make ${target}`,
          source: "make",
        });
        if (seen.size >= 8) break;
      }
    } catch {
      // Ignore unreadable Makefile
    }
  }

  return presets;
}

export async function execWorkspaceCommand(
  workspaceDir: string,
  command: string,
  opts?: { timeoutMs?: number; secrets?: string[] }
): Promise<WorkspaceExecResult> {
  const cleanCommand = typeof command === "string" ? command.trim() : "";
  if (!cleanCommand) {
    throw new Error("Command is required");
  }
  if (cleanCommand.length > MAX_COMMAND_LENGTH) {
    throw new Error(`Command exceeds maximum length of ${MAX_COMMAND_LENGTH} characters`);
  }

  const resolvedCwd = path.resolve(workspaceDir);
  if (!fs.existsSync(resolvedCwd)) {
    throw new Error("Workspace directory does not exist");
  }

  const rawTimeout = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const timeoutMs = Math.max(
    MIN_TIMEOUT_MS,
    Math.min(MAX_TIMEOUT_MS, Number.isFinite(rawTimeout) ? Math.floor(rawTimeout) : DEFAULT_TIMEOUT_MS)
  );

  const isWin = process.platform === "win32";
  const shellBin = isWin ? process.env.ComSpec || "cmd.exe" : "/bin/sh";
  const shellArgs = isWin ? ["/d", "/s", "/c", cleanCommand] : ["-lc", cleanCommand];

  const startedAt = Date.now();

  return await new Promise<WorkspaceExecResult>((resolve, reject) => {
    const child = spawn(shellBin, shellArgs, {
      cwd: resolvedCwd,
      detached: !isWin,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        CI: "true",
        GIT_PAGER: "cat",
        TERM: "dumb",
        FORCE_COLOR: "0",
      },
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let truncated = false;
    let timedOut = false;
    let settled = false;

    const killChildGroup = (signal: NodeJS.Signals) => {
      if (!child.pid) return;
      try {
        if (!isWin) {
          process.kill(-child.pid, signal);
        } else {
          child.kill(signal);
        }
      } catch {
        try {
          child.kill(signal);
        } catch {}
      }
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killChildGroup("SIGTERM");
      setTimeout(() => {
        if (!settled) killChildGroup("SIGKILL");
      }, 1500).unref();
    }, timeoutMs);
    timer.unref();

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdoutBytes >= MAX_OUTPUT_BYTES) {
        truncated = true;
        return;
      }
      const remaining = MAX_OUTPUT_BYTES - stdoutBytes;
      if (chunk.length > remaining) {
        stdoutChunks.push(chunk.subarray(0, remaining));
        stdoutBytes += remaining;
        truncated = true;
      } else {
        stdoutChunks.push(chunk);
        stdoutBytes += chunk.length;
      }
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderrBytes >= MAX_OUTPUT_BYTES) {
        truncated = true;
        return;
      }
      const remaining = MAX_OUTPUT_BYTES - stderrBytes;
      if (chunk.length > remaining) {
        stderrChunks.push(chunk.subarray(0, remaining));
        stderrBytes += remaining;
        truncated = true;
      } else {
        stderrChunks.push(chunk);
        stderrBytes += chunk.length;
      }
    });

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    child.on("close", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const rawStdout = Buffer.concat(stdoutChunks).toString("utf8");
      const rawStderr = Buffer.concat(stderrChunks).toString("utf8");
      const secrets = opts?.secrets ?? [];
      resolve({
        ok: code === 0 && !timedOut,
        command: cleanCommand,
        exitCode: code,
        signal: signal ?? null,
        timedOut,
        durationMs: Date.now() - startedAt,
        stdout: redactSensitiveText(rawStdout, { extraSecrets: secrets }),
        stderr: redactSensitiveText(rawStderr, { extraSecrets: secrets }),
        truncated,
      });
    });
  });
}
