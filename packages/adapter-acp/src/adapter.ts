import path from "node:path";
import type {
  AgentEvent,
  HarnessKind,
  RunStatus,
  SeatStatus,
  TaskEnvelope,
} from "@orbit/protocol";
import {
  AcpClient,
  AcpSession,
  bindSession,
  renderPrompt,
  SeatBusyError,
  SeatCreateError,
  SeatDisposedError,
  type AgentAdapter,
  type HarnessCapabilities,
  type RunBinding,
  type RunHandle,
  type RunOutcome,
  type SeatHandle,
  type SeatHealth,
  type SeatSpec,
} from "@orbit/adapter-sdk";

export interface HarnessProfile {
  kind: HarnessKind;
  command: string;
  args: string[];
  env?: Record<string, string>;
  quirks?: {
    supportsSessionClose?: boolean;
    reportsUsage?: boolean;
    requiresAuth?: boolean;
  };
}

interface ActiveRun {
  runId: string;
  taskId: string;
  resolveDone: (outcome: RunOutcome) => void;
  donePromise: Promise<RunOutcome>;
  eventCount: number;
}

interface SeatRecord {
  spec: SeatSpec;
  client: AcpClient;
  session: AcpSession;
  status: SeatStatus;
  lastSeenAt: string;
  isDisposed: boolean;
  currentRun: ActiveRun | null;
}

export class AcpAdapter implements AgentAdapter {
  readonly kind: HarnessKind | "acp";
  private readonly profile: HarnessProfile;
  private eventSink?: (event: AgentEvent) => void;
  private readonly seats = new Map<string, SeatRecord>();

  constructor(profile: HarnessProfile) {
    this.profile = profile;
    this.kind = profile.kind;
  }

  onEvent(sink: (event: AgentEvent) => void): void {
    this.eventSink = sink;
  }

  async probe(): Promise<HarnessCapabilities> {
    const client = await AcpClient.spawn({
      command: this.profile.command,
      args: this.profile.args,
      cwd: process.cwd(),
      env: this.profile.env,
      requestTimeoutMs: 10_000,
    });

    try {
      const caps = client.info.agentCapabilities as
        | { loadSession?: boolean }
        | undefined;
      const resume = Boolean(caps?.loadSession);

      return {
        streaming: true,
        resume,
        interrupt: true,
        approvals: "native",
        structuredReport: false,
        transport: "jsonrpc",
        verifiedAt: new Date().toISOString(),
      };
    } finally {
      // Must ensure probing process is terminated immediately
      await client.close();
    }
  }

