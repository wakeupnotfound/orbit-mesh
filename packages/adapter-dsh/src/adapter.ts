import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { StringDecoder } from "node:string_decoder";
import {
  redactSensitiveText,
  type AgentEvent,
  type HarnessKind,
  type RunStatus,
  type SeatStatus,
  type TaskEnvelope,
} from "@orbit/protocol";
import {
  LineBuffer,
  renderPrompt,
  SeatBusyError,
  SeatCreateError,
  SeatDisposedError,
  type AgentAdapter,
  type HarnessCapabilities,
  type RunHandle,
  type RunOutcome,
  type SeatHandle,
  type SeatHealth,
  type SeatSpec,
} from "@orbit/adapter-sdk";

export interface DshProfile {
  command?: string;
  binPath?: string;
  profile?: string;
  dshHome?: string;
  args?: string[];
  env?: Record<string, string>;
}

interface ActiveRun {
  runId: string;
  taskId: string;
  child: ChildProcess;
  resolveDone: (outcome: RunOutcome) => void;
  donePromise: Promise<RunOutcome>;
  isSettled: boolean;
  getEventCount: () => number;
}

interface DshTokenTotals {
  uncachedInputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

interface DshSeatRecord {
  spec: SeatSpec;
  status: SeatStatus;
  sessionRef?: string;
  lastReportedTotals?: DshTokenTotals;
  lastSeenAt: string;
  isDisposed: boolean;
  currentRun: ActiveRun | null;
}

function readDshSessionMetrics(
  dshHomeDir: string | undefined,
  sessionRef: string | undefined
): {
  totals?: DshTokenTotals;
  contextUsed?: number;
  contextSize?: number;
} | undefined {
  if (!sessionRef) return undefined;
  const resolvedHome = dshHomeDir || path.join(os.homedir(), ".dsh-home");
  const statsPath = path.join(
    resolvedHome,
    "storages",
    "session_projcache",
    "sessions",
    `${sessionRef}.json`
  );
  try {
    if (!fs.existsSync(statsPath)) return undefined;
    const raw = fs.readFileSync(statsPath, "utf8");
    const parsed = JSON.parse(raw);
    const rows = parsed?.record?.rows;
    const t = rows?.tokenUsage?.val?.totals;
    const p = rows?.contextPressure?.val;
    const totals: DshTokenTotals | undefined = t
      ? {
          uncachedInputTokens: Number(t.uncachedInputTokens ?? 0) || 0,
          outputTokens: Number(t.outputTokens ?? 0) || 0,
          cacheReadTokens: Number(t.cacheReadTokens ?? 0) || 0,
          cacheWriteTokens: Number(t.cacheWriteTokens ?? 0) || 0,
        }
      : undefined;
    const contextUsed =
      typeof p?.surfaceTokens === "number" ? Math.max(0, Math.trunc(p.surfaceTokens)) : undefined;
    const contextSize =
      typeof p?.contextWindow === "number" ? Math.max(0, Math.trunc(p.contextWindow)) : undefined;
    return { totals, contextUsed, contextSize };
  } catch {
    return undefined;
  }
}

export class DshAdapter implements AgentAdapter {
  readonly kind: HarnessKind | "dsh" = "dsh";
  private readonly profile: DshProfile;
  private eventSink?: (event: AgentEvent) => void;
  private readonly seats = new Map<string, DshSeatRecord>();
  private readonly seenUnknownTypes = new Set<string>();

  constructor(profile: DshProfile = {}) {
    this.profile = profile;
  }

  onEvent(sink: (event: AgentEvent) => void): void {
    this.eventSink = sink;
  }

  async probe(): Promise<HarnessCapabilities> {
    const bin = this.profile.binPath || this.profile.command || "dsh";

    return new Promise((resolve, reject) => {
      let child: ChildProcess;
      try {
        child = spawn(bin, ["--version"], {
          stdio: "ignore",
          env: {
            ...process.env,
            ...(this.profile.dshHome ? { DSH_HOME: this.profile.dshHome } : {}),
            ...this.profile.env,
          },
        });
      } catch (err) {
        reject(err);
        return;
      }

      child.once("error", (err) => reject(err));
      child.once("close", (code) => {
        if (code === 0) {
          resolve({
            streaming: "final-only",
            resume: true,
            interrupt: true,
            approvals: "none",
            structuredReport: false,
            transport: "cli-jsonl",
            lifecycle: "one-shot",
            verifiedAt: new Date().toISOString(),
            reportsUsage: true,
          });
        } else {
          reject(new Error(`dsh probe exited with code ${code}`));
        }
      });
    });
  }

