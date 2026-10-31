import { describe, it, expect } from "vitest";
import { SeatRegistry } from "../src/registry.js";
import { TaskRouter } from "../src/router.js";
import {
  CycleError,
  HopLimitError,
  NotLeadError,
  UnknownSeatError,
} from "../src/errors.js";
import type { SeatEntry, TaskRecord } from "../src/types.js";

function setupRegistry(): SeatRegistry {
  const reg = new SeatRegistry();
  const makeSeat = (seatId: string, role: "lead" | "worker"): SeatEntry => ({
    seatId,
    harness: "codex",
    role,
    adapterId: "adapter-1",
    handle: { spec: { seatId, harness: "codex", cwd: "/tmp" }, handleId: seatId },
    status: "idle",
    lastSeenAt: new Date().toISOString(),
  });

  reg.addSeat(makeSeat("agent://codex/lead", "lead"));
  reg.addSeat(makeSeat("agent://hermes/worker-1", "worker"));
  reg.addSeat(makeSeat("agent://hermes/worker-2", "worker"));
  reg.addSeat(makeSeat("agent://claude/worker-3", "worker"));
  return reg;
}

describe("TaskRouter (B1-3)", () => {
  it("rule 1: rejects when target is unregistered or sender is not lead", () => {
    const reg = setupRegistry();
    const router = new TaskRouter(reg);

    // Target unregistered
    expect(() =>
      router.createTask({
        from: "agent://codex/lead",
        to: "agent://unknown/worker",
        intent: "delegate",
        goal: "task 1",
      })
    ).toThrowError(UnknownSeatError);

    // Sender not lead
    expect(() =>
      router.createTask({
        from: "agent://hermes/worker-1",
        to: "agent://hermes/worker-2",
        intent: "delegate",
        goal: "task 2",
      })
    ).toThrowError(NotLeadError);
  });

  it("rule 2: idempotency returns exact same TaskEnvelope without recreating", () => {
    const reg = setupRegistry();
    const router = new TaskRouter(reg);

    const input = {
      from: "agent://codex/lead",
      to: "agent://hermes/worker-1",
      intent: "delegate" as const,
      goal: "幂等任务",
      parentTaskId: null,
    };

    const envelope1 = router.createTask(input);
    const envelope2 = router.createTask(input);

    expect(envelope1).toBe(envelope2);
    expect(envelope1.taskId).toBe(envelope2.taskId);
    expect(envelope1.idempotencyKey).toBe(envelope2.idempotencyKey);
  });

  it("rule 3: detects cycles across delegation chain A -> B -> C -> A and includes full chain in error", () => {
    const reg = setupRegistry();
    const router = new TaskRouter(reg);

    // Task 1: lead -> worker-1
    const env1 = router.createTask({
      from: "agent://codex/lead",
      to: "agent://hermes/worker-1",
      intent: "delegate",
      goal: "Step 1",
      constraints: { maxHops: 5 },
    });
    router.registerTaskRecord({
      envelope: env1,
      parentTaskId: null,
      state: "running",
      createdAt: env1.createdAt,
    });

    // Task 2: worker-1 delegates to worker-2
    const env2 = router.createTask({
      from: "agent://hermes/worker-1",
      to: "agent://hermes/worker-2",
      intent: "delegate",
      goal: "Step 2",
      parentTaskId: env1.taskId,
      constraints: { maxHops: 5 },
    });
    // Record env2 as if worker-1 delegated to worker-2
    router.registerTaskRecord({
      envelope: { ...env2, from: "agent://hermes/worker-1" },
      parentTaskId: env1.taskId,
      state: "running",
      createdAt: env2.createdAt,
    });

    // Task 3: worker-2 delegates to worker-3
    const env3 = router.createTask({
      from: "agent://hermes/worker-2",
      to: "agent://claude/worker-3",
      intent: "delegate",
      goal: "Step 3",
      parentTaskId: env2.taskId,
      constraints: { maxHops: 5 },
    });
    router.registerTaskRecord({
      envelope: { ...env3, from: "agent://hermes/worker-2" },
      parentTaskId: env2.taskId,
      state: "running",
      createdAt: env3.createdAt,
    });

    // Task 4: Attempting to delegate back to worker-1 -> CYCLE!
    try {
      router.createTask({
        from: "agent://claude/worker-3",
        to: "agent://hermes/worker-1",
        intent: "delegate",
        goal: "Cycle back",
        parentTaskId: env3.taskId,
        constraints: { maxHops: 5 },
      });
      expect.unreachable();
    } catch (err: any) {
      expect(err).toBeInstanceOf(CycleError);
      expect(err.message).toContain("Task cycle detected");
      expect(err.chain).toContain("agent://hermes/worker-1");
    }
  });

  it("rule 4: detects hop limit exceeded (depth > maxHops) and includes chain in error", () => {
    const reg = setupRegistry();
    const router = new TaskRouter(reg);

    // Depth 0: env1 (maxHops: 1)
    const env1 = router.createTask({
      from: "agent://codex/lead",
      to: "agent://hermes/worker-1",
      intent: "delegate",
      goal: "Hop 1",
      constraints: { maxHops: 1 },
    });
    router.registerTaskRecord({
      envelope: env1,
      parentTaskId: null,
      state: "running",
      createdAt: env1.createdAt,
    });

    // Depth 1: env2 (1 hop <= maxHops 1: OK)
    const env2 = router.createTask({
      from: "agent://hermes/worker-1",
      to: "agent://hermes/worker-2",
      intent: "delegate",
      goal: "Hop 2",
      parentTaskId: env1.taskId,
      constraints: { maxHops: 1 },
    });
    router.registerTaskRecord({
      envelope: env2,
      parentTaskId: env1.taskId,
      state: "running",
      createdAt: env2.createdAt,
    });

    // Depth 2 (2 hops > maxHops 1) -> HopLimitError!
    try {
      router.createTask({
        from: "agent://hermes/worker-2",
        to: "agent://claude/worker-3",
        intent: "delegate",
        goal: "Hop 3 (over limit)",
        parentTaskId: env2.taskId,
        constraints: { maxHops: 1 },
      });
      expect.unreachable();
    } catch (err: any) {
      expect(err).toBeInstanceOf(HopLimitError);
      expect(err.message).toContain("Hop limit exceeded");
      expect(err.chain.length).toBeGreaterThan(0);
    }
  });
});
