import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import type { WebSocket } from "ws";
import { HARNESS_CATALOG, redactSensitiveText } from "@orbit/protocol";
import type { SeatRegistry } from "@orbit/orchestrator";
import {
  PtyAdapter,
  PtyProcess,
  resolveExecutableInPath,
  resolveLoginShellPath,
} from "@orbit/adapter-pty";
import type { OrbitLogger } from "./logger.js";

const MAX_PTY_SESSIONS = 12;
const DEFAULT_CLI_PRESETS = ["claude", "codex", "gemini", "opencode", "aider", "qwen", "kimi"] as const;

export class PtyCommandNotFoundError extends Error {
  readonly statusCode = 400;
  readonly code = "COMMAND_NOT_FOUND";
  readonly command: string;
  readonly harnessId?: string;
  readonly installCommand?: string;

  constructor(command: string, harnessId?: string, installCommand?: string) {
    const hint = installCommand ? `（安装命令：${installCommand}）` : "";
    super(`未在本机 PATH 中找到命令 "${command}"${hint}`);
    this.name = "PtyCommandNotFoundError";
    this.command = command;
    this.harnessId = harnessId;
    this.installCommand = installCommand;
  }
}

export interface PtyCliPresetStatus {
  command: string;
  harnessId?: string;
  name: string;
  installed: boolean;
  resolvedPath?: string;
  installCommand?: string;
}

function findCatalogEntryForCliCommand(cmd: string) {
  const clean = cmd.trim();
  const base = path.basename(clean);
  return HARNESS_CATALOG.find(
    (entry) =>
      entry.defaultCommand === clean ||
      entry.defaultCommand === base ||
      entry.id === base ||
      entry.aliases.includes(base)
  );
}

/**
 * Inspects availability of popular interactive CLI agents on the host machine.
 */
export function getCliPresetStatuses(
  commands: readonly string[] = DEFAULT_CLI_PRESETS
): PtyCliPresetStatus[] {
  const pathStr = resolveLoginShellPath();
  return commands.map((command) => {
    const entry = findCatalogEntryForCliCommand(command);
    const resolvedPath = resolveExecutableInPath(command, pathStr);
    return {
      command,
      ...(entry ? { harnessId: entry.id, name: entry.name, installCommand: entry.installCommand } : { name: command }),
      installed: Boolean(resolvedPath),
      ...(resolvedPath ? { resolvedPath } : {}),
    };
  });
}

export interface PtySessionMeta {
  id: string;
  title: string;
  command: string;
  cwd: string;
  mode: "pty" | "pipe";
  alive: boolean;
  cols: number;
  rows: number;
  createdAt: string;
  kind: "shell" | "seat";
  seatId?: string;
  exitCode?: number | null;
}

interface StandalonePtyRecord {
  meta: PtySessionMeta;
  proc: PtyProcess;
}

export class PtySessionManager {
  private readonly sessions = new Map<string, StandalonePtyRecord>();
  private readonly orbitLogger?: OrbitLogger;

  constructor(orbitLogger?: OrbitLogger) {
    this.orbitLogger = orbitLogger;
  }

