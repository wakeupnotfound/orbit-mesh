import { describe, it, expect } from "vitest";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { AgentEventSchema, TaskEnvelopeSchema, type AgentEvent } from "@orbit/protocol";
import { DshAdapter } from "../src/adapter.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const FIXTURES_DIR = join(__dirname, "fixtures", "dsh");
const MOCK_DSH_PATH = join(FIXTURES_DIR, "mock-dsh.mjs");

const DSH_REAL_BIN =
  "/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh";
const hasRealDsh = existsSync(DSH_REAL_BIN);

describe("DshAdapter (E1)", () => {
  it("E1-5: probe() returns one-shot lifecycle and cli-jsonl transport", async () => {
    const adapter = new DshAdapter({
      binPath: hasRealDsh ? DSH_REAL_BIN : MOCK_DSH_PATH,
      dshHome: join(process.cwd(), ".dsh-home"),
    });

    const caps = await adapter.probe();
    expect(caps.lifecycle).toBe("one-shot");
    expect(caps.transport).toBe("cli-jsonl");
    expect(caps.streaming).toBe("final-only");
    expect(caps.resume).toBe(true);
  });

  it("E1-5: health() reflects idle between tasks in one-shot lifecycle", async () => {
    const adapter = new DshAdapter();
    const seatHandle = await adapter.createSeat({
      seatId: "agent://dsh/worker-1",
      harness: "dsh",
      cwd: process.cwd(),
    });

    const health = await adapter.health(seatHandle);
    expect(health.alive).toBe(true);
    expect(health.status).toBe("idle");

    await adapter.dispose(seatHandle);
    const healthDisposed = await adapter.health(seatHandle);
    expect(healthDisposed.alive).toBe(false);
    expect(healthDisposed.status).toBe("offline");
  });

  it("E1-3: correctly detects failure when exit code is 0 but reason.kind === 'error' (real failure trace)", async () => {
    const tracePath = join(FIXTURES_DIR, "real-failure.jsonl");

    const adapter = new DshAdapter({
      command: process.execPath,
      args: [MOCK_DSH_PATH, `--trace=${tracePath}`],
    });

    const events: AgentEvent[] = [];
    adapter.onEvent((e) => events.push(e));

    const seatHandle = await adapter.createSeat({
      seatId: "agent://dsh/worker-fail",
      harness: "dsh",
      cwd: process.cwd(),
    });

    const task = TaskEnvelopeSchema.parse({
      taskId: "tsk_fail_test",
      from: "agent://codex/lead",
      to: "agent://dsh/worker-fail",
      intent: "delegate",
      goal: "say hello",
      createdAt: new Date().toISOString(),
    });

    const runHandle = await adapter.submit(seatHandle, task);
    const outcome = await runHandle.done;

    // E1-3: Must be failed despite exit code 0!
    expect(outcome.status).toBe("failed");
    expect(outcome.error).toContain("MISSING_CREDENTIAL");

    const finished = events.find((e) => e.type === "run.finished");
    expect(finished).toBeDefined();
    expect((finished as any).status).toBe("failed");
    expect((finished as any).error).toContain("MISSING_CREDENTIAL");

    const health = await adapter.health(seatHandle);
    expect(health.status).toBe("error");

    await adapter.dispose(seatHandle);
  });

  it("E1-2: parses synthetic success NDJSON trace into valid AgentEvent stream", async () => {
    const tracePath = join(FIXTURES_DIR, "synthetic-success.jsonl");

    const adapter = new DshAdapter({
      command: process.execPath,
      args: [MOCK_DSH_PATH, `--trace=${tracePath}`],
    });

    const events: AgentEvent[] = [];
    adapter.onEvent((e) => {
      AgentEventSchema.parse(e);
      events.push(e);
    });

    const seatHandle = await adapter.createSeat({
      seatId: "agent://dsh/worker-success",
      harness: "dsh",
      cwd: process.cwd(),
    });

    const task = TaskEnvelopeSchema.parse({
      taskId: "tsk_success_test",
      from: "agent://codex/lead",
      to: "agent://dsh/worker-success",
      intent: "delegate",
      goal: "complete project",
      createdAt: new Date().toISOString(),
    });

    const runHandle = await adapter.submit(seatHandle, task);
    const outcome = await runHandle.done;

    expect(outcome.status).toBe("ok");

    const eventTypes = events.map((e) => e.type);
    expect(eventTypes).toContain("seat.ready");
    expect(eventTypes).toContain("run.started");
    expect(eventTypes).toContain("text.delta");
    expect(eventTypes).toContain("run.finished");

    const textDelta = events.find((e) => e.type === "text.delta") as any;
    expect(textDelta.text).toContain("DSH headless execution completed successfully");

    await adapter.dispose(seatHandle);
  });

  it("E1-4: interrupt terminates process with signal and records interruptedBy: 'signal'", async () => {
    const adapter = new DshAdapter({
      command: process.execPath,
      args: [MOCK_DSH_PATH, "--hang"],
    });

    const events: AgentEvent[] = [];
    adapter.onEvent((e) => events.push(e));

    const seatHandle = await adapter.createSeat({
      seatId: "agent://dsh/worker-hang",
      harness: "dsh",
      cwd: process.cwd(),
    });

    const task = TaskEnvelopeSchema.parse({
      taskId: "tsk_hang_test",
      from: "agent://codex/lead",
      to: "agent://dsh/worker-hang",
      intent: "delegate",
      goal: "hang task",
      createdAt: new Date().toISOString(),
    });

    const runHandle = await adapter.submit(seatHandle, task);

    // Give process 80ms to start
    await new Promise((r) => setTimeout(r, 80));

    // Interrupt run
    await adapter.interrupt(runHandle, "User stopped DSH task");

    const outcome = await runHandle.done;
    expect(outcome.status).toBe("cancelled");
    expect(outcome.interruptedBy).toBe("signal");

    const finished = events.find((e) => e.type === "run.finished") as any;
    expect(finished.status).toBe("cancelled");

    await adapter.dispose(seatHandle);
  });

  describe.skipIf(!hasRealDsh)("Real DSH Execution (E1-6)", () => {
    it("runs actual DSH binary and verifies failure detection on missing credential", async () => {
      const adapter = new DshAdapter({
        binPath: DSH_REAL_BIN,
        dshHome: join(process.cwd(), ".dsh-home"),
      });

      const events: AgentEvent[] = [];
      adapter.onEvent((e) => events.push(e));

      const seatHandle = await adapter.createSeat({
        seatId: "agent://dsh/real-worker",
        harness: "dsh",
        cwd: process.cwd(),
      });

      const task = TaskEnvelopeSchema.parse({
        taskId: "tsk_real_dsh",
        from: "agent://codex/lead",
        to: "agent://dsh/real-worker",
        intent: "delegate",
        goal: "list directory",
        createdAt: new Date().toISOString(),
      });

      const runHandle = await adapter.submit(seatHandle, task);
      const outcome = await runHandle.done;

      expect(outcome.status).toBe("failed");
      expect(outcome.error).toMatch(/MISSING_CREDENTIAL|DEEPSEEK_API_KEY/);

      await adapter.dispose(seatHandle);
    }, 20000);
  });
});