  async createSeat(spec: SeatSpec): Promise<SeatHandle> {
    if (!spec.cwd || !path.isAbsolute(spec.cwd)) {
      throw new SeatCreateError(`cwd must be an absolute path: "${spec.cwd}"`);
    }

    if (this.seats.has(spec.seatId)) {
      await this.dispose({ spec, handleId: spec.seatId });
    }

    const record: DshSeatRecord = {
      spec,
      status: "idle",
      lastSeenAt: new Date().toISOString(),
      isDisposed: false,
      currentRun: null,
    };

    this.seats.set(spec.seatId, record);

    this.eventSink?.({
      type: "seat.ready",
      seatId: spec.seatId,
      sessionRef: undefined,
    });

    return {
      spec,
      handleId: spec.seatId,
      agentInfo: {
        name: "DeepSeek Harness",
        version: "0.1.0",
      },
    };
  }

  async submit(seatHandle: SeatHandle, task: TaskEnvelope): Promise<RunHandle> {
    const seat = this.seats.get(seatHandle.spec.seatId);
    if (!seat || seat.isDisposed) {
      throw new SeatDisposedError(`Seat ${seatHandle.spec.seatId} is disposed`);
    }

    if (seat.status === "working" || seat.currentRun !== null) {
      throw new SeatBusyError(`Seat ${seatHandle.spec.seatId} is busy with another run`);
    }

    seat.status = "working";
    seat.lastSeenAt = new Date().toISOString();

    const runId = `${task.taskId}_${Date.now()}`;
    let promptText = renderPrompt(task, seat.spec, { includeA2ui: true });

    if (task.attachments && task.attachments.length > 0) {
      const targetCwd = task.constraints?.cwd ?? seat.spec.cwd;
      const destDir = path.join(targetCwd, ".orbit-attachments");
      if (!fs.existsSync(destDir)) {
        try {
          fs.mkdirSync(destDir, { recursive: true, mode: 0o700 });
        } catch {}
      }
      let attList = "\n\nAttachments:";
      for (const att of task.attachments) {
        if (att.filePath && fs.existsSync(att.filePath)) {
          const destFile = path.join(destDir, att.name);
          try {
            fs.copyFileSync(att.filePath, destFile);
            attList += `\n- [${att.kind === "image" ? "Image" : "File"}] ${destFile}`;
          } catch {}
        }
      }
      promptText += attList;
    }

    let rawResolveDone!: (outcome: RunOutcome) => void;
    const donePromise = new Promise<RunOutcome>((resolve) => {
      rawResolveDone = resolve;
    });

    let eventCount = 0;
    let isSettled = false;

    const emit = (event: AgentEvent) => {
      eventCount++;
      this.eventSink?.(event);
    };

    const bin = this.profile.binPath || this.profile.command || "dsh";
    const hasCustomArgs = Boolean(this.profile.args && this.profile.args.length > 0);
    const baseArgs = hasCustomArgs
      ? [...(this.profile.args || [])]
      : ["--profile", this.profile.profile || "headless", "--json"];
    const args = [...baseArgs];
    if (seat.sessionRef && !hasCustomArgs) {
      args.push("--session-id", seat.sessionRef);
    }
    // P2: Read task from stdin using '-' to prevent leaking prompt into ps aux
    if (!hasCustomArgs) {
      args.push("-");
    }

    let pendingError: string | undefined;
    const runStartedAt = Date.now();
    const baseEnv: NodeJS.ProcessEnv = { ...process.env };
    for (const foreignKey of [
      "ANTHROPIC_API_KEY",
      "ANTHROPIC_AUTH_TOKEN",
      "ANTHROPIC_BASE_URL",
      "OPENAI_API_KEY",
      "OPENAI_BASE_URL",
      "GEMINI_API_KEY",
      "ORBIT_TOKEN",
      "ORBIT_DAEMON_TOKEN",
    ]) {
      delete baseEnv[foreignKey];
    }
    const spawnEnv: NodeJS.ProcessEnv = {
      ...baseEnv,
      ...(this.profile.dshHome ? { DSH_HOME: this.profile.dshHome } : {}),
      ...this.profile.env,
      ...seat.spec.env,
    };
    let child: ChildProcess;
    try {
      child = spawn(bin, args, {
        cwd: task.constraints?.cwd ?? seat.spec.cwd,
        env: spawnEnv,
        stdio: ["pipe", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });
      // Fast-failing CLIs or fixture scripts can exit before draining stdin, emitting async EPIPE.
      child.stdin?.on("error", (err: NodeJS.ErrnoException) => {
        if (err?.code !== "EPIPE") {
          pendingError ??= `stdin write error: ${err?.message ?? String(err)}`;
        }
      });
      child.stdin?.end(promptText, "utf8");
    } catch (err: unknown) {
      seat.status = "error";
      seat.lastSeenAt = new Date().toISOString();
      const msg = err instanceof Error ? err.message : String(err);
      emit({
        type: "run.finished",
        runId,
        status: "failed",
        error: msg,
      });
      return {
        runId,
        taskId: task.taskId,
        seatId: seat.spec.seatId,
        done: Promise.resolve({
          status: "failed",
          error: msg,
          eventCount: 1,
        }),
      };
    }

    const activeRun: ActiveRun = {
      runId,
      taskId: task.taskId,
      child,
      resolveDone: (outcome) => {
        if (isSettled) return;
        isSettled = true;
        activeRun.isSettled = true;
        rawResolveDone(outcome);
      },
      donePromise,
      isSettled: false,
      getEventCount: () => eventCount,
    };
    seat.currentRun = activeRun;

    const lineBuffer = new LineBuffer();
    const stderrDecoder = new StringDecoder("utf8");
    let stderrText = "";
    let startedEmitted = false;

    child.stdout?.on("data", (chunk: Buffer) => {
      let lines: string[];
      try {
        lines = lineBuffer.push(chunk);
      } catch {
        return;
      }

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;

        let msg: any;
        try {
          msg = JSON.parse(trimmed);
        } catch {
          continue;
        }

        if (msg.type === "session" && msg.sessionId) {
          seat.sessionRef = msg.sessionId;
        } else if (msg.type === "status") {
          if (msg.phase === "turn_start" && !startedEmitted) {
            startedEmitted = true;
            emit({
              type: "run.started",
              runId,
              taskId: task.taskId,
              seatId: seatHandle.spec.seatId,
            });
          } else if (msg.phase === "turn_end") {
            // E1-3: Exit 0 but reason.kind === 'error' -> record error
            if (msg.reason?.kind === "error") {
              const code = msg.reason.error?.code;
              const message = msg.reason.error?.message;
              pendingError = code
                ? `[${code}] ${message || ""}`
                : message || "DSH turn error";
            }
          }
        } else if (msg.type === "final") {
          if (!startedEmitted) {
            startedEmitted = true;
            emit({
              type: "run.started",
              runId,
              taskId: task.taskId,
              seatId: seatHandle.spec.seatId,
            });
          }
          if (msg.text && msg.text.length > 0) {
            emit({
              type: "text.delta",
              runId,
              channel: "assistant",
              text: msg.text,
            });
          }
        } else {
          // Unknown event type: warn once per type (fallback to 'unknown' if missing)
          const eventType = String(msg.type || "unknown");
          if (!this.seenUnknownTypes.has(eventType)) {
            this.seenUnknownTypes.add(eventType);
            emit({
              type: "adapter.warn",
              runId,
              code: "dsh.unknown_event",
              message: `Unknown DSH event type: ${eventType}`,
            });
          }
        }
      }
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      stderrText += stderrDecoder.write(chunk);
    });

    child.on("close", (code) => {
      if (activeRun.isSettled) return;

      if (!startedEmitted) {
        emit({
          type: "run.started",
          runId,
          taskId: task.taskId,
          seatId: seatHandle.spec.seatId,
        });
      }

      let outcomeStatus: RunStatus = "ok";
      let errorMsg: string | undefined;

      // E1-3: Never trust exit code 0 alone; check pendingError
      if (pendingError) {
        outcomeStatus = "failed";
        errorMsg = redactSensitiveText(pendingError);
      } else if (code !== 0) {
        outcomeStatus = "failed";
        const tailStderr = stderrText.trim().split("\n").slice(-5).join("\n");
        errorMsg = redactSensitiveText(tailStderr || `DSH process exited with code ${code}`);
      }

      const durationMs = Math.max(1, Date.now() - runStartedAt);
      const dshMetrics = readDshSessionMetrics(spawnEnv.DSH_HOME, seat.sessionRef);
      let runUsage: Record<string, number> | undefined;
      if (dshMetrics) {
        const prev = seat.lastReportedTotals ?? {
          uncachedInputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        };
        const t = dshMetrics.totals;
        const inputTokens = t ? Math.max(0, t.uncachedInputTokens - prev.uncachedInputTokens) : 0;
        const outputTokens = t ? Math.max(0, t.outputTokens - prev.outputTokens) : 0;
        const cacheReadTokens = t ? Math.max(0, t.cacheReadTokens - prev.cacheReadTokens) : 0;
        const cacheCreationTokens = t ? Math.max(0, t.cacheWriteTokens - prev.cacheWriteTokens) : 0;
        if (t) {
          seat.lastReportedTotals = t;
        }
        const totalTokens = inputTokens + outputTokens + cacheReadTokens + cacheCreationTokens;
        if (totalTokens > 0 || dshMetrics.contextUsed !== undefined) {
          runUsage = {
            ...(totalTokens > 0
              ? {
                  inputTokens,
                  outputTokens,
                  cacheReadTokens,
                  cacheCreationTokens,
                  totalTokens,
                  durationMs,
                }
              : {}),
            ...(dshMetrics.contextUsed !== undefined
              ? { contextUsed: dshMetrics.contextUsed }
              : {}),
            ...(dshMetrics.contextSize !== undefined
              ? { contextSize: dshMetrics.contextSize }
              : {}),
          };
        }
      }

      emit({
        type: "run.finished",
        runId,
        status: outcomeStatus,
        ...(errorMsg ? { error: errorMsg } : {}),
        ...(runUsage ? { usage: runUsage } : {}),
      });

      seat.status = outcomeStatus === "failed" ? "error" : "idle";
      seat.lastSeenAt = new Date().toISOString();
      seat.currentRun = null;

      activeRun.resolveDone({
        status: outcomeStatus,
        error: errorMsg,
        eventCount: activeRun.getEventCount(),
      });
    });

    return {
      runId,
      taskId: task.taskId,
      seatId: seat.spec.seatId,
      done: donePromise,
    };
  }

