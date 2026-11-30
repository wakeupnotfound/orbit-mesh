import type { AgentAdapter, RunHandle } from "@orbit/adapter-sdk";
import type { AgentEvent, RunStatus } from "@orbit/protocol";
import type { EventBus } from "./bus.js";
import { QueueFullError } from "./errors.js";
import type { SeatRegistry } from "./registry.js";
import type { TaskRecord, TaskResult } from "./types.js";

export interface DispatcherOptions {
  globalConcurrency?: number; // default 4
  maxQueuePerSeat?: number; // default 8
}

interface ActiveRunContext {
  task: TaskRecord;
  adapter: AgentAdapter;
  runHandle: RunHandle;
  deadlineTimer?: NodeJS.Timeout;
}

export class Dispatcher {
  private readonly registry: SeatRegistry;
  private readonly bus: EventBus;
  private readonly globalConcurrency: number;
  private readonly maxQueuePerSeat: number;

  private readonly seatQueues = new Map<string, TaskRecord[]>();
  private readonly tasks = new Map<string, TaskRecord>();
  private readonly activeRunsBySeat = new Map<string, ActiveRunContext>();
  private readonly activeRunsByTask = new Map<string, ActiveRunContext>();
  private readonly reloadingSeats = new Set<string>();
  private readonly runIdToTaskId = new Map<string, string>();
  private readonly finishListeners = new Map<
    string,
    Array<(record: TaskRecord) => void>
  >();

  public onTaskStateChange?: (task: TaskRecord) => void;
  public onSeatIdle?: (seatId: string) => Promise<void> | void;

  constructor(
    registry: SeatRegistry,
    bus: EventBus,
    options: DispatcherOptions = {}
  ) {
    this.registry = registry;
    this.bus = bus;
    this.globalConcurrency = options.globalConcurrency ?? 4;
    this.maxQueuePerSeat = options.maxQueuePerSeat ?? 8;

    this.subscribeToEventBus();
  }

  private subscribeToEventBus(): void {
    this.bus.subscribe((event: AgentEvent) => {
      if (event.type === "run.started") {
        this.runIdToTaskId.set(event.runId, event.taskId);
        const ctx = this.activeRunsByTask.get(event.taskId);
        if (ctx) {
          ctx.task.runId = event.runId;
        }
      } else if (event.type === "text.delta") {
        if (!event.channel || event.channel === "assistant") {
          const taskId = this.runIdToTaskId.get(event.runId);
          const ctx = taskId ? this.activeRunsByTask.get(taskId) : undefined;
          if (ctx) {
            const current = ctx.task.resultText ?? "";
            if (current.length < 8192) {
              const remaining = 8192 - current.length;
              if (event.text.length > remaining) {
                (ctx.task as any).truncated = true;
              }
              ctx.task.resultText = current + event.text.slice(0, remaining);
            } else {
              (ctx.task as any).truncated = true;
            }
          }
        }
      } else if (event.type === "run.finished") {
        const taskId = this.runIdToTaskId.get(event.runId);
        const task = taskId ? this.tasks.get(taskId) : undefined;
        if (task && event.usage) {
          const seat = this.registry.get(task.envelope.to);
          if (seat) {
            seat.contextUsed = event.usage.contextUsed ?? seat.contextUsed;
            seat.contextSize = event.usage.contextSize ?? seat.contextSize;
            // Defer seat frame emission so run.finished (seq N) always journals & broadcasts
            // strictly before the derived seat update (seq N+1).
            queueMicrotask(() => {
              this.registry.onSeatChange?.(seat);
            });
          }
        }
      } else if (event.type === "adapter.warn" && event.code === "harness.model_detected" && event.runId) {
        const taskId = this.runIdToTaskId.get(event.runId);
        const task = taskId ? this.tasks.get(taskId) : undefined;
        if (task) {
          const seat = this.registry.get(task.envelope.to);
          if (seat) {
            seat.actualModel = event.message;
            queueMicrotask(() => {
              this.registry.onSeatChange?.(seat);
            });
          }
        }
      }
    });
  }