  createSession(opts: {
    cwd: string;
    command?: string;
    args?: string[];
    title?: string;
    cols?: number;
    rows?: number;
    env?: Record<string, string | undefined>;
    initialInput?: string;
  }): PtySessionMeta {
    // Prune exited sessions first if near limit
    if (this.sessions.size >= MAX_PTY_SESSIONS) {
      for (const [id, rec] of this.sessions.entries()) {
        if (!rec.meta.alive) {
          this.sessions.delete(id);
          if (this.sessions.size < MAX_PTY_SESSIONS) break;
        }
      }
    }
    if (this.sessions.size >= MAX_PTY_SESSIONS) {
      throw new Error(`Maximum concurrent PTY sessions (${MAX_PTY_SESSIONS}) reached`);
    }

    const resolvedCwd = path.resolve(opts.cwd);
    if (!fs.existsSync(resolvedCwd)) {
      throw new Error(`Working directory does not exist: ${resolvedCwd}`);
    }

    const mergedPath = opts.env?.PATH ?? resolveLoginShellPath();
    const explicitCmd = opts.command?.trim();
    const defaultShell =
      process.platform === "win32"
        ? process.env.ComSpec || "cmd.exe"
        : process.env.SHELL || "/bin/sh";

    let commandToSpawn = explicitCmd || defaultShell;
    const shortCmd = path.basename(commandToSpawn);

    if (explicitCmd) {
      const resolvedExec = resolveExecutableInPath(explicitCmd, mergedPath);
      if (!resolvedExec) {
        const entry = findCatalogEntryForCliCommand(explicitCmd);
        const err = new PtyCommandNotFoundError(
          explicitCmd,
          entry?.id,
          entry?.installCommand
        );
        this.orbitLogger?.warn("pty", err.message, {
          source: explicitCmd,
          meta: { harnessId: entry?.id, installCommand: entry?.installCommand },
        });
        throw err;
      }
      commandToSpawn = resolvedExec;
    }

    const args =
      opts.args ??
      (explicitCmd
        ? []
        : process.platform === "win32"
          ? []
          : ["-l"]);

    const proc = new PtyProcess({
      command: commandToSpawn,
      args,
      cwd: resolvedCwd,
      cols: opts.cols ?? 100,
      rows: opts.rows ?? 30,
      env: {
        ...opts.env,
        PATH: mergedPath,
      },
    });

    if (opts.initialInput) {
      const textToSend = opts.initialInput;
      setTimeout(() => {
        if (proc.alive) {
          proc.write(textToSend);
        }
      }, 250);
    }

    const id = `pty_${Date.now()}_${randomBytes(3).toString("hex")}`;
    const meta: PtySessionMeta = {
      id,
      title: opts.title?.trim() || shortCmd,
      command: [explicitCmd || commandToSpawn, ...args].join(" ").trim(),
      cwd: resolvedCwd,
      mode: proc.mode,
      alive: proc.alive,
      cols: proc.cols,
      rows: proc.rows,
      createdAt: new Date().toISOString(),
      kind: "shell",
      exitCode: proc.exitCode,
    };

    proc.onExit((exitCode) => {
      meta.alive = false;
      meta.exitCode = exitCode;
      this.orbitLogger?.log(exitCode === 0 ? "info" : "warn", "pty", `PTY exited: ${meta.title} (code=${exitCode ?? "?"})`, {
        source: id,
        meta: { exitCode, command: meta.command },
      });
    });

    this.sessions.set(id, { meta, proc });
    this.orbitLogger?.info("pty", `PTY started: ${meta.command}`, {
      source: id,
      meta: { mode: meta.mode, cwd: resolvedCwd },
    });
    return { ...meta };
  }

  getStandalone(id: string): StandalonePtyRecord | undefined {
    return this.sessions.get(id);
  }

  listSessions(registry?: SeatRegistry): PtySessionMeta[] {
    const out: PtySessionMeta[] = [];

    for (const rec of this.sessions.values()) {
      out.push({
        ...rec.meta,
        alive: rec.proc.alive,
        cols: rec.proc.cols,
        rows: rec.proc.rows,
        exitCode: rec.proc.exitCode,
      });
    }

    if (registry) {
      for (const seat of registry.list()) {
        const adapter = registry.getAdapter(seat.adapterId);
        if (adapter instanceof PtyAdapter) {
          const proc = adapter.getSeatPtyProcess(seat.seatId);
          out.push({
            id: `seat:${seat.seatId}`,
            title: `${seat.label || seat.seatId.split("/").pop() || seat.seatId} (Seat PTY)`,
            command: adapter.profile.command,
            cwd: seat.cwd ?? seat.handle.spec.cwd,
            mode: proc?.mode ?? "pty",
            alive: Boolean(proc?.alive),
            cols: proc?.cols ?? 100,
            rows: proc?.rows ?? 30,
            createdAt: seat.lastSeenAt,
            kind: "seat",
            seatId: seat.seatId,
            exitCode: proc?.exitCode ?? null,
          });
        }
      }
    }

    return out;
  }

  closeSession(id: string): boolean {
    const rec = this.sessions.get(id);
    if (!rec) return false;
    if (rec.proc.alive) {
      rec.proc.kill("SIGTERM");
    }
    this.sessions.delete(id);
    this.orbitLogger?.info("pty", `PTY session closed: ${rec.meta.title}`, {
      source: id,
    });
    return true;
  }

  disposeAll(): void {
    for (const rec of this.sessions.values()) {
      if (rec.proc.alive) {
        rec.proc.kill("SIGTERM");
      }
    }
    this.sessions.clear();
  }
}