  async interrupt(run: RunHandle, reason: string): Promise<void> {
    const seat = this.seats.get(run.seatId);
    if (!seat || seat.isDisposed) {
      throw new SeatDisposedError(`Seat ${run.seatId} is disposed`);
    }

    if (seat.currentRun && seat.currentRun.runId === run.runId) {
      const active = seat.currentRun;
      seat.currentRun = null;
      seat.status = "idle";
      seat.lastSeenAt = new Date().toISOString();

      const pid = active.child.pid;
      if (pid) {
        try {
          process.kill(-pid, "SIGTERM");
        } catch {
          try { active.child.kill("SIGTERM"); } catch {}
        }
      }

      // 500ms timeout -> SIGKILL
      const killTimer = setTimeout(() => {
        if (pid) {
          try {
            process.kill(-pid, "SIGKILL");
          } catch {
            try { active.child.kill("SIGKILL"); } catch {}
          }
        }
      }, 500);
      killTimer.unref();

      this.eventSink?.({
        type: "run.finished",
        runId: run.runId,
        status: "cancelled",
        error: reason,
      });

      active.resolveDone({
        status: "cancelled",
        error: reason,
        eventCount: active.getEventCount(),
        interruptedBy: "signal",
      });
    }
  }

  async health(seatHandle: SeatHandle): Promise<SeatHealth> {
    const seat = this.seats.get(seatHandle.spec.seatId);
    if (!seat || seat.isDisposed) {
      return {
        alive: false,
        status: "offline",
        lastSeenAt: new Date().toISOString(),
      };
    }

    // In a one-shot lifecycle, seat is alive and idle between tasks!
    return {
      alive: true,
      status: seat.currentRun !== null ? "working" : seat.status,
      lastSeenAt: seat.lastSeenAt,
    };
  }