  async createSeat(spec: SeatSpec): Promise<SeatHandle> {
    if (!spec.cwd || !path.isAbsolute(spec.cwd)) {
      throw new SeatCreateError(`cwd must be an absolute path: "${spec.cwd}"`);
    }

    let client: AcpClient;
    try {
      client = await AcpClient.spawn({
        command: this.profile.command,
        args: this.profile.args,
        cwd: spec.cwd,
        env: { ...this.profile.env, ...spec.env },
        requestTimeoutMs: 15_000,
        onExit: (info) => {
          this.handleSeatProcessExit(spec.seatId, info);
        },
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new SeatCreateError(`Failed to spawn client for ${spec.seatId}: ${msg}`, err);
    }

    let session: AcpSession;
    try {
      session = await client.newSession({
        cwd: spec.cwd,
      });
    } catch (err: unknown) {
      await client.close().catch(() => {});
      const msg = err instanceof Error ? err.message : String(err);
      throw new SeatCreateError(`Failed to create session for ${spec.seatId}: ${msg}`, err);
    }

    const now = new Date().toISOString();
    const record: SeatRecord = {
      spec,
      client,
      session,
      status: "idle",
      lastSeenAt: now,
      isDisposed: false,
      currentRun: null,
    };

    this.seats.set(spec.seatId, record);

    // Emit seat.ready
    this.eventSink?.({
      type: "seat.ready",
      seatId: spec.seatId,
      sessionRef: session.id,
    });

    return {
      spec,
      handleId: spec.seatId,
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
    const promptText = renderPrompt(task, seat.spec);

    let resolveDone!: (outcome: RunOutcome) => void;
    const donePromise = new Promise<RunOutcome>((resolve) => {
      resolveDone = resolve;
    });

    let eventCount = 0;
    const binding: RunBinding = {
      runId,
      taskId: task.taskId,
      seatId: seat.spec.seatId,
    };

    const emitAndCount = (event: AgentEvent) => {
      eventCount++;
      this.eventSink?.(event);
      if (event.type === "approval.requested") {
        seat.status = "waiting";
      }
    };

    const translator = bindSession(seat.session, binding, emitAndCount);
    translator.start();

    const activeRun: ActiveRun = {
      runId,
      taskId: task.taskId,
      resolveDone,
      donePromise,
      eventCount,
    };
    seat.currentRun = activeRun;

    // Asynchronously execute prompt without blocking submit
    (async () => {
      try {
        const promptRes = await seat.session.prompt(promptText);
        translator.onPromptResult(promptRes);

        const outcomeStatus: RunStatus =
          promptRes.stopReason === "end_turn" ||
          promptRes.stopReason === "max_tokens" ||
          promptRes.stopReason === "max_turn_requests"
            ? "ok"
            : promptRes.stopReason === "cancelled"
            ? "cancelled"
            : "failed";

        seat.status = outcomeStatus === "failed" ? "error" : "idle";
        seat.lastSeenAt = new Date().toISOString();
        seat.currentRun = null;

        resolveDone({
          status: outcomeStatus,
          eventCount,
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!translator.finished) {
          translator.onError(err instanceof Error ? err : new Error(msg));
        }

        seat.status = "error";
        seat.lastSeenAt = new Date().toISOString();
        seat.currentRun = null;

        resolveDone({
          status: "failed",
          error: msg,
          eventCount,
        });
      }
    })();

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
      seat.session.cancel();
      // Wait for done promise to settle, with 5s fallback
      let timer: NodeJS.Timeout;
      const timeoutPromise = new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          if (seat.currentRun && seat.currentRun.runId === run.runId) {
            seat.status = "idle";
            const runRef = seat.currentRun;
            seat.currentRun = null;
            runRef.resolveDone({
              status: "cancelled",
              error: reason,
              eventCount: runRef.eventCount,
            });
          }
          resolve();
        }, 5000);
      });

      await Promise.race([run.done, timeoutPromise]);
      clearTimeout(timer!);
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

    return {
      alive: seat.client.connection.alive,
      status: seat.status,
      lastSeenAt: seat.lastSeenAt,
    };
  }

  async dispose(seatHandle: SeatHandle): Promise<void> {
    const seat = this.seats.get(seatHandle.spec.seatId);
    if (!seat || seat.isDisposed) {
      return;
    }

    seat.isDisposed = true;
    seat.status = "offline";
    this.seats.delete(seatHandle.spec.seatId);

    // If there is an active run, settle it immediately
    if (seat.currentRun) {
      const active = seat.currentRun;
      seat.currentRun = null;
      active.resolveDone({
        status: "cancelled",
        error: "Seat disposed",
        eventCount: active.eventCount,
      });
    }

    await seat.session.close().catch(() => {});
    await seat.client.close().catch(() => {});
  }

  private handleSeatProcessExit(
    seatId: string,
    info: { code: number | null; signal: NodeJS.Signals | null; error?: Error }
  ): void {
    const seat = this.seats.get(seatId);
    if (!seat) return;

    seat.status = "offline";
    seat.lastSeenAt = new Date().toISOString();

    if (seat.currentRun) {
      const active = seat.currentRun;
      seat.currentRun = null;
      active.resolveDone({
        status: "failed",
        error: info.error?.message || `Process exited with code ${info.code}`,
        eventCount: active.eventCount,
      });
    }

    this.eventSink?.({
      type: "adapter.warn",
      code: "acp.exit",
      message: `Process for seat ${seatId} exited: code=${info.code}, signal=${info.signal}`,
    });
  }
}