export function setupPtyWebSocket(
  server: FastifyInstance,
  ctx: {
    token: string;
    ptyManager: PtySessionManager;
    registry: SeatRegistry;
    getSecrets?: () => string[];
  }
): void {
  server.get("/ws/pty", { websocket: true }, (socket: WebSocket, req) => {
    const query = (req.query || {}) as { t?: string; id?: string };
    const authHeader = req.headers["x-orbit-token"] || req.headers.authorization;
    const providedToken =
      query.t ||
      (typeof authHeader === "string"
        ? authHeader.replace(/^Bearer\s+/i, "")
        : undefined);

    if (providedToken !== ctx.token) {
      socket.close(4001, "Unauthorized");
      return;
    }

    const ptyId = query.id?.trim();
    if (!ptyId) {
      socket.close(4000, "Missing id query parameter");
      return;
    }

    const sendJson = (payload: Record<string, unknown>) => {
      if (socket.readyState !== socket.OPEN) return;
      try {
        socket.send(JSON.stringify(payload));
      } catch {}
    };

    const redactOut = (text: string) => {
      const secrets = ctx.getSecrets?.();
      if (!secrets || secrets.length === 0) return text;
      return redactSensitiveText(text, {
        extraSecrets: secrets,
        redactPaths: false,
      });
    };

    // Case 1: Attach to a PtyAdapter-backed Seat
    if (ptyId.startsWith("seat:")) {
      const seatId = ptyId.slice("seat:".length);
      const seat = ctx.registry.get(seatId);
      const adapter = seat ? ctx.registry.getAdapter(seat.adapterId) : undefined;
      if (!seat || !(adapter instanceof PtyAdapter)) {
        sendJson({ type: "error", error: `PTY seat not found: ${seatId}` });
        socket.close(4004, "PTY seat not found");
        return;
      }

      const proc = adapter.getSeatPtyProcess(seatId);
      const sessionMeta: PtySessionMeta = {
        id: ptyId,
        title: `${seat.label || seatId} (Seat PTY)`,
        command: adapter.profile.command,
        cwd: seat.cwd ?? seat.handle.spec.cwd,
        mode: proc?.mode ?? "pty",
        alive: Boolean(proc?.alive),
        cols: proc?.cols ?? 100,
        rows: proc?.rows ?? 30,
        createdAt: seat.lastSeenAt,
        kind: "seat",
        seatId,
        exitCode: proc?.exitCode ?? null,
      };

      sendJson({ type: "ready", session: sessionMeta });
      const scrollback = adapter.getSeatScrollback(seatId);
      if (scrollback) {
        sendJson({ type: "scrollback", data: redactOut(scrollback) });
      }

      const detach = adapter.attachSeatPty(
        seatId,
        (chunk) => sendJson({ type: "output", data: redactOut(chunk) }),
        (exitCode, signal) => sendJson({ type: "exit", exitCode, signal })
      );

      socket.on("message", (raw) => {
        try {
          const msg = JSON.parse(raw.toString("utf8"));
          if (msg?.type === "input" && typeof msg.data === "string") {
            adapter.writeSeatPty(seatId, msg.data);
          } else if (
            msg?.type === "resize" &&
            typeof msg.cols === "number" &&
            typeof msg.rows === "number"
          ) {
            adapter.resizeSeatPty(seatId, msg.cols, msg.rows);
          } else if (
            msg?.type === "signal" &&
            (msg.signal === "SIGINT" || msg.signal === "SIGTERM" || msg.signal === "SIGKILL")
          ) {
            adapter.signalSeatPty(seatId, msg.signal);
          }
        } catch {}
      });

      socket.on("close", () => {
        detach();
      });
      return;
    }

    // Case 2: Attach to a standalone PTY session
    const rec = ctx.ptyManager.getStandalone(ptyId);
    if (!rec) {
      sendJson({ type: "error", error: `PTY session not found: ${ptyId}` });
      socket.close(4004, "PTY session not found");
      return;
    }

    sendJson({
      type: "ready",
      session: {
        ...rec.meta,
        alive: rec.proc.alive,
        cols: rec.proc.cols,
        rows: rec.proc.rows,
        exitCode: rec.proc.exitCode,
      },
    });

    const scrollback = rec.proc.getScrollback();
    if (scrollback) {
      sendJson({ type: "scrollback", data: redactOut(scrollback) });
    }

    const offData = rec.proc.onData((chunk) => {
      sendJson({ type: "output", data: redactOut(chunk) });
    });
    const offExit = rec.proc.onExit((exitCode, signal) => {
      sendJson({ type: "exit", exitCode, signal });
    });

    socket.on("message", (raw) => {
      try {
        const msg = JSON.parse(raw.toString("utf8"));
        if (msg?.type === "input" && typeof msg.data === "string") {
          rec.proc.write(msg.data);
        } else if (
          msg?.type === "resize" &&
          typeof msg.cols === "number" &&
          typeof msg.rows === "number"
        ) {
          rec.proc.resize(msg.cols, msg.rows);
          rec.meta.cols = rec.proc.cols;
          rec.meta.rows = rec.proc.rows;
        } else if (
          msg?.type === "signal" &&
          (msg.signal === "SIGINT" || msg.signal === "SIGTERM" || msg.signal === "SIGKILL")
        ) {
          rec.proc.signal(msg.signal);
        }
      } catch {}
    });

    socket.on("close", () => {
      offData();
      offExit();
    });
  });
}