  async resetHarnessSession(seatHandle: SeatHandle, opts?: { cwd?: string }): Promise<void> {
    const seat = this.seats.get(seatHandle.spec.seatId);
    if (!seat || seat.isDisposed) {
      if (opts?.cwd) {
        seatHandle.spec.cwd = opts.cwd;
      }
      return;
    }

    if (seat.status === "working" || seat.currentRun !== null) {
      throw new SeatBusyError(`Seat ${seatHandle.spec.seatId} is busy with another run`);
    }

    if (opts?.cwd) {
      seat.spec.cwd = opts.cwd;
      (seatHandle.spec as any).cwd = opts.cwd;
    }

    // Reset cross-task session reference for one-shot DSH
    seat.sessionRef = undefined;
    seat.lastReportedTotals = undefined;
    seat.status = "idle";
    seat.lastSeenAt = new Date().toISOString();

    this.eventSink?.({
      type: "seat.ready",
      seatId: seat.spec.seatId,
      sessionRef: undefined,
    });
  }

  async dispose(seatHandle: SeatHandle): Promise<void> {
    const seat = this.seats.get(seatHandle.spec.seatId);
    if (!seat || seat.isDisposed) {
      return;
    }

    seat.isDisposed = true;
    seat.status = "offline";
    this.seats.delete(seatHandle.spec.seatId);

    if (seat.currentRun) {
      const active = seat.currentRun;
      seat.currentRun = null;
      try {
        active.child.kill("SIGKILL");
      } catch {
        // Ignore
      }
      active.resolveDone({
        status: "cancelled",
        error: "Seat disposed",
        eventCount: active.getEventCount(),
        interruptedBy: "signal",
      });
    }
  }
}