  listTasks(): TaskRecord[] {
    return Array.from(this.tasks.values());
  }

  getTask(taskId: string): TaskRecord | undefined {
    return this.tasks.get(taskId);
  }

  currentTaskOfSeat(seatId: string): string | undefined {
    return this.activeRunsBySeat.get(seatId)?.task.envelope.taskId;
  }

  stats(): { queued: number; running: number; seatsBusy: number } {
    let queued = 0;
    for (const q of this.seatQueues.values()) {
      queued += q.length;
    }
    const running = this.activeRunsByTask.size;
    const seatsBusy = this.activeRunsBySeat.size;
    return { queued, running, seatsBusy };
  }

  async submit(task: TaskRecord): Promise<RunHandle> {
    const seatId = task.envelope.to;
    this.tasks.set(task.envelope.taskId, task);

    let queue = this.seatQueues.get(seatId);
    if (!queue) {
      queue = [];
      this.seatQueues.set(seatId, queue);
    }

    if (queue.length >= this.maxQueuePerSeat) {
      throw new QueueFullError(
        `Queue is full for seat ${seatId} (limit ${this.maxQueuePerSeat})`,
        seatId
      );
    }

    task.state = "queued";
    task.deadlineAt =
      Date.now() + (task.envelope.constraints.deadlineMs ?? 15 * 60_000);

    // Return a proxy RunHandle that resolves when task is dispatched & finished
    let resolveRunHandle!: (handle: RunHandle) => void;
    const runHandlePromise = new Promise<RunHandle>((resolve) => {
      resolveRunHandle = resolve;
    });

    (task as any)._resolveRunHandle = resolveRunHandle;

    queue.push(task);
    this.onTaskStateChange?.(task);
    this.schedule();

    return runHandlePromise;
  }

  private schedule(): void {
    if (this.activeRunsByTask.size >= this.globalConcurrency) {
      return;
    }

    for (const [seatId, queue] of this.seatQueues.entries()) {
      if (this.activeRunsByTask.size >= this.globalConcurrency) {
        break;
      }

      if (queue.length === 0) {
        continue;
      }

      // Check if seat already has a running task or is mid-reload (per-seat single flight)
      if (this.activeRunsBySeat.has(seatId) || this.reloadingSeats.has(seatId)) {
        continue;
      }

      const seatEntry = this.registry.get(seatId);
      if (seatEntry && (seatEntry.disabled || seatEntry.status === "offline")) {
        const failReason = seatEntry.disabled
          ? `Seat ${seatId} is currently disabled (禁止调用)`
          : `Seat ${seatId} is offline`;
        while (queue.length > 0) {
          const rejectedTask = queue.shift()!;
          this.finishTask(rejectedTask, "failed", failReason);
        }
        continue;
      }

      const task = queue.shift()!;
      task.state = "running";
      task.startedAt = new Date().toISOString();
      task.deadlineAt =
        Date.now() + (task.envelope.constraints.deadlineMs ?? 15 * 60_000);
      this.onTaskStateChange?.(task);

      const runCtx: any = {
        task,
        adapter: null,
        runHandle: null,
      };

      this.activeRunsBySeat.set(seatId, runCtx);
      this.activeRunsByTask.set(task.envelope.taskId, runCtx);

      this.dispatchTask(task, runCtx);
    }
  }

