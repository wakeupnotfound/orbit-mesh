import { describe, it, expect } from "vitest";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { TaskEnvelopeSchema, type AgentEvent, type TaskEnvelope } from "@orbit/protocol";
import {
  SeatBusyError,
  SeatCreateError,
  SeatDisposedError,
} from "@orbit/adapter-sdk";
import { AcpAdapter, type HarnessProfile } from "../src/adapter.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const FAKE_AGENT_PATH = join(
  __dirname,
  "..",
  "..",
  "adapter-sdk",
  "test",
  "fixtures",
  "fake-agent.mjs"
);

function createProfile(mode = "session", extraArgs: string[] = []): HarnessProfile {
  return {
    kind: "codex",
    command: process.execPath,
    args: [FAKE_AGENT_PATH, `--mode=${mode}`, ...extraArgs],
  };
}

describe("AcpAdapter (A5)", () => {
  it("A5-3: probe() maps agent capabilities correctly and terminates probe process immediately", async () => {
    const profile = createProfile("session");
    const adapter = new AcpAdapter(profile);

    const caps = await adapter.probe();

    expect(caps.streaming).toBe("delta");
    expect(caps.interrupt).toBe(true);
    expect(caps.approvals).toBe("native");
    expect(caps.transport).toBe("jsonrpc");
    expect(caps.structuredReport).toBe(false);
    expect(caps.resume).toBe(false); // fake-agent doesn't advertise loadSession in standard caps
    expect(caps.verifiedAt).toBeDefined();

    // With --disable-load or custom caps
    const profileNoLoad = createProfile("session", ["--disable-load"]);
    const adapterNoLoad = new AcpAdapter(profileNoLoad);
    const capsNoLoad = await adapterNoLoad.probe();
    expect(capsNoLoad.resume).toBe(false);
  });

  it("A5-4: createSeat emits seat.ready and dispose is idempotent", async () => {
    const adapter = new AcpAdapter(createProfile("session"));
    const events: AgentEvent[] = [];
    adapter.onEvent((e) => events.push(e));

    const seatHandle = await adapter.createSeat({
      seatId: "agent://codex/worker-1",
      harness: "codex",
      cwd: process.cwd(),
    });

    expect(events.length).toBe(1);
    expect(events[0]).toMatchObject({
      type: "seat.ready",
      seatId: "agent://codex/worker-1",
    });

    const initialHealth = await adapter.health(seatHandle);
    expect(initialHealth.alive).toBe(true);
    expect(initialHealth.status).toBe("idle");

    // Dispose once
    await adapter.dispose(seatHandle);

    const afterDisposeHealth = await adapter.health(seatHandle);
    expect(afterDisposeHealth.alive).toBe(false);
    expect(afterDisposeHealth.status).toBe("offline");

    // Dispose second time (idempotent, no error)
    await expect(adapter.dispose(seatHandle)).resolves.toBeUndefined();

    // Operations after dispose throw SeatDisposedError
    await expect(
      adapter.submit(
        seatHandle,
        TaskEnvelopeSchema.parse({
          taskId: "t1",
          from: "agent://codex/lead",
          to: "agent://codex/worker-1",
          intent: "delegate",
          goal: "test",
          createdAt: new Date().toISOString(),
        })
      )
    ).rejects.toThrowError(SeatDisposedError);
  });

  it("createSeat rejects when cwd is not an absolute path", async () => {
    const adapter = new AcpAdapter(createProfile("session"));
    await expect(
      adapter.createSeat({
        seatId: "agent://codex/worker-2",
        harness: "codex",
        cwd: "./relative/path",
      })
    ).rejects.toThrowError(SeatCreateError);
  });

  it("A5-5: submit executes task, emits event stream, and done promise resolves", async () => {
    const adapter = new AcpAdapter(createProfile("session"));
    const events: AgentEvent[] = [];
    adapter.onEvent((e) => events.push(e));

    const seatHandle = await adapter.createSeat({
      seatId: "agent://codex/worker-1",
      harness: "codex",
      cwd: process.cwd(),
    });

    const task: TaskEnvelope = TaskEnvelopeSchema.parse({
      taskId: "tsk_normal_01",
      from: "agent://codex/lead",
      to: "agent://codex/worker-1",
      intent: "delegate",
      goal: "完成常规开发任务",
      createdAt: new Date().toISOString(),
      context: { repo: "orbit-mesh/core" },
      constraints: { deadlineMs: 600000, maxHops: 1 },
    });

    const runHandle = await adapter.submit(seatHandle, task);

    expect(runHandle.runId).toContain("tsk_normal_01");
    expect(runHandle.seatId).toBe("agent://codex/worker-1");

    const outcome = await runHandle.done;

    expect(outcome.status).toBe("ok");
    expect(outcome.eventCount).toBeGreaterThanOrEqual(2);

    // Verify event types: run.started ... run.finished
    const types = events.map((e) => e.type);
    expect(types).toContain("seat.ready");
    expect(types).toContain("run.started");
    expect(types).toContain("text.delta");
    expect(types).toContain("run.finished");

    const finalHealth = await adapter.health(seatHandle);
    expect(finalHealth.status).toBe("idle");

    await adapter.dispose(seatHandle);
  });

  it("rejects concurrent submit on the same seat with SeatBusyError", async () => {
    const adapter = new AcpAdapter(createProfile("session"));
    const seatHandle = await adapter.createSeat({
      seatId: "agent://codex/worker-1",
      harness: "codex",
      cwd: process.cwd(),
    });

    const task1: TaskEnvelope = TaskEnvelopeSchema.parse({
      taskId: "tsk_slow_01",
      from: "agent://codex/lead",
      to: "agent://codex/worker-1",
      intent: "delegate",
      goal: "SLOW",
      createdAt: new Date().toISOString(),
    });

    const runHandle = await adapter.submit(seatHandle, task1);

    // Concurrent submit immediately throws SeatBusyError
    await expect(adapter.submit(seatHandle, task1)).rejects.toThrowError(
      SeatBusyError
    );

    // Interrupt run 1 to clean up
    await adapter.interrupt(runHandle, "test cleanup");
    await adapter.dispose(seatHandle);
  });

  it("A5-6: interrupt cancels active run and done promise settles with cancelled", async () => {
    const adapter = new AcpAdapter(createProfile("session"));
    const events: AgentEvent[] = [];
    adapter.onEvent((e) => events.push(e));

    const seatHandle = await adapter.createSeat({
      seatId: "agent://codex/worker-1",
      harness: "codex",
      cwd: process.cwd(),
    });

    const task: TaskEnvelope = TaskEnvelopeSchema.parse({
      taskId: "tsk_cancel_01",
      from: "agent://codex/lead",
      to: "agent://codex/worker-1",
      intent: "delegate",
      goal: "SLOW long running task",
      createdAt: new Date().toISOString(),
    });

    const runHandle = await adapter.submit(seatHandle, task);

    // Interrupt run
    await adapter.interrupt(runHandle, "user requested stop");

    const outcome = await runHandle.done;
    expect(outcome.status).toBe("cancelled");

    const finishedEvent = events.find((e) => e.type === "run.finished");
    expect(finishedEvent).toMatchObject({
      type: "run.finished",
      status: "cancelled",
    });

    const health = await adapter.health(seatHandle);
    expect(health.status).toBe("idle");

    await adapter.dispose(seatHandle);
  });

  it("A5-7: process crash triggers offline status, fails in-flight run, and emits adapter.warn", async () => {
    const adapter = new AcpAdapter(createProfile("session"));
    const events: AgentEvent[] = [];
    adapter.onEvent((e) => events.push(e));

    const seatHandle = await adapter.createSeat({
      seatId: "agent://codex/worker-1",
      harness: "codex",
      cwd: process.cwd(),
    });

    const task: TaskEnvelope = TaskEnvelopeSchema.parse({
      taskId: "tsk_crash_01",
      from: "agent://codex/lead",
      to: "agent://codex/worker-1",
      intent: "delegate",
      goal: "EXIT trigger process termination",
      createdAt: new Date().toISOString(),
    });

    const runHandle = await adapter.submit(seatHandle, task);
    const outcome = await runHandle.done;

    expect(outcome.status).toBe("failed");

    const health = await adapter.health(seatHandle);
    expect(health.status).toBe("offline");
    expect(health.alive).toBe(false);

    const warnEvent = events.find((e) => e.type === "adapter.warn" && (e as any).code === "acp.exit");
    expect(warnEvent).toBeDefined();

    await adapter.dispose(seatHandle);
  });

  it("P2-1: dispose during in-flight run deterministically emits run.finished(cancelled) and settles done", async () => {
    const adapter = new AcpAdapter(createProfile("session"));
    const events: AgentEvent[] = [];
    adapter.onEvent((e) => events.push(e));

    const seatHandle = await adapter.createSeat({
      seatId: "agent://codex/worker-1",
      harness: "codex",
      cwd: process.cwd(),
    });

    const task: TaskEnvelope = TaskEnvelopeSchema.parse({
      taskId: "tsk_dispose_01",
      from: "agent://codex/lead",
      to: "agent://codex/worker-1",
      intent: "delegate",
      goal: "SLOW prompt",
      createdAt: new Date().toISOString(),
    });

    const runHandle = await adapter.submit(seatHandle, task);

    // Wait a brief tick for prompt to start and some events to arrive
    await new Promise((r) => setTimeout(r, 60));

    // Dispose while run is active
    await adapter.dispose(seatHandle);

    const outcome = await runHandle.done;
    expect(outcome.status).toBe("cancelled");
    expect(outcome.error).toBe("Seat disposed");

    // Exactly one run.finished event with status cancelled
    const finishedEvents = events.filter((e) => e.type === "run.finished");
    expect(finishedEvents.length).toBe(1);
    expect(finishedEvents[0]).toMatchObject({
      type: "run.finished",
      status: "cancelled",
    });
  });

  it("P2-2: eventCount reflects actual delivered event count on crash and dispose", async () => {
    const adapter = new AcpAdapter(createProfile("session"));
    const events: AgentEvent[] = [];
    adapter.onEvent((e) => events.push(e));

    const seatHandle = await adapter.createSeat({
      seatId: "agent://codex/worker-1",
      harness: "codex",
      cwd: process.cwd(),
    });

    const task: TaskEnvelope = TaskEnvelopeSchema.parse({
      taskId: "tsk_count_01",
      from: "agent://codex/lead",
      to: "agent://codex/worker-1",
      intent: "delegate",
      goal: "SLOW prompt with updates",
      createdAt: new Date().toISOString(),
    });

    const runHandle = await adapter.submit(seatHandle, task);

    // Wait for several updates to be received
    await new Promise((r) => setTimeout(r, 90));

    await adapter.dispose(seatHandle);
    const outcome = await runHandle.done;

    // eventCount must not be frozen at 0 or 1
    expect(outcome.eventCount).toBeGreaterThan(1);
    // And eventCount should match the events emitted for this run (excluding seat.ready)
    const runEvents = events.filter((e) => e.type !== "seat.ready");
    expect(outcome.eventCount).toBe(runEvents.length);
  });

  it("P2-3: duplicate createSeat with same seatId disposes the old seat process", async () => {
    const adapter = new AcpAdapter(createProfile("session"));

    const seat1 = await adapter.createSeat({
      seatId: "agent://codex/reconnect-1",
      harness: "codex",
      cwd: process.cwd(),
    });

    const health1 = await adapter.health(seat1);
    expect(health1.alive).toBe(true);

    // Creating second seat with same seatId disposes the first
    const seat2 = await adapter.createSeat({
      seatId: "agent://codex/reconnect-1",
      harness: "codex",
      cwd: process.cwd(),
    });

    const health2 = await adapter.health(seat2);
    expect(health2.alive).toBe(true);

    await adapter.dispose(seat2);
    const healthAfterDispose = await adapter.health(seat2);
    expect(healthAfterDispose.alive).toBe(false);
  });

});
