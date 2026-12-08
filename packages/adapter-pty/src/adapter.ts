import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  redactSensitiveText,
  type AgentEvent,
  type HarnessKind,
  type RunStatus,
  type SeatStatus,
  type TaskEnvelope,
} from "@orbit/protocol";
import {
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
import { stripAnsi } from "./ansi.js";
import { PtyProcess } from "./pty-process.js";

export interface PtyProfile {
  kind?: HarnessKind;
  command: string;
  args?: string[];
  versionCommand?: string[];
  env?: Record<string, string>;
  ptyMode?: "one-shot" | "persistent";
  promptArg?: string;
  promptInput?: "arg" | "stdin";
  idleSettleMs?: number;
  cols?: number;
  rows?: number;
  preferPipe?: boolean;
  secrets?: string[];
}

interface ActiveRun {
  runId: string;
  taskId: string;
  proc: PtyProcess;
  interrupted: boolean;
  interruptReason?: string;
  isSettled: boolean;
  eventCount: number;
  cancel: (reason: string) => void;
  donePromise: Promise<RunOutcome>;
}

interface PtySeatRecord {
  spec: SeatSpec;
  cwd: string;
  status: SeatStatus;
  lastSeenAt: string;
  isDisposed: boolean;
  persistentProc: PtyProcess | null;
  currentRun: ActiveRun | null;
  rawListeners: Set<(chunk: string) => void>;
  exitListeners: Set<(exitCode: number | null, signal: string | null) => void>;
}

function buildOneShotArgs(
  templateArgs: string[],
  prompt: string,
  cwd: string,
  promptArg?: string,
  promptInput?: "arg" | "stdin"
): string[] {
  let replaced = false;
  const out = templateArgs.map((arg) => {
    let next = arg;
    if (next.includes("{prompt}")) {
      next = next.replace(/\{prompt\}/g, prompt);
      replaced = true;
    }
    if (next.includes("{cwd}")) {
      next = next.replace(/\{cwd\}/g, cwd);
    }
    return next;
  });

  if (!replaced && promptInput !== "stdin") {
    if (promptArg && promptArg.trim()) {
      out.push(promptArg.trim());
    }
    out.push(prompt);
  }
  return out;
}

/**
 * Generic PTY/CLI passthrough adapter capable of orchestrating any terminal CLI tool
 * (one-shot or interactive persistent REPL) and exposing live raw PTY streams for UI takeover.
 */
export class PtyAdapter implements AgentAdapter {
  readonly kind: HarnessKind;
  readonly profile: PtyProfile;
  private eventSink?: (event: AgentEvent) => void;
  private readonly seats = new Map<string, PtySeatRecord>();

  constructor(profile: PtyProfile) {
    this.kind = profile.kind ?? "pty";
    this.profile = profile;
  }

  onEvent(sink: (event: AgentEvent) => void): void {
    this.eventSink = sink;
  }

  private emit(event: AgentEvent): void {
    try {
      this.eventSink?.(event);
    } catch {}
  }

  async probe(): Promise<HarnessCapabilities> {
    const mode = this.profile.ptyMode ?? "one-shot";
    const caps = (verifiedAt: string): HarnessCapabilities => ({
      streaming: "delta",
      resume: mode === "persistent",
      interrupt: true,
      approvals: "none",
      structuredReport: false,
      transport: "pty",
      lifecycle: mode,
      verifiedAt,
    });

    if (this.profile.versionCommand && this.profile.versionCommand.length > 0) {
      const [bin, ...vArgs] = this.profile.versionCommand;
      await new Promise<void>((resolve, reject) => {
        let child;
        try {
          child = spawn(bin!, vArgs, {
            stdio: "ignore",
            env: { ...process.env, ...this.profile.env },
          });
        } catch (err) {
          reject(err);
          return;
        }
        child.once("error", reject);
        child.once("close", (code) => {
          if (code === 0) resolve();
          else reject(new Error(`PTY command probe failed with exit code ${code}`));
        });
      });
      return caps(new Date().toISOString());
    }

    const cmd = this.profile.command.trim();
    if (!cmd) {
      throw new Error("PTY harness command is empty");
    }

    if (path.isAbsolute(cmd)) {
      if (!fs.existsSync(cmd)) {
        throw new Error(`Executable not found: ${cmd}`);
      }
      return caps(new Date().toISOString());
    }

    await new Promise<void>((resolve, reject) => {
      const isWin = process.platform === "win32";
      const checker = isWin ? "where" : "/bin/sh";
      const checkArgs = isWin ? [cmd] : ["-c", `command -v -- "${cmd.replace(/"/g, '\\"')}" >/dev/null 2>&1`];
      const child = spawn(checker, checkArgs, {
        stdio: "ignore",
        env: { ...process.env, ...this.profile.env },
      });
      child.once("error", reject);
      child.once("close", (code) => {
        if (code === 0) resolve();
        else reject(new Error(`Command "${cmd}" not found in PATH`));
      });
    });

    return caps(new Date().toISOString());
  }

  async createSeat(spec: SeatSpec): Promise<SeatHandle> {
    const resolvedCwd = path.resolve(spec.cwd);
    if (!fs.existsSync(resolvedCwd)) {
      throw new SeatCreateError(`Workspace path does not exist: ${resolvedCwd}`, spec.seatId);
    }

    const record: PtySeatRecord = {
      spec: { ...spec, cwd: resolvedCwd },
      cwd: resolvedCwd,
      status: "idle",
      lastSeenAt: new Date().toISOString(),
      isDisposed: false,
      persistentProc: null,
      currentRun: null,
      rawListeners: new Set(),
      exitListeners: new Set(),
    };
    this.seats.set(spec.seatId, record);

    if (this.profile.ptyMode === "persistent") {
      record.persistentProc = this.spawnSeatPty(record, this.profile.args ?? []);
    }

    this.emit({ type: "seat.ready", seatId: spec.seatId });

    return {
      spec: record.spec,
      handleId: spec.seatId,
      pid: record.persistentProc?.pid,
      agentInfo: {
        name: this.profile.command,
        title: spec.label || this.profile.command,
        model: spec.model,
      },
    };
  }

  private spawnSeatPty(record: PtySeatRecord, args: string[], cwdOverride?: string): PtyProcess {
    const effectiveCwd = cwdOverride ? path.resolve(cwdOverride) : record.cwd;
    const proc = new PtyProcess({
      command: this.profile.command,
      args,
      cwd: effectiveCwd,
      env: { ...this.profile.env, ...record.spec.env },
      cols: this.profile.cols,
      rows: this.profile.rows,
      preferPipe: this.profile.preferPipe,
    });

    proc.onData((chunk) => {
      for (const listener of record.rawListeners) {
        try {
          listener(chunk);
        } catch {}
      }
    });

    proc.onExit((exitCode, signal) => {
      if (record.persistentProc === proc) {
        record.persistentProc = null;
      }
      for (const listener of record.exitListeners) {
        try {
          listener(exitCode, signal);
        } catch {}
      }
    });

    return proc;
  }

  async submit(seat: SeatHandle, task: TaskEnvelope): Promise<RunHandle> {
    const record = this.seats.get(seat.spec.seatId);
    if (!record || record.isDisposed) {
      throw new SeatDisposedError(seat.spec.seatId);
    }
    if (record.currentRun && !record.currentRun.isSettled) {
      throw new SeatBusyError(seat.spec.seatId);
    }

    const effectiveCwd = task.constraints?.cwd
      ? path.resolve(task.constraints.cwd)
      : record.cwd;
    const runId = `run_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const prompt = renderPrompt(task, { ...record.spec, cwd: effectiveCwd });
    const mode = this.profile.ptyMode ?? "one-shot";

    record.status = "working";
    record.lastSeenAt = new Date().toISOString();

    this.emit({
      type: "run.started",
      runId,
      taskId: task.taskId,
      seatId: seat.spec.seatId,
    });

    if (mode === "persistent") {
      return this.runPersistentTurn(record, seat.spec.seatId, runId, task.taskId, prompt, effectiveCwd);
    }

    return this.runOneShot(record, seat.spec.seatId, runId, task.taskId, prompt, effectiveCwd);
  }

  private runOneShot(
    record: PtySeatRecord,
    seatId: string,
    runId: string,
    taskId: string,
    prompt: string,
    effectiveCwd: string
  ): RunHandle {
    const args = buildOneShotArgs(
      this.profile.args ?? [],
      prompt,
      effectiveCwd,
      this.profile.promptArg,
      this.profile.promptInput
    );
    const proc = this.spawnSeatPty(record, args, effectiveCwd);

    let resolveDone!: (outcome: RunOutcome) => void;
    const donePromise = new Promise<RunOutcome>((res) => {
      resolveDone = res;
    });

    const activeRun: ActiveRun = {
      runId,
      taskId,
      proc,
      interrupted: false,
      isSettled: false,
      eventCount: 1,
      cancel: (reason: string) => {
        if (activeRun.isSettled) return;
        activeRun.interrupted = true;
        activeRun.interruptReason = reason;
        proc.signal("SIGINT");
        const killer = setTimeout(() => {
          if (!activeRun.isSettled && proc.alive) {
            proc.kill("SIGTERM");
          }
        }, 1200);
        killer.unref();
      },
      donePromise,
    };
    record.currentRun = activeRun;

    const offData = proc.onData((rawChunk) => {
      if (activeRun.isSettled) return;
      const clean = redactSensitiveText(stripAnsi(rawChunk), {
        extraSecrets: this.profile.secrets,
      });
      if (clean) {
        activeRun.eventCount += 1;
        this.emit({ type: "text.delta", runId, text: clean });
      }
    });

    if (this.profile.promptInput === "stdin") {
      proc.write(`${prompt}\n`);
      proc.endInput();
    }

    proc.onExit((exitCode) => {
      offData();
      if (activeRun.isSettled) return;
      activeRun.isSettled = true;
      record.currentRun = null;
      record.status = record.isDisposed ? "offline" : "idle";
      record.lastSeenAt = new Date().toISOString();

      const status: RunStatus = activeRun.interrupted
        ? "cancelled"
        : exitCode === 0
          ? "ok"
          : "failed";
      const error =
        status === "failed"
          ? `PTY process exited with code ${exitCode ?? "unknown"}`
          : activeRun.interruptReason;

      activeRun.eventCount += 1;
      this.emit({
        type: "run.finished",
        runId,
        status,
        ...(error ? { error } : {}),
      });
      resolveDone({
        status,
        error,
        eventCount: activeRun.eventCount,
        ...(activeRun.interrupted ? { interruptedBy: "signal" as const } : {}),
      });
    });

    return { runId, taskId, seatId, done: donePromise };
  }

  private runPersistentTurn(
    record: PtySeatRecord,
    seatId: string,
    runId: string,
    taskId: string,
    prompt: string,
    effectiveCwd: string
  ): RunHandle {
    if (!record.persistentProc || !record.persistentProc.alive || record.cwd !== effectiveCwd) {
      if (record.persistentProc?.alive) {
        record.persistentProc.kill("SIGTERM");
      }
      record.cwd = effectiveCwd;
      record.persistentProc = this.spawnSeatPty(record, this.profile.args ?? [], effectiveCwd);
    }
    const proc = record.persistentProc;
    const settleMs = Math.max(200, this.profile.idleSettleMs ?? 1200);

    let resolveDone!: (outcome: RunOutcome) => void;
    const donePromise = new Promise<RunOutcome>((res) => {
      resolveDone = res;
    });

    let idleTimer: NodeJS.Timeout | null = null;
    let sawOutput = false;

    const finish = (status: RunStatus, error?: string) => {
      if (activeRun.isSettled) return;
      activeRun.isSettled = true;
      if (idleTimer) clearTimeout(idleTimer);
      offData();
      offExit();
      record.currentRun = null;
      record.status = record.isDisposed ? "offline" : "idle";
      record.lastSeenAt = new Date().toISOString();
      activeRun.eventCount += 1;
      this.emit({
        type: "run.finished",
        runId,
        status,
        ...(error ? { error } : {}),
      });
      resolveDone({
        status,
        error,
        eventCount: activeRun.eventCount,
        ...(activeRun.interrupted ? { interruptedBy: "signal" as const } : {}),
      });
    };

    const armSettleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => finish("ok"), settleMs);
      idleTimer.unref();
    };

    const activeRun: ActiveRun = {
      runId,
      taskId,
      proc,
      interrupted: false,
      isSettled: false,
      eventCount: 1,
      cancel: (reason: string) => {
        if (activeRun.isSettled) return;
        activeRun.interrupted = true;
        activeRun.interruptReason = reason;
        proc.signal("SIGINT");
        setTimeout(() => finish("cancelled", reason), 300).unref();
      },
      donePromise,
    };
    record.currentRun = activeRun;

    const offData = proc.onData((rawChunk) => {
      if (activeRun.isSettled) return;
      const clean = redactSensitiveText(stripAnsi(rawChunk), {
        extraSecrets: this.profile.secrets,
      });
      if (clean) {
        sawOutput = true;
        activeRun.eventCount += 1;
        this.emit({ type: "text.delta", runId, text: clean });
      }
      if (sawOutput) armSettleTimer();
    });

    const offExit = proc.onExit((exitCode) => {
      finish(
        activeRun.interrupted ? "cancelled" : exitCode === 0 ? "ok" : "failed",
        exitCode === 0 ? undefined : `Persistent PTY exited with code ${exitCode ?? "unknown"}`
      );
    });

    proc.write(`${prompt.replace(/\r?\n/g, " ")}\r`);
    // Safety fallback timer in case CLI produces minimal/no output
    idleTimer = setTimeout(() => {
      if (!activeRun.isSettled) finish("ok");
    }, Math.max(settleMs * 3, 5000));
    idleTimer.unref();

    return { runId, taskId, seatId, done: donePromise };
  }

  async interrupt(run: RunHandle, reason: string): Promise<void> {
    const record = this.seats.get(run.seatId);
    if (record?.currentRun && record.currentRun.runId === run.runId) {
      record.currentRun.cancel(reason);
    }
  }

  async health(seat: SeatHandle): Promise<SeatHealth> {
    const record = this.seats.get(seat.spec.seatId);
    if (!record || record.isDisposed) {
      return { alive: false, status: "offline", lastSeenAt: new Date().toISOString() };
    }
    return {
      alive: true,
      status: record.status,
      lastSeenAt: record.lastSeenAt,
    };
  }

  async resetHarnessSession(seat: SeatHandle, opts?: { cwd?: string }): Promise<void> {
    const record = this.seats.get(seat.spec.seatId);
    if (!record || record.isDisposed) return;
    if (opts?.cwd) {
      record.cwd = path.resolve(opts.cwd);
    }
    if (record.persistentProc?.alive) {
      record.persistentProc.kill("SIGTERM");
      record.persistentProc = null;
    }
    if (this.profile.ptyMode === "persistent") {
      record.persistentProc = this.spawnSeatPty(record, this.profile.args ?? [], record.cwd);
    }
    record.lastSeenAt = new Date().toISOString();
  }

  async dispose(seat: SeatHandle): Promise<void> {
    const record = this.seats.get(seat.spec.seatId);
    if (!record) return;
    record.isDisposed = true;
    record.status = "offline";
    if (record.currentRun && !record.currentRun.isSettled) {
      record.currentRun.cancel("Seat disposed");
    }
    if (record.persistentProc?.alive) {
      record.persistentProc.kill("SIGTERM");
      record.persistentProc = null;
    }
    record.rawListeners.clear();
    record.exitListeners.clear();
  }

  // ---- Live Interactive Passthrough API for WebSocket Terminal Attachment ----

  getSeatPtyProcess(seatId: string): PtyProcess | null {
    const record = this.seats.get(seatId);
    if (!record || record.isDisposed) return null;
    return record.currentRun?.proc ?? record.persistentProc ?? null;
  }

  getSeatScrollback(seatId: string): string {
    return this.getSeatPtyProcess(seatId)?.getScrollback() ?? "";
  }

  attachSeatPty(
    seatId: string,
    onData: (chunk: string) => void,
    onExit?: (exitCode: number | null, signal: string | null) => void
  ): () => void {
    const record = this.seats.get(seatId);
    if (!record || record.isDisposed) {
      return () => {};
    }
    record.rawListeners.add(onData);
    if (onExit) record.exitListeners.add(onExit);
    return () => {
      record.rawListeners.delete(onData);
      if (onExit) record.exitListeners.delete(onExit);
    };
  }

  writeSeatPty(seatId: string, data: string): boolean {
    const proc = this.getSeatPtyProcess(seatId);
    if (!proc || !proc.alive) return false;
    proc.write(data);
    return true;
  }

  resizeSeatPty(seatId: string, cols: number, rows: number): boolean {
    const proc = this.getSeatPtyProcess(seatId);
    if (!proc || !proc.alive) return false;
    proc.resize(cols, rows);
    return true;
  }

  signalSeatPty(seatId: string, sig: "SIGINT" | "SIGTERM" | "SIGKILL"): boolean {
    const proc = this.getSeatPtyProcess(seatId);
    if (!proc || !proc.alive) return false;
    proc.signal(sig);
    return true;
  }
}