  private async dispatchTask(
    task: TaskRecord,
    runCtx: ActiveRunContext
  ): Promise<void> {
    const seatId = task.envelope.to;
    const seatEntry = this.registry.get(seatId);
    if (!seatEntry) {
      this.activeRunsBySeat.delete(seatId);
      this.activeRunsByTask.delete(task.envelope.taskId);
      this.finishTask(task, "failed", `Seat ${seatId} not found in registry`);
      this.schedule();
      return;
    }

    if (seatEntry.disabled || seatEntry.status === "offline") {
      this.activeRunsBySeat.delete(seatId);
      this.activeRunsByTask.delete(task.envelope.taskId);
      this.finishTask(
        task,
        "failed",
        seatEntry.disabled
          ? `Seat ${seatId} is currently disabled (禁止调用)`
          : `Seat ${seatId} is offline`
      );
      this.schedule();
      return;
    }

    const adapter = this.registry.getAdapter(seatEntry.adapterId);
    if (!adapter) {
      this.activeRunsBySeat.delete(seatId);
      this.activeRunsByTask.delete(task.envelope.taskId);
      this.finishTask(
        task,
        "failed",
        `Adapter ${seatEntry.adapterId} not found`
      );
      this.schedule();
      return;
    }

    let runHandle: RunHandle;
    try {
      runHandle = await adapter.submit(seatEntry.handle, task.envelope);
    } catch (err: any) {
      this.activeRunsBySeat.delete(seatId);
      this.activeRunsByTask.delete(task.envelope.taskId);
      this.finishTask(task, "failed", err.message);
      this.schedule();
      return;
    }

    task.runId = runHandle.runId;
    runCtx.adapter = adapter;
    runCtx.runHandle = runHandle;

    if ((task as any)._resolveRunHandle) {
      (task as any)._resolveRunHandle(runHandle);
    }

    // Deadline handling
    const remainingTime = Math.max(0, (task.deadlineAt ?? 0) - Date.now());
    runCtx.deadlineTimer = setTimeout(() => {
      this.handleTimeout(task, runCtx);
    }, remainingTime);

    runHandle.done
      .then((outcome) => {
        if (task.state === "running") {
          const status = outcome.status === "ok" ? "done" : outcome.status;
          this.finishTask(task, status as any, outcome.error);
        }
      })
      .catch((err) => {
        if (task.state === "running") {
          this.finishTask(task, "failed", err.message);
        }
      })
      .finally(() => {
        if (runCtx.deadlineTimer) {
          clearTimeout(runCtx.deadlineTimer);
        }
        this.activeRunsBySeat.delete(seatId);
        this.activeRunsByTask.delete(task.envelope.taskId);
        if (this.onSeatIdle) {
          this.reloadingSeats.add(seatId);
          Promise.resolve(this.onSeatIdle(seatId))
            .catch(() => {})
            .finally(() => {
              this.reloadingSeats.delete(seatId);
              this.schedule();
            });
        } else {
          this.schedule();
        }
      });
  }

  private handleTimeout(task: TaskRecord, ctx: ActiveRunContext): void {
    if (task.state !== "running") return;
    this.finishTask(task, "timeout", "Deadline exceeded");
    ctx.adapter?.interrupt(ctx.runHandle, "Deadline exceeded").catch(() => {});
    // Cascade cancel children
    this.cascadeCancelChildren(task.envelope.taskId, "Parent task timed out");
  }

  private finishTask(
    task: TaskRecord,
    state: TaskRecord["state"],
    error?: string
  ): void {
    if (
      task.state === "done" ||
      task.state === "failed" ||
      task.state === "cancelled" ||
      task.state === "timeout"
    ) {
      return; // Already in terminal state
    }

    const ctx = this.activeRunsByTask.get(task.envelope.taskId);
    if (ctx?.deadlineTimer) {
      clearTimeout(ctx.deadlineTimer);
    }

    // S3: Do NOT delete activeRunsBySeat here! Seat slot must only be released
    // when the underlying runHandle.done settles in finally(), preventing premature
    // dispatch of the next queued task while interrupt is still in progress.
    // But activeRunsByTask is deleted here so running task count reflects completion.
    this.activeRunsByTask.delete(task.envelope.taskId);

    task.state = state;
    task.finishedAt = new Date().toISOString();
    if (error) {
      task.error = error;
    }
    this.onTaskStateChange?.(task);

    // S1: If task was cancelled while still queued, resolve its submit() runHandle promise
    if ((task as any)._resolveRunHandle) {
      const dummyOutcomeStatus = state === "done" ? "ok" : state;
      const dummyHandle: RunHandle = {
        runId: task.runId ?? `${task.envelope.taskId}_unstarted`,
        taskId: task.envelope.taskId,
        seatId: task.envelope.to,
        done: Promise.resolve({
          status: dummyOutcomeStatus as any,
          error,
          eventCount: 0,
        }),
      };
      (task as any)._resolveRunHandle(dummyHandle);
      delete (task as any)._resolveRunHandle;
    }

    const listeners = this.finishListeners.get(task.envelope.taskId);
    if (listeners) {
      this.finishListeners.delete(task.envelope.taskId);
      for (const fn of listeners) {
        try {
          fn(task);
        } catch {
          // Ignore
        }
      }
    }
  }

