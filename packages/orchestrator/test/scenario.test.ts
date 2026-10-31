import { describe, it, expect } from "vitest";
import { FakeAdapter } from "@orbit/adapter-sdk";
import type { AgentEvent } from "@orbit/protocol";
import { EventBus } from "../src/bus.js";
import { SeatRegistry } from "../src/registry.js";
import { TaskRouter } from "../src/router.js";
import { Dispatcher } from "../src/dispatcher.js";
import type { SeatEntry, TaskRecord } from "../src/types.js";

describe("Scenario Integration Test (Spec §9)", () => {
  it("lead(codex) -> workerA(hermes) -> workerB(codex) with result propagation and gapless event seq", async () => {
    const bus = new EventBus();
    const registry = new SeatRegistry();

    const emittedEvents: Array<{ event: AgentEvent; seq: number }> = [];
    bus.subscribe((event, seq) => {
      emittedEvents.push({ event, seq });
    });

    const leadAdapter = new FakeAdapter("codex");
    leadAdapter.onEvent((e) => bus.emit(e));
    const hermesAdapter = new FakeAdapter("hermes");
    hermesAdapter.onEvent((e) => bus.emit(e));
    const workerBAdapter = new FakeAdapter("codex");
    workerBAdapter.onEvent((e) => bus.emit(e));

    registry.registerAdapter("lead-adapter", leadAdapter);
    registry.registerAdapter("hermes-adapter", hermesAdapter);
    registry.registerAdapter("workerB-adapter", workerBAdapter);

    const makeSeat = (seatId: string, role: "lead" | "worker", adapterId: string): SeatEntry => ({
      seatId,
      harness: role === "lead" ? "codex" : adapterId === "hermes-adapter" ? "hermes" : "codex",
      role,
      adapterId,
      handle: { spec: { seatId, harness: "codex", cwd: "/tmp" }, handleId: seatId },
      status: "idle",
      lastSeenAt: new Date().toISOString(),
    });

    registry.addSeat(makeSeat("agent://codex/lead", "lead", "lead-adapter"));
    registry.addSeat(makeSeat("agent://hermes/worker-a", "worker", "hermes-adapter"));
    registry.addSeat(makeSeat("agent://codex/worker-b", "worker", "workerB-adapter"));

    const router = new TaskRouter(registry);
    const dispatcher = new Dispatcher(registry, bus);

    // workerB returns "3 tests failed"
    workerBAdapter.behavior = {
      delayMs: 20,
      resultText: "3 tests failed",
    };

    // workerA execution delegates to workerB, awaits result, and summarizes it in its own output
    hermesAdapter.behavior = {
      onExecute: async (taskA, emitA) => {
        // workerA delegates subtask to workerB
        const envB = router.createTask({
          from: "agent://hermes/worker-a",
          to: "agent://codex/worker-b",
          intent: "delegate",
          goal: "Run test suite",
          parentTaskId: taskA.taskId,
        });

        const recordB: TaskRecord = {
          envelope: envB,
          parentTaskId: taskA.taskId,
          state: "queued",
          createdAt: envB.createdAt,
        };
        router.registerTaskRecord(recordB);

        // Submit taskB to dispatcher and await result
        dispatcher.submit(recordB);
        const resultB = await dispatcher.awaitResult(envB.taskId, 2000);

        // workerA incorporates workerB's result into its assistant output
        emitA({
          type: "text.delta",
          channel: "assistant",
          text: `Investigation complete: ${resultB.resultText}`,
        } as any);
      },
    };

    // Lead task: Root goal
    const envLead = router.createTask({
      from: "agent://codex/lead",
      to: "agent://codex/lead",
      intent: "delegate",
      goal: "Coordinate project fix",
    });
    const recordLead: TaskRecord = {
      envelope: envLead,
      parentTaskId: null,
      state: "queued",
      createdAt: envLead.createdAt,
    };
    router.registerTaskRecord(recordLead);

    // Lead delegates to workerA
    const envA = router.createTask({
      from: "agent://codex/lead",
      to: "agent://hermes/worker-a",
      intent: "delegate",
      goal: "Analyze test failures",
      parentTaskId: envLead.taskId,
    });
    const recordA: TaskRecord = {
      envelope: envA,
      parentTaskId: envLead.taskId,
      state: "queued",
      createdAt: envA.createdAt,
    };
    router.registerTaskRecord(recordA);

    // Start lead task and subtask A
    dispatcher.submit(recordLead);
    dispatcher.submit(recordA);

    const startTime = Date.now();
    const resultA = await dispatcher.awaitResult(envA.taskId, 3000);
    const duration = Date.now() - startTime;

    // Assertions from Spec §9:
    // 1. lead's awaitResult returns in < 3s
    expect(duration).toBeLessThan(3000);
    if (resultA.status !== "ok") {
      console.log("resultA failed with error:", resultA.error);
    }
    expect(resultA.status).toBe("ok");

    // 2. workerA's resultText contains "3 tests failed"
    expect(resultA.resultText).toContain("3 tests failed");

    // 3. All tasks states are "done"
    const resultLead = await dispatcher.awaitResult(envLead.taskId);
    expect(resultLead.status).toBe("ok");
    expect(recordLead.state).toBe("done");
    expect(recordA.state).toBe("done");

    const recordB = Array.from((router as any).tasks.values()).find(
      (t: any) => t.envelope.to === "agent://codex/worker-b"
    ) as TaskRecord;
    expect(recordB).toBeDefined();
    expect(recordB.state).toBe("done");

    // 4. Event seq numbers are strictly continuous with no gaps
    const seqs = emittedEvents.map((item) => item.seq);
    expect(seqs.length).toBeGreaterThan(0);
    for (let i = 0; i < seqs.length; i++) {
      expect(seqs[i]).toBe(i + 1);
    }
  });
});
