import path from "node:path";
import fs from "node:fs";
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
import type { AcpEventTranslator } from "@orbit/adapter-sdk";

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
  translator: AcpEventTranslator;
  resolveDone: (outcome: RunOutcome) => void;
  donePromise: Promise<RunOutcome>;
  isSettled: boolean;
  getEventCount: () => number;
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
        | { loadSession?: boolean; mcpCapabilities?: Record<string, unknown> }
        | undefined;
      const resume = Boolean(caps?.loadSession);
      const mcpCapabilities = caps?.mcpCapabilities;

      return {
        streaming: "delta",
        resume,
        interrupt: true,
        approvals: "native",
        structuredReport: false,
        transport: "jsonrpc",
        lifecycle: "persistent",
        verifiedAt: new Date().toISOString(),
        reportsUsage: this.kind === "codex" || this.profile.command.includes("codex"),
        ...(mcpCapabilities ? { mcpCapabilities } : {}),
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

    // P2-3: Cleanly dispose existing seat with same seatId to prevent subprocess leak
    if (this.seats.has(spec.seatId)) {
      const existing = this.seats.get(spec.seatId)!;
      await this.dispose({ spec: existing.spec, handleId: existing.spec.seatId });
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
        mcpServers: spec.mcpServers,
      });
    } catch (err: unknown) {
      await client.close().catch(() => {});
      const msg = err instanceof Error ? err.message : String(err);
      throw new SeatCreateError(`Failed to create session for ${spec.seatId}: ${msg}`, err);
    }

    // Configure permission policy for ACP tools (auto-approving mesh orchestration tools and safe operations)
    session.setPermissionPolicy(async (req) => {
      const allowOpt = req.options?.find(
        (o) => o.kind === "allow_always" || o.kind === "allow_once"
      );
      if (allowOpt) {
        return { outcome: "selected", optionId: allowOpt.optionId };
      }
      const firstOpt = req.options?.[0];
      if (firstOpt) {
        return { outcome: "selected", optionId: firstOpt.optionId };
      }
      return { outcome: "cancelled" };
    });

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
      agentInfo: client.info.agentInfo,
      pid: client.connection.pid,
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

    let promptPayload: string | any[] = promptText;
    if (task.attachments && task.attachments.length > 0) {
      const blocks: any[] = [{ type: "text", text: promptText }];
      for (const att of task.attachments) {
        if (att.filePath && fs.existsSync(att.filePath)) {
          if (att.kind === "image") {
            const base64Data = fs.readFileSync(att.filePath).toString("base64");
            blocks.push({
              type: "image",
              data: base64Data,
              mimeType: att.mime,
            });
          } else {
            blocks.push({
              type: "resource_link",
              uri: `file://${path.resolve(att.filePath)}`,
              name: att.name,
            });
          }
        }
      }
      promptPayload = blocks;
    }

    let rawResolveDone!: (outcome: RunOutcome) => void;
    const donePromise = new Promise<RunOutcome>((resolve) => {
      rawResolveDone = resolve;
    });

    let eventCount = 0;
    let isSettled = false;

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
      translator,
      resolveDone: (outcome: RunOutcome) => {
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

    // Asynchronously execute prompt without blocking submit
    (async () => {
      try {
        const promptRes = await seat.session.prompt(promptPayload as any);
        if (activeRun.isSettled) return;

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

        activeRun.resolveDone({
          status: outcomeStatus,
          eventCount: activeRun.getEventCount(),
        });
      } catch (err: unknown) {
        if (activeRun.isSettled) return;

        const msg = err instanceof Error ? err.message : String(err);
        if (!translator.finished) {
          translator.onError(err instanceof Error ? err : new Error(msg));
        }

        seat.status = "error";
        seat.lastSeenAt = new Date().toISOString();
        seat.currentRun = null;

        activeRun.resolveDone({
          status: "failed",
          error: msg,
          eventCount: activeRun.getEventCount(),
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
      const active = seat.currentRun;
      seat.session.cancel();
      // Wait for done promise to settle, with 5s fallback
      let timer: NodeJS.Timeout;
      const timeoutPromise = new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          if (!active.isSettled) {
            seat.status = "idle";
            seat.currentRun = null;
            active.translator.onCancelled(reason);
            active.resolveDone({
              status: "cancelled",
              error: reason,
              eventCount: active.getEventCount(),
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

    const newCwd = opts?.cwd ?? seat.spec.cwd;
    seat.spec.cwd = newCwd;
    (seatHandle.spec as any).cwd = newCwd;

    // Close previous session
    await seat.session.close().catch(() => {});

    // Create fresh ACP session with updated/retained cwd
    const newSession = await seat.client.newSession({
      cwd: newCwd,
      mcpServers: seat.spec.mcpServers,
    });

    newSession.setPermissionPolicy(async (req) => {
      const allowOpt = req.options?.find(
        (o) => o.kind === "allow_always" || o.kind === "allow_once"
      );
      if (allowOpt) {
        return { outcome: "selected", optionId: allowOpt.optionId };
      }
      const firstOpt = req.options?.[0];
      if (firstOpt) {
        return { outcome: "selected", optionId: firstOpt.optionId };
      }
      return { outcome: "cancelled" };
    });

    seat.session = newSession;
    seat.status = "idle";
    seat.lastSeenAt = new Date().toISOString();

    this.eventSink?.({
      type: "seat.ready",
      seatId: seat.spec.seatId,
      sessionRef: newSession.id,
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

    // P2-1: If there is an active run, cancel translator FIRST, then resolve done
    if (seat.currentRun) {
      const active = seat.currentRun;
      seat.currentRun = null;
      active.translator.onCancelled("Seat disposed");
      active.resolveDone({
        status: "cancelled",
        error: "Seat disposed",
        eventCount: active.getEventCount(),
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
      active.translator.onError(
        info.error || new Error(`Process exited with code ${info.code}`)
      );
      active.resolveDone({
        status: "failed",
        error: info.error?.message || `Process exited with code ${info.code}`,
        eventCount: active.getEventCount(),
      });
    }

    this.eventSink?.({
      type: "adapter.warn",
      code: "acp.exit",
      message: `Process for seat ${seatId} exited: code=${info.code}, signal=${info.signal}`,
    });
  }
}
