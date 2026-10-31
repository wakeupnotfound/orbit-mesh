import { describe, it, expect } from "vitest";
import { AgentEventSchema } from "@orbit/protocol";
import { singleHopScript } from "../src/scenes/single-hop.js";
import { threeHopScript } from "../src/scenes/three-hop.js";
import { failureScript } from "../src/scenes/failure.js";
import { initialStoreState, reduceEvent, type StoreState } from "../src/state/reduce.js";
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

});