  async cancel(taskId: string, reason: string): Promise<void> {
    const task = this.tasks.get(taskId);
    if (!task) return;

    // Collect all descendants (DFS/BFS)
    const allToCancel: string[] = [taskId];
    const queue = [taskId];

    while (queue.length > 0) {
      const parentId = queue.shift()!;
      for (const t of this.tasks.values()) {
        if (t.parentTaskId === parentId && !allToCancel.includes(t.envelope.taskId)) {
          allToCancel.push(t.envelope.taskId);
          queue.push(t.envelope.taskId);
        }
      }
    }

    const waitPromises: Promise<unknown>[] = [];
    for (const id of allToCancel) {
      const t = this.tasks.get(id);
      if (!t) continue;

      // If queued in a seat queue, remove it
      for (const q of this.seatQueues.values()) {
        const idx = q.findIndex((item) => item.envelope.taskId === id);
        if (idx !== -1) {
          q.splice(idx, 1);
        }
      }

      // If running, interrupt
      const activeCtx = this.activeRunsByTask.get(id);
      if (activeCtx) {
        if (activeCtx.deadlineTimer) clearTimeout(activeCtx.deadlineTimer);
        if (activeCtx.adapter && activeCtx.runHandle) {
          waitPromises.push(
            activeCtx.adapter.interrupt(activeCtx.runHandle, reason).catch(() => {})
          );
        }
      }

      this.finishTask(t, "cancelled", reason);
    }

    await Promise.all(waitPromises);
    this.schedule();
  }

  private cascadeCancelChildren(parentTaskId: string, reason: string): void {
    for (const t of this.tasks.values()) {
      if (t.parentTaskId === parentTaskId) {
        this.cancel(t.envelope.taskId, reason);
      }
    }
  }

  async awaitResult(taskId: string, timeoutMs = 600_000): Promise<TaskResult> {
    const task = this.tasks.get(taskId);
    if (!task) {
      throw new Error(`Task ${taskId} not found`);
    }

    if (
      task.state === "done" ||
      task.state === "failed" ||
      task.state === "cancelled" ||
      task.state === "timeout"
    ) {
      const status: RunStatus =
        task.state === "done"
          ? "ok"
          : task.state === "cancelled"
          ? "cancelled"
          : "failed";
      return {
        taskId,
        status,
        resultText: task.resultText,
        truncated: Boolean((task as any).truncated),
        error: task.error,
      };
    }

    return new Promise<TaskResult>((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined;

      const onFinish = (rec: TaskRecord) => {
        if (timer) clearTimeout(timer);
        const status: RunStatus =
          rec.state === "done"
            ? "ok"
            : rec.state === "cancelled"
            ? "cancelled"
            : "failed";
        resolve({
          taskId,
          status,
          resultText: rec.resultText,
          truncated: Boolean((rec as any).truncated),
          error: rec.error,
        });
      };

      if (timeoutMs > 0 && timeoutMs !== Infinity) {
        timer = setTimeout(() => {
          const listeners = this.finishListeners.get(taskId);
          if (listeners) {
            const idx = listeners.indexOf(onFinish);
            if (idx !== -1) listeners.splice(idx, 1);
          }
          reject(new Error(`awaitResult timed out for task ${taskId}`));
        }, timeoutMs);
      }

      let listeners = this.finishListeners.get(taskId);
      if (!listeners) {
        listeners = [];
        this.finishListeners.set(taskId, listeners);
      }
      listeners.push(onFinish);
    });
  }
}
