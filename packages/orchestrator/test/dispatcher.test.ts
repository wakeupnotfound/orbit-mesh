import { describe, it, expect } from "vitest";
import { FakeAdapter } from "@orbit/adapter-sdk";
import { TaskEnvelopeSchema } from "@orbit/protocol";
import { EventBus } from "../src/bus.js";
import { SeatRegistry } from "../src/registry.js";
import { Dispatcher } from "../src/dispatcher.js";
import { QueueFullError } from "../src/errors.js";
import type { SeatEntry, TaskRecord } from "../src/types.js";

function setupEnvironment(options = {}) {
  const bus = new EventBus();
  const registry = new SeatRegistry();
  const adapter = new FakeAdapter("codex", { delayMs: 40 });
  adapter.onEvent((e) => bus.emit(e));

  registry.registerAdapter("fake-adapter", adapter);

  const makeSeat = (seatId: string): SeatEntry => ({
    seatId,
    harness: "codex",
    role: "worker",
    adapterId: "fake-adapter",
    handle: { spec: { seatId, harness: "codex", cwd: "/tmp" }, handleId: seatId },
    status: "idle",
    lastSeenAt: new Date().toISOString(),
  });

  registry.addSeat(makeSeat("agent://codex/worker-1"));
  registry.addSeat(makeSeat("agent://codex/worker-2"));
  registry.addSeat(makeSeat("agent://codex/worker-3"));

  const dispatcher = new Dispatcher(registry, bus, options);
  return { bus, registry, adapter, dispatcher };
}

function makeTaskRecord(taskId: string, seatId: string, parentTaskId: string | null = null, deadlineMs = 600000): TaskRecord {
  return {
    envelope: TaskEnvelopeSchema.parse({
      taskId,
      parentTaskId,
      from: "agent://codex/lead",
      to: seatId,
      intent: "delegate",
      goal: `Execute ${taskId}`,
      createdAt: new Date().toISOString(),
      constraints: { deadlineMs, maxHops: 2 },
    }),
    parentTaskId,
    state: "queued",
    createdAt: new Date().toISOString(),
  };
}

