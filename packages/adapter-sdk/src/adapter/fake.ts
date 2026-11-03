import type {
  AgentEvent,
  HarnessKind,
  RunStatus,
  SeatStatus,
  TaskEnvelope,
} from "@orbit/protocol";
import { SeatBusyError, SeatDisposedError } from "./errors.js";
import type {
  AgentAdapter,
  HarnessCapabilities,
  RunHandle,
  RunOutcome,
  SeatHandle,
  SeatHealth,
  SeatSpec,
} from "./types.js";

export interface FakeAdapterBehavior {
  delayMs?: number;
  interruptDelayMs?: number;
  resultText?: string;
  status?: RunStatus;
  error?: string;
  hang?: boolean;
  onExecute?: (task: TaskEnvelope, emit: (event: AgentEvent) => void) => Promise<void> | void;
}

interface FakeSeatRecord {
  spec: SeatSpec;
  status: SeatStatus;
  isDisposed: boolean;
  activeRun: {
    runId: string;
    resolveDone: (outcome: RunOutcome) => void;
    eventCount: number;
  } | null;
}

export class FakeAdapter implements AgentAdapter {
  readonly kind: HarnessKind | "acp";
  private eventSink?: (event: AgentEvent) => void;
  private readonly seats = new Map<string, FakeSeatRecord>();
  public behavior: FakeAdapterBehavior;

  constructor(kind: HarnessKind = "codex", behavior: FakeAdapterBehavior = {}) {
    this.kind = kind;
    this.behavior = behavior;
  }

  onEvent(sink: (event: AgentEvent) => void): void {
    this.eventSink = sink;
  }

  async probe(): Promise<HarnessCapabilities> {
    return {
      streaming: "delta",
      resume: true,
      interrupt: true,
      approvals: "native",
      structuredReport: false,
      transport: "jsonrpc",
      verifiedAt: new Date().toISOString(),
      reportsUsage: true,
    };
  }

  async createSeat(spec: SeatSpec): Promise<SeatHandle> {
    if (this.seats.has(spec.seatId)) {
      await this.dispose({ spec, handleId: spec.seatId });
    }

    const record: FakeSeatRecord = {
      spec,
      status: "idle",
      isDisposed: false,
      activeRun: null,
    };
    this.seats.set(spec.seatId, record);

    this.eventSink?.({
      type: "seat.ready",
      seatId: spec.seatId,
      sessionRef: `fake-session-${Date.now()}`,
    });

    return {
      spec,
      handleId: spec.seatId,
    };
  }

  async submit(seatHandle: SeatHandle, task: TaskEnvelope): Promise<RunHandle> {
    let seat = this.seats.get(seatHandle.spec.seatId);
    if (seat?.isDisposed) {
      throw new SeatDisposedError(`Seat ${seatHandle.spec.seatId} is disposed`);
    }
    if (!seat) {
      await this.createSeat(seatHandle.spec);
      seat = this.seats.get(seatHandle.spec.seatId)!;
    }

    if (seat.status === "working" || seat.activeRun !== null) {
      throw new SeatBusyError(`Seat ${seatHandle.spec.seatId} is busy`);
    }

    seat.status = "working";
    const runId = `${task.taskId}_${Date.now()}`;

    let resolveDone!: (outcome: RunOutcome) => void;
    const donePromise = new Promise<RunOutcome>((resolve) => {
      resolveDone = resolve;
    });

    let eventCount = 0;
    const emit = (e: AgentEvent) => {
      eventCount++;
      const eventWithRunId: AgentEvent = {
        ...e,
        runId: "runId" in e && e.runId ? e.runId : runId,
      } as AgentEvent;
      this.eventSink?.(eventWithRunId);
      if (e.type === "approval.requested") {
        seat.status = "waiting";
      }
    };

    const activeRun = {
      runId,
      resolveDone: (outcome: RunOutcome) => {
        resolveDone({ ...outcome, eventCount });
      },
      eventCount,
    };
    seat.activeRun = activeRun;

    (async () => {
      emit({ type: "run.started", runId, taskId: task.taskId, seatId: seat.spec.seatId });

      if (this.behavior.hang) {
        // Deliberately hang until interrupted
        return;
      }

      if (this.behavior.delayMs) {
        await new Promise((r) => setTimeout(r, this.behavior.delayMs));
      }

      if (seat.activeRun !== activeRun) {
        return;
      }

      if (this.behavior.onExecute) {
        try {
          await this.behavior.onExecute(task, emit);
        } catch (err: any) {
          emit({
            type: "run.finished",
            runId,
            status: "failed",
            error: err.message,
          });
          seat.status = "error";
          seat.activeRun = null;
          activeRun.resolveDone({
            status: "failed",
            error: err.message,
            eventCount,
          });
          return;
        }
      } else {
        const text = this.behavior.resultText ?? `Completed: ${task.goal}`;
        emit({
          type: "text.delta",
          runId,
          channel: "assistant",
          text,
        });
      }

      const status = this.behavior.status ?? "ok";
      emit({
        type: "run.finished",
        runId,
        status,
        ...(this.behavior.error ? { error: this.behavior.error } : {}),
      });

      seat.status = status === "failed" ? "error" : "idle";
      seat.activeRun = null;
      activeRun.resolveDone({
        status,
        error: this.behavior.error,
        eventCount,
      });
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

    if (seat.activeRun && seat.activeRun.runId === run.runId) {
      const active = seat.activeRun;

      if (this.behavior.interruptDelayMs) {
        await new Promise((r) => setTimeout(r, this.behavior.interruptDelayMs));
      }

      seat.activeRun = null;
      seat.status = "idle";

      this.eventSink?.({
        type: "run.finished",
        runId: run.runId,
        status: "cancelled",
        error: reason,
      });

      active.resolveDone({
        status: "cancelled",
        error: reason,
        eventCount: active.eventCount,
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
    return {
      alive: true,
      status: seat.status,
      lastSeenAt: new Date().toISOString(),
    };
  }

  async resetHarnessSession(seatHandle: SeatHandle, opts?: { cwd?: string }): Promise<void> {
    const seat = this.seats.get(seatHandle.spec.seatId);
    if (!seat || seat.isDisposed) {
      throw new SeatDisposedError(`Seat ${seatHandle.spec.seatId} is disposed`);
    }

    if (seat.status === "working" || seat.activeRun !== null) {
      throw new SeatBusyError(`Seat ${seatHandle.spec.seatId} is busy with another run`);
    }

    if (opts?.cwd) {
      seat.spec.cwd = opts.cwd;
      (seatHandle.spec as any).cwd = opts.cwd;
    }

    seat.status = "idle";
    this.eventSink?.({
      type: "seat.ready",
      seatId: seat.spec.seatId,
      sessionRef: `fake-session-${Date.now()}`,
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

    if (seat.activeRun) {
      const active = seat.activeRun;
      seat.activeRun = null;
      this.eventSink?.({
        type: "run.finished",
        runId: active.runId,
        status: "cancelled",
        error: "Seat disposed",
      });
      active.resolveDone({
        status: "cancelled",
        error: "Seat disposed",
        eventCount: active.eventCount,
      });
    }
  }
}
