import { describe, it, expect } from "vitest";
import { AgentEventSchema } from "@orbit/protocol";
import { singleHopScript } from "../src/scenes/single-hop.js";
import { threeHopScript } from "../src/scenes/three-hop.js";
import { failureScript } from "../src/scenes/failure.js";
import {
  initialStoreState,
  reduceEvent,
  reduceAction,
  parseReportFromText,
  makePacket,
  type StoreState,
} from "../src/state/reduce.js";
import { FakeTransport } from "../src/transport/fake.js";
import type { ServerFrame } from "../src/transport/types.js";

describe("Web Prototype & Motion Contracts (D5)", () => {
  it("D5 constraint: all events in the 3 scripted scenes strictly satisfy AgentEventSchema", () => {
    // 1. Single hop
    for (const step of singleHopScript) {
      expect(AgentEventSchema.safeParse(step.event).success).toBe(true);
    }

    // 2. Three hop
    for (const step of threeHopScript) {
      expect(AgentEventSchema.safeParse(step.event).success).toBe(true);
    }

    // 3. Failure
    for (const step of failureScript) {
      expect(AgentEventSchema.safeParse(step.event).success).toBe(true);
    }
  });

  it("reduceEvent correctly tracks 5 seat statuses from events without optimistic guessing", () => {
    let state: StoreState = {
      ...initialStoreState,
      seats: {
        "agent://codex/worker-1": {
          seatId: "agent://codex/worker-1",
          harness: "codex",
          role: "worker",
          status: "offline",
        },
      },
      tasks: {
        tsk_1: {
          taskId: "tsk_1",
          from: "agent://codex/lead",
          to: "agent://codex/worker-1",
          goal: "test goal",
          state: "queued",
        },
      },
    };

    // 1. seat.ready -> idle
    state = reduceEvent(state, {
      type: "seat.ready",
      seatId: "agent://codex/worker-1",
    });
    expect(state.seats["agent://codex/worker-1"]!.status).toBe("idle");

    // 2. run.started -> working + dispatch packet
    state = reduceEvent(state, {
      type: "run.started",
      runId: "r1",
      taskId: "tsk_1",
    });
    expect(state.seats["agent://codex/worker-1"]!.status).toBe("working");
    expect(state.tasks["tsk_1"]!.state).toBe("running");
    expect(state.packets.length).toBe(1);
    expect(state.packets[0]!.type).toBe("dispatch");

    // 3. approval.requested -> waiting
    state = reduceEvent(state, {
      type: "approval.requested",
      runId: "r1",
      approvalId: "appr_1",
      title: "Dangerous command",
      detail: "rm -rf",
    });
    expect(state.seats["agent://codex/worker-1"]!.status).toBe("waiting");
    expect(state.activeApproval).toBeDefined();

    // 4. run.finished (ok) -> idle + return packet
    state = reduceEvent(state, {
      type: "run.finished",
      runId: "r1",
      status: "ok",
    });
    expect(state.seats["agent://codex/worker-1"]!.status).toBe("idle");
    expect(state.tasks["tsk_1"]!.state).toBe("done");
    expect(state.activeApproval).toBeNull();

    // 5. adapter.warn (acp.exit) -> offline
    state = reduceEvent(state, {
      type: "adapter.warn",
      code: "acp.exit",
      message: "Process died",
    });
    expect(state.seats["agent://codex/worker-1"]!.status).toBe("offline");
  });

  it("FakeTransport drives frames with hello, snapshot, and strictly monotonic seq numbers", async () => {
    const transport = new FakeTransport("single-hop");
    const receivedFrames: ServerFrame[] = [];

    transport.onFrame((frame) => {
      receivedFrames.push(frame);
    });

    transport.connect();

    // Immediate frames are hello and snapshot
    expect(receivedFrames.length).toBeGreaterThanOrEqual(2);
    expect(receivedFrames[0]!.type).toBe("hello");
    expect(receivedFrames[0]!.seq).toBe(1);

    expect(receivedFrames[1]!.type).toBe("snapshot");
    expect(receivedFrames[1]!.seq).toBe(2);

    transport.disconnect();
  });

  it("D5-0: prefers-reduced-motion media query is present in index.css", () => {
    const fs = require("node:fs");
    const path = require("node:path");
    const css = fs.readFileSync(path.join(__dirname, "../src/index.css"), "utf8");
    expect(css).toContain("prefers-reduced-motion");
    expect(css).toContain("scaleY");
    // Ensure height reflow keyframes are replaced
    expect(css).not.toContain("height: 12px");
  });

  it("D5-0: FakeTransport pauses on waitFor approval and resumes only when user responds", async () => {
    const transport = new FakeTransport("failure");
    const frames: ServerFrame[] = [];

    transport.onFrame((f) => frames.push(f));
    transport.connect();

    // Wait 1.2s: approval.requested should be emitted, but script should PAUSE waiting for user
    await new Promise((r) => setTimeout(r, 1200));

    const approvalEvents = frames.filter(
      (f) => f.type === "event" && f.payload.type === "approval.requested"
    );
    expect(approvalEvents.length).toBe(1);

    // Ensure it did NOT automatically resolve or finish yet!
    const finishedBeforeInput = frames.filter(
      (f) => f.type === "event" && f.payload.type === "run.finished"
    );
    expect(finishedBeforeInput.length).toBe(0);

    // User responds reject
    transport.send({
      v: 1,
      type: "approval",
      payload: { approvalId: "appr_wipe_disk", optionId: "reject" },
    });

    // Now it resumes and completes with cancelled + acp.exit
    const finishedEvents = frames.filter(
      (f) => f.type === "event" && f.payload.type === "run.finished"
    );
    expect(finishedEvents.length).toBe(1);
    expect((finishedEvents[0]!.payload as any).status).toBe("cancelled");

    const warnEvents = frames.filter(
      (f) => f.type === "event" && f.payload.type === "adapter.warn"
    );
    expect(warnEvents.length).toBe(1);

    transport.disconnect();
  });

  it("P0-1 & P0-2: reduceAction handles local user echo and authoritative frames immutably", () => {
    let state: StoreState = {
      ...initialStoreState,
      seats: {
        "agent://claude-code/lead": {
          seatId: "agent://claude-code/lead",
          harness: "claude-code" as any,
          role: "lead" as any,
          status: "idle" as any,
        },
        "agent://dsh/worker-1": {
          seatId: "agent://dsh/worker-1",
          harness: "dsh" as any,
          role: "worker" as any,
          status: "idle" as any,
        },
      },
    };

    // 1. User sends message locally -> immediate echo + lead seat working + submitting state
    state = reduceAction(state, {
      kind: "local",
      message: {
        id: "msg_u1",
        sender: "You",
        channel: "user",
        text: "count ts files",
        timestamp: "12:00:00",
      },
    });

    expect(state.messages.length).toBe(1);
    expect(state.messages[0]!.sender).toBe("You");
    expect(state.isSubmitting).toBe(true);
    expect(state.activeRunStartedAt).toBeDefined();
    expect(state.seats["agent://claude-code/lead"]!.status).toBe("working");

    // 2. Authoritative task frame arrives: running -> dispatch packet generated
    state = reduceAction(state, {
      kind: "frame",
      frame: {
        v: 1,
        type: "task",
        seq: 10,
        payload: {
          taskId: "tsk_delegated",
          from: "agent://claude-code/lead",
          to: "agent://dsh/worker-1",
          goal: "run dsh count",
          state: "running",
        },
      },
    });

    expect(state.tasks["tsk_delegated"]!.state).toBe("running");
    expect(state.seats["agent://dsh/worker-1"]!.status).toBe("working");
    expect(state.packets.length).toBe(2);
    expect(state.packets[0]!.fromSeatId).toBe("agent://user/console");
    expect(state.packets[1]!.fromSeatId).toBe("agent://claude-code/lead");
    expect(state.packets[1]!.type).toBe("dispatch");
    expect(state.packets[1]!.isCrossHarness).toBe(true);

    // 3. Task frame arrives: done -> return packet generated + worker returns to idle
    state = reduceAction(state, {
      kind: "frame",
      frame: {
        v: 1,
        type: "task",
        seq: 11,
        payload: {
          taskId: "tsk_delegated",
          from: "agent://claude-code/lead",
          to: "agent://dsh/worker-1",
          goal: "run dsh count",
          state: "done",
        },
      },
    });

    expect(state.tasks["tsk_delegated"]!.state).toBe("done");
    expect(state.seats["agent://dsh/worker-1"]!.status).toBe("idle");
    const returnPkt = state.packets.find((p) => p.type === "return");
    expect(returnPkt).toBeDefined();

    // 4. text.delta arrives -> isSubmitting resets to false
    state = reduceAction(state, {
      kind: "frame",
      frame: {
        v: 1,
        type: "event",
        seq: 12,
        payload: {
          type: "text.delta",
          runId: "r_lead",
          text: "Found 62 ts files in repo.",
        },
      },
    });

    expect(state.isSubmitting).toBe(false);
    expect(state.activeRunStartedAt).toBeNull();
    const lastMsg = state.messages[state.messages.length - 1];
    expect(lastMsg!.text).toContain("Found 62 ts files");
  });

  it("P2-1: parseReportFromText extracts report blocks into structured cards", () => {
    const raw = `Here is my answer.

\`\`\`report
{"status":"done","summary":"All done","evidence":["checked files"]}
\`\`\``;
    const { cleanText, report } = parseReportFromText(raw);
    expect(cleanText).toBe("Here is my answer.");
    expect(report).toBeDefined();
    expect(report.status).toBe("done");
    expect(report.summary).toBe("All done");
  });

  it("F2-2 & F2-3: worker stream routes to subThreads and never leaks raw text into main messages", () => {
    let state: StoreState = {
      ...initialStoreState,
      seats: {
        "agent://claude-code/lead": {
          seatId: "agent://claude-code/lead",
          harness: "claude-code",
          role: "lead",
          status: "idle",
        },
        "agent://dsh/worker-1": {
          seatId: "agent://dsh/worker-1",
          harness: "dsh",
          role: "worker",
          status: "idle",
        },
      },
      tasks: {
        tsk_worker_count: {
          taskId: "tsk_worker_count",
          from: "agent://claude-code/lead",
          to: "agent://dsh/worker-1",
          goal: "count ts files",
          state: "queued",
          parentTaskId: "tsk_root",
        },
      },
    };

    // 1. Worker run.started arrives
    state = reduceAction(state, {
      kind: "frame",
      frame: {
        v: 1,
        type: "event",
        seq: 10,
        payload: {
          type: "run.started",
          runId: "run_worker",
          taskId: "tsk_worker_count",
          seatId: "agent://dsh/worker-1",
        },
      },
    });

    // Main messages has delegation card, NOT raw output
    expect(state.messages.length).toBe(1);
    expect(state.messages[0]!.delegation).toBeDefined();
    expect(state.messages[0]!.delegation?.status).toBe("running");

    // 2. Worker text.delta arrives
    state = reduceAction(state, {
      kind: "frame",
      frame: {
        v: 1,
        type: "event",
        seq: 11,
        payload: {
          type: "text.delta",
          runId: "run_worker",
          text: "Found 69 ts files (worker internal raw output)",
        },
      },
    });

    // F2-2 Hard Invariant: Main messages must still have ONLY the delegation card!
    expect(state.messages.length).toBe(1);
    expect(state.messages[0]!.text).toBeUndefined();

    // Worker text routed to subThreads[taskId]!
    expect(state.subThreads["tsk_worker_count"]).toBeDefined();
    expect(state.subThreads["tsk_worker_count"]!.length).toBe(1);
    expect(state.subThreads["tsk_worker_count"]![0]!.text).toContain("Found 69 ts files");

    // 3. Worker finishes
    state = reduceAction(state, {
      kind: "frame",
      frame: {
        v: 1,
        type: "event",
        seq: 12,
        payload: {
          type: "run.finished",
          runId: "run_worker",
          status: "ok",
        },
      },
    });

    // Delegation card transitions to done (waiting for lead review)
    expect(state.messages[0]!.delegation?.status).toBe("done");

    // 4. Lead run starts and emits lead's final reviewed text
    state = reduceAction(state, {
      kind: "frame",
      frame: {
        v: 1,
        type: "event",
        seq: 13,
        payload: {
          type: "run.started",
          runId: "run_lead",
          taskId: "tsk_root",
          seatId: "agent://claude-code/lead",
        },
      },
    });

    state = reduceAction(state, {
      kind: "frame",
      frame: {
        v: 1,
        type: "event",
        seq: 14,
        payload: {
          type: "text.delta",
          runId: "run_lead",
          text: "经过对 dsh 回报的复核，仓库总计包含 69 个 ts 文件。",
        },
      },
    });

    // Now main messages has exactly 2 cards: delegation card + lead's reviewed text
    expect(state.messages.length).toBe(2);
    expect(state.messages[1]!.text).toContain("经过对 dsh 回报的复核");
  });

  it("F3-1 & F3-2 & F3-3: makePacket single factory enforces exact durations and long-arc for console", () => {
    const seats = {
      "agent://claude-code/lead": {
        seatId: "agent://claude-code/lead",
        harness: "claude-code" as any,
        role: "lead" as any,
        status: "idle" as any,
      },
      "agent://dsh/worker-1": {
        seatId: "agent://dsh/worker-1",
        harness: "dsh" as any,
        role: "worker" as any,
        status: "idle" as any,
      },
      "agent://claude-code/worker-2": {
        seatId: "agent://claude-code/worker-2",
        harness: "claude-code" as any,
        role: "worker" as any,
        status: "idle" as any,
      },
    };

    // 1. console -> lead: 600ms long arc
    const pktConsole = makePacket(
      "agent://user/console",
      "agent://claude-code/lead",
      "dispatch",
      seats,
      "t_console"
    );
    expect(pktConsole.durationMs).toBe(600);
    expect(pktConsole.isCrossHarness).toBe(true);

    // 2. cross-harness dispatch: 720ms
    const pktCrossDispatch = makePacket(
      "agent://claude-code/lead",
      "agent://dsh/worker-1",
      "dispatch",
      seats,
      "t_cross"
    );
    expect(pktCrossDispatch.durationMs).toBe(720);
    expect(pktCrossDispatch.isCrossHarness).toBe(true);

    // 3. same-harness dispatch: 480ms
    const pktSameDispatch = makePacket(
      "agent://claude-code/lead",
      "agent://claude-code/worker-2",
      "dispatch",
      seats,
      "t_same"
    );
    expect(pktSameDispatch.durationMs).toBe(480);
    expect(pktSameDispatch.isCrossHarness).toBe(false);

    // 4. cross-harness return: 640ms
    const pktCrossReturn = makePacket(
      "agent://dsh/worker-1",
      "agent://claude-code/lead",
      "return",
      seats,
      "t_return"
    );
    expect(pktCrossReturn.durationMs).toBe(640);
    expect(pktCrossReturn.type).toBe("return");
    expect(pktCrossReturn.color).toBe("#06B6D4");
  });

  it("F3-7: unknown seatId defaults to isLead: false to prevent leaking to main messages", () => {
    let state: StoreState = {
      ...initialStoreState,
      seats: {},
      tasks: {},
    };

    // Unknown seat runs -> starts run
    state = reduceAction(state, {
      kind: "frame",
      frame: {
        v: 1,
        type: "event",
        seq: 1,
        payload: {
          type: "run.started",
          runId: "run_unknown",
          taskId: "tsk_unknown",
          seatId: "agent://mystery/seat-1",
        },
      },
    });

    // Unknown seat outputs text
    state = reduceAction(state, {
      kind: "frame",
      frame: {
        v: 1,
        type: "event",
        seq: 2,
        payload: {
          type: "text.delta",
          runId: "run_unknown",
          text: "secret internal output",
        },
      },
    });

    // Hard Invariant: must NOT leak into main messages!
    const leaked = state.messages.some((m) => m.text?.includes("secret internal output"));
    expect(leaked).toBe(false);

    // Routed safely to subThreads
    expect(state.subThreads["tsk_unknown"]?.[0]?.text).toContain("secret internal output");
  });

  it("F3-2 Regression Guard: 25ms time sampling captures >= 20 active flight frames", () => {
    const seats = {
      "agent://claude-code/lead": {
        seatId: "agent://claude-code/lead",
        harness: "claude-code" as any,
        role: "lead" as any,
        status: "idle" as any,
      },
      "agent://dsh/worker-1": {
        seatId: "agent://dsh/worker-1",
        harness: "dsh" as any,
        role: "worker" as any,
        status: "idle" as any,
      },
    };

    // 1. Dispatch flight (720ms)
    const pktDispatch = makePacket(
      "agent://claude-code/lead",
      "agent://dsh/worker-1",
      "dispatch",
      seats,
      "t_test_sample"
    );

    let activeSamplesCount = 0;
    const sampleIntervalMs = 25;
    const totalSimulateMs = 1200;

    for (let elapsed = 0; elapsed <= totalSimulateMs; elapsed += sampleIntervalMs) {
      // Simulate PacketLayer active window: 0 <= elapsed <= durationMs
      const isPlaneActive = elapsed >= 0 && elapsed <= pktDispatch.durationMs;
      if (isPlaneActive) {
        activeSamplesCount++;
      }
    }

    // Must capture at least 20 consecutive 25ms samples (prevents regression to 240ms)
    expect(activeSamplesCount).toBeGreaterThanOrEqual(20);
    expect(pktDispatch.durationMs / sampleIntervalMs).toBeGreaterThanOrEqual(24);

    // 2. Console -> Lead flight (600ms)
    const pktConsole = makePacket(
      "agent://user/console",
      "agent://claude-code/lead",
      "dispatch",
      seats,
      "t_test_console"
    );

    let consoleSamples = 0;
    for (let elapsed = 0; elapsed <= totalSimulateMs; elapsed += sampleIntervalMs) {
      if (elapsed >= 0 && elapsed <= pktConsole.durationMs) {
        consoleSamples++;
      }
    }

    expect(consoleSamples).toBeGreaterThanOrEqual(20);
  });

});