describe("Dispatcher (B1-4, B1-5, B1-6, B1-7)", () => {
  it("B1-4: serializes tasks to the same seat without SeatBusyError and limits queue capacity", async () => {
    const { dispatcher } = setupEnvironment({ maxQueuePerSeat: 2 });

    const seatId = "agent://codex/worker-1";
    const t1 = makeTaskRecord("t1", seatId);
    const t2 = makeTaskRecord("t2", seatId);
    const t3 = makeTaskRecord("t3", seatId);

    // Submit 3 tasks to the same seat: t1 runs, t2 and t3 wait in queue (queue length = 2)
    const p1 = dispatcher.submit(t1);
    const p2 = dispatcher.submit(t2);
    const p3 = dispatcher.submit(t3);

    const statsAfter3 = dispatcher.stats();
    expect(statsAfter3.running).toBe(1);
    expect(statsAfter3.queued).toBe(2);
    expect(statsAfter3.seatsBusy).toBe(1);

    // Exceeding maxQueuePerSeat throws QueueFullError
    const tOverflow = makeTaskRecord("tOverflow", seatId);
    await expect(dispatcher.submit(tOverflow)).rejects.toThrowError(QueueFullError);

    // Wait for all 3 to finish
    await Promise.all([p1, p2, p3]);
    const r1 = await dispatcher.awaitResult("t1");
    const r2 = await dispatcher.awaitResult("t2");
    const r3 = await dispatcher.awaitResult("t3");

    expect(r1.status).toBe("ok");
    expect(r2.status).toBe("ok");
    expect(r3.status).toBe("ok");

    expect(dispatcher.stats().running).toBe(0);
    expect(dispatcher.stats().queued).toBe(0);
  });

  it("B1-4: enforces globalConcurrency limit across different seats", async () => {
    // globalConcurrency = 2
    const { dispatcher } = setupEnvironment({ globalConcurrency: 2 });

    const t1 = makeTaskRecord("t1", "agent://codex/worker-1");
    const t2 = makeTaskRecord("t2", "agent://codex/worker-2");
    const t3 = makeTaskRecord("t3", "agent://codex/worker-3");

    dispatcher.submit(t1);
    dispatcher.submit(t2);
    dispatcher.submit(t3);

    // At most 2 can run concurrently
    expect(dispatcher.stats().running).toBe(2);
    expect(dispatcher.stats().queued).toBe(1);

    const res = await dispatcher.awaitResult("t3");
    expect(res.status).toBe("ok");
  });

  it("B1-5: deadline triggers interrupt and transitions state to timeout", async () => {
    const bus = new EventBus();
    const registry = new SeatRegistry();
    // Adapter that hangs indefinitely
    const adapter = new FakeAdapter("codex", { hang: true });
    adapter.onEvent((e) => bus.emit(e));
    registry.registerAdapter("fake", adapter);

    registry.addSeat({
      seatId: "agent://codex/worker-1",
      harness: "codex",
      role: "worker",
      adapterId: "fake",
      handle: { spec: { seatId: "agent://codex/worker-1", harness: "codex", cwd: "/tmp" }, handleId: "h1" },
      status: "idle",
      lastSeenAt: new Date().toISOString(),
    });

    const dispatcher = new Dispatcher(registry, bus);

    // Deadline 50ms
    const t1 = makeTaskRecord("t_timeout", "agent://codex/worker-1", null, 50);
    dispatcher.submit(t1);

    // Within 250ms, status transitions to timeout
    const res = await dispatcher.awaitResult("t_timeout", 300);
    expect(res.status).toBe("failed"); // timeout maps to failed in TaskResult
    expect(t1.state).toBe("timeout");
    expect(t1.error).toContain("Deadline exceeded");
  });

  it("B1-6: cancel cascades to all descendant tasks in queue and running", async () => {
    const { dispatcher } = setupEnvironment({ globalConcurrency: 1 });

    const parent = makeTaskRecord("p", "agent://codex/worker-1");
    const child1 = makeTaskRecord("c1", "agent://codex/worker-1", "p");
    const child2 = makeTaskRecord("c2", "agent://codex/worker-2", "c1");

    dispatcher.submit(parent);
    dispatcher.submit(child1);
    dispatcher.submit(child2);

    // Cancel root parent
    await dispatcher.cancel("p", "User requested abort");

    expect(parent.state).toBe("cancelled");
    expect(child1.state).toBe("cancelled");
    expect(child2.state).toBe("cancelled");

    const resP = await dispatcher.awaitResult("p");
    const resC1 = await dispatcher.awaitResult("c1");
    const resC2 = await dispatcher.awaitResult("c2");

    expect(resP.status).toBe("cancelled");
    expect(resC1.status).toBe("cancelled");
    expect(resC2.status).toBe("cancelled");

    expect(dispatcher.stats().running).toBe(0);
    expect(dispatcher.stats().queued).toBe(0);
  });

  it("B1-7: captures resultText from text.delta assistant chunks up to 8KB", async () => {
    const bus = new EventBus();
    const registry = new SeatRegistry();
    const adapter = new FakeAdapter("codex", {
      onExecute: (task, emit) => {
        emit({ type: "text.delta", channel: "assistant", text: "Part 1. " } as any);
        emit({ type: "text.delta", channel: "thought", text: "Secret thinking." } as any);
        emit({ type: "text.delta", channel: "assistant", text: "Part 2." } as any);
      },
    });
    adapter.onEvent((e) => bus.emit(e));
    registry.registerAdapter("fake", adapter);
    registry.addSeat({
      seatId: "agent://codex/worker-1",
      harness: "codex",
      role: "worker",
      adapterId: "fake",
      handle: { spec: { seatId: "agent://codex/worker-1", harness: "codex", cwd: "/tmp" }, handleId: "h1" },
      status: "idle",
      lastSeenAt: new Date().toISOString(),
    });

    const dispatcher = new Dispatcher(registry, bus);
    const task = makeTaskRecord("t_text", "agent://codex/worker-1");

    dispatcher.submit(task);
    const res = await dispatcher.awaitResult("t_text");

    expect(res.status).toBe("ok");
    expect(res.resultText).toBe("Part 1. Part 2.");
    expect(res.resultText).not.toContain("Secret thinking");
  });

  it("awaitResult timeout rejects caller while task continues running in background", async () => {
    const { dispatcher, adapter } = setupEnvironment();
    adapter.behavior = { delayMs: 100, resultText: "Background finished" };

    const task = makeTaskRecord("t_async", "agent://codex/worker-1");
    dispatcher.submit(task);

    // Caller awaits with 20ms timeout -> throws timeout
    await expect(dispatcher.awaitResult("t_async", 20)).rejects.toThrow(/awaitResult timed out/);

    // But the task is still running!
    expect(task.state).toBe("running");

    // Later when completed, second awaitResult gets the successful result
    await new Promise((r) => setTimeout(r, 120));
    const laterRes = await dispatcher.awaitResult("t_async");
    expect(laterRes.status).toBe("ok");
    expect(laterRes.resultText).toBe("Background finished");
  });

  it("probe S1: cancelling a queued task resolves submit() promise without hanging", async () => {
    // globalConcurrency 1: t1 runs, t2 is queued
    const { dispatcher } = setupEnvironment({ globalConcurrency: 1 });

    const t1 = makeTaskRecord("t_run", "agent://codex/worker-1");
    const t2 = makeTaskRecord("t_queued", "agent://codex/worker-2");

    dispatcher.submit(t1);
    const submitPromise2 = dispatcher.submit(t2);

    expect(t2.state).toBe("queued");

    // Cancel t2 while it is still in the queue
    await dispatcher.cancel("t_queued", "Cancelled in queue");

    // submitPromise2 MUST settle and return a RunHandle
    const handle2 = await submitPromise2;
    expect(handle2).toBeDefined();
    expect(handle2.taskId).toBe("t_queued");

    const outcome2 = await handle2.done;
    expect(outcome2.status).toBe("cancelled");
  });

  it("probe S3: slow interrupt does not prematurely free seat slot or kill next queued task with SeatBusyError", async () => {
    const bus = new EventBus();
    const registry = new SeatRegistry();
    // FakeAdapter with a slow interrupt (200ms delay)
    const adapter = new FakeAdapter("codex", {
      hang: true,
      interruptDelayMs: 200,
    });
    adapter.onEvent((e) => bus.emit(e));
    registry.registerAdapter("slow-adapter", adapter);

    registry.addSeat({
      seatId: "agent://codex/worker-1",
      harness: "codex",
      role: "worker",
      adapterId: "slow-adapter",
      handle: { spec: { seatId: "agent://codex/worker-1", harness: "codex", cwd: "/tmp" }, handleId: "h1" },
      status: "idle",
      lastSeenAt: new Date().toISOString(),
    });

    const dispatcher = new Dispatcher(registry, bus);

    const taskA = makeTaskRecord("taskA", "agent://codex/worker-1");
    const taskB = makeTaskRecord("taskB", "agent://codex/worker-1");

    // Submit A (runs and hangs)
    const handleA = await dispatcher.submit(taskA);

    // Submit B (queued behind A on same seat)
    const handleBPromise = dispatcher.submit(taskB);

    // Now cancel task A: adapter takes 200ms to interrupt
    const cancelPromise = dispatcher.cancel("taskA", "User cancelled task A");

    // Once task A's slow interrupt settles, adapter behavior is changed for task B to succeed
    adapter.behavior = { hang: false, delayMs: 10, resultText: "Task B finished cleanly" };

    await cancelPromise;
    const outcomeA = await handleA.done;
    expect(outcomeA.status).toBe("cancelled");

    // Task B must NOT fail with SeatBusyError! It must run to completion!
    const handleB = await handleBPromise;
    const outcomeB = await handleB.done;
    expect(outcomeB.status).toBe("ok");

    const resultB = await dispatcher.awaitResult("taskB");
    expect(resultB.status).toBe("ok");
    expect(resultB.resultText).toBe("Task B finished cleanly");
  });

  it("defers onSeatChange after run.finished usage updates so frame seqs stay strictly monotonic, and executes onSeatIdle reload before next task", async () => {
    const bus = new EventBus();
    const registry = new SeatRegistry();
    const adapter = new FakeAdapter("codex", {
      delayMs: 15,
      resultText: "done",
    });
    adapter.onEvent((e) => bus.emit(e));
    registry.registerAdapter("adapter-1", adapter);

    const timeline: Array<{ kind: string; seq: number }> = [];
    registry.onSeatChange = () => {
      timeline.push({ kind: "seat", seq: bus.nextSeq() });
    };

    registry.addSeat({
      seatId: "agent://codex/worker-1",
      harness: "codex",
      role: "worker",
      adapterId: "adapter-1",
      handle: { spec: { seatId: "agent://codex/worker-1", harness: "codex", cwd: "/tmp" }, handleId: "h1" },
      status: "idle",
      lastSeenAt: new Date().toISOString(),
    });

    const reloadOrder: string[] = [];
    const dispatcher = new Dispatcher(registry, bus);
    dispatcher.onSeatIdle = async (seatId) => {
      const seat = registry.get(seatId);
      if (seat?.pendingReload) {
        seat.pendingReload = false;
        reloadOrder.push(`reloaded:${seatId}`);
      }
    };

    // Downstream bus subscriber (simulating ws.ts + journal)
    bus.subscribe((event, seq) => {
      timeline.push({ kind: event.type, seq });
      if (event.type === "run.started") {
        reloadOrder.push(`started:${event.taskId}`);
      }
    });

    const t1 = makeTaskRecord("t_first", "agent://codex/worker-1");
    const t2 = makeTaskRecord("t_second", "agent://codex/worker-1");

    const h1 = await dispatcher.submit(t1);
    // Mark pendingReload while seat is busy running t_first
    registry.get("agent://codex/worker-1")!.pendingReload = true;
    const h2Promise = dispatcher.submit(t2);

    await h1.done;
    const h2 = await h2Promise;
    await h2.done;

    // Every emitted frame seq recorded in timeline must be strictly increasing (zero inversions!)
    for (let i = 1; i < timeline.length; i++) {
      expect(timeline[i]!.seq).toBeGreaterThan(timeline[i - 1]!.seq);
    }

    // Deferred reload must have run strictly after t_first started and strictly before t_second started
    expect(reloadOrder).toEqual([
      "started:t_first",
      "reloaded:agent://codex/worker-1",
      "started:t_second",
    ]);
  });

});
