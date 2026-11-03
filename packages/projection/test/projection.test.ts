import { describe, it, expect, vi } from "vitest";
import {
  initialStoreState,
  reduceAction,
  applySnapshot,
  makePacket,
  parseReportFromText,
  type StoreState,
} from "../src/index.js";

describe("@orbit/projection (B1 Domain Projection)", () => {
  it("S6 Invariant: replaying the same journal frames twice produces byte-identical StoreState JSON", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-02T12:00:00.000Z"));
    const journalFrames: any[] = [
      {
        v: 1,
        seq: 1,
        type: "seat",
        payload: {
          seatId: "agent://claude-code/lead",
          harness: "claude-code",
          role: "lead",
          status: "idle",
        },
      },
      {
        v: 1,
        seq: 2,
        type: "seat",
        payload: {
          seatId: "agent://dsh/worker-1",
          harness: "dsh",
          role: "worker",
          status: "idle",
        },
      },
      {
        v: 1,
        seq: 3,
        type: "task",
        payload: {
          taskId: "tsk_root",
          from: "agent://user/console",
          to: "agent://claude-code/lead",
          goal: "让 dsh 数 .ts 文件",
          state: "running",
        },
      },
      {
        v: 1,
        seq: 4,
        type: "event",
        payload: {
          type: "run.started",
          runId: "run_lead_1",
          taskId: "tsk_root",
          seatId: "agent://claude-code/lead",
        },
      },
      {
        v: 1,
        seq: 5,
        type: "task",
        payload: {
          taskId: "tsk_sub_dsh",
          parentTaskId: "tsk_root",
          from: "agent://claude-code/lead",
          to: "agent://dsh/worker-1",
          goal: "统计仓库 .ts 文件数量",
          state: "running",
        },
      },
      {
        v: 1,
        seq: 6,
        type: "event",
        payload: {
          type: "run.started",
          runId: "run_worker_1",
          taskId: "tsk_sub_dsh",
          seatId: "agent://dsh/worker-1",
        },
      },
      {
        v: 1,
        seq: 7,
        type: "event",
        payload: {
          type: "text.delta",
          runId: "run_worker_1",
          text: "69 files found in packages/ and apps/",
        },
      },
      {
        v: 1,
        seq: 8,
        type: "event",
        payload: {
          type: "run.finished",
          runId: "run_worker_1",
          status: "ok",
        },
      },
      {
        v: 1,
        seq: 9,
        type: "event",
        payload: {
          type: "text.delta",
          runId: "run_lead_1",
          text: "我已核对 dsh 的统计结果，仓库共有 69 个 ts 文件。",
        },
      },
      {
        v: 1,
        seq: 10,
        type: "event",
        payload: {
          type: "run.finished",
          runId: "run_lead_1",
          status: "ok",
        },
      },
    ];

    // Replay 1
    let state1 = initialStoreState;
    for (const f of journalFrames) {
      state1 = reduceAction(state1, { kind: "frame", frame: f });
    }

    // Replay 2
    let state2 = initialStoreState;
    for (const f of journalFrames) {
      state2 = reduceAction(state2, { kind: "frame", frame: f });
    }

    // Determinism check: JSON string output must be 100% byte-identical
    const json1 = JSON.stringify(state1);
    const json2 = JSON.stringify(state2);
    expect(json1).toBe(json2);

    // Business assertions:
    // 1. Worker's raw text must NOT leak into main messages
    expect(state1.messages.some((m) => m.text?.includes("packages/ and apps/"))).toBe(false);

    // 2. Main messages has 1 delegation card and 1 final lead message
    expect(state1.messages.filter((m) => m.delegation).length).toBe(1);
    expect(state1.messages.filter((m) => m.channel === "assistant").length).toBe(1);

    // 3. SubThread contains worker's raw text
    expect(state1.subThreads["tsk_sub_dsh"]?.[0]?.text).toContain("69 files found");

    vi.useRealTimers();
  });

  it("S7: applySnapshot deduplicates local optimistic message with confirmed server message", () => {
    let state = initialStoreState;

    // Local user message created on click (< 50ms)
    state = reduceAction(state, {
      kind: "local",
      message: {
        id: "local_msg_1",
        clientMsgId: "c_msg_uuid",
        sender: "You",
        channel: "user",
        text: "hello lead",
        timestamp: "12:00:00",
      },
    });
    expect(state.messages.length).toBe(1);

    // Server sends snapshot after reconnect containing the confirmed user message with matching clientMsgId
    const snapshot = {
      seats: [],
      tasks: [],
      lastSeq: 5,
      messages: [
        {
          id: "server_persisted_msg_1",
          clientMsgId: "c_msg_uuid",
          sender: "You",
          channel: "user" as const,
          text: "hello lead",
          timestamp: "12:00:00",
        },
      ],
    };

    const nextState = applySnapshot(state, snapshot);

    // Must deduplicate by clientMsgId: total messages remains 1 (server version kept)
    expect(nextState.messages.length).toBe(1);
    expect(nextState.messages[0]!.id).toBe("server_persisted_msg_1");
  });

  it("F4-#1: applySnapshot with new empty session (messages = []) clears previous session messages and subThreads", () => {
    let state: StoreState = {
      ...initialStoreState,
      sessionId: "sess_old",
      messages: [
        {
          id: "old_msg_1",
          sender: "You",
          channel: "user",
          text: "old question in sess_old",
          timestamp: "10:00:00",
        },
      ],
      subThreads: {
        tsk_old: [
          {
            id: "sub_1",
            sender: "Worker",
            text: "worker output in old session",
            timestamp: "10:00:01",
          },
        ],
      },
    };

    expect(state.messages.length).toBe(1);

    // Switch to a new empty session
    const nextState = applySnapshot(state, {
      sessionId: "sess_new_empty",
      workspace: "/path/to/repo",
      seats: [],
      tasks: [],
      messages: [],
      subThreads: {},
      lastSeq: 0,
    });

    expect(nextState.sessionId).toBe("sess_new_empty");
    expect(nextState.messages.length).toBe(0);
    expect(Object.keys(nextState.subThreads).length).toBe(0);
  });
});
