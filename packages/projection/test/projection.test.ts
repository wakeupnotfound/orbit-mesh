import { describe, it, expect, vi } from "vitest";
import {
  initialStoreState,
  reduceAction,
  reduceEvent,
  applySnapshot,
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

    // Business assertions (group chat unified stream):
    // 1. Worker's output appears directly in main group chat messages with seat attribution
    const workerMsg = state1.messages.find((m) => m.senderSeatId === "agent://dsh/worker-1");
    expect(workerMsg).toBeDefined();
    expect(workerMsg!.text).toContain("69 files found");
    expect(workerMsg!.senderRole).toBe("worker");
    expect(workerMsg!.senderHarness).toBe("dsh");
    expect(workerMsg!.replyToTaskId).toBe("tsk_root");

    // 2. Main messages has 1 delegation notice, 1 worker message, and 1 final lead message
    expect(state1.messages.filter((m) => m.delegation).length).toBe(1);
    expect(state1.messages.filter((m) => m.channel === "assistant").length).toBe(2);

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

  it("deduplicates tool.call with same toolCallId by updating in place", () => {
    let state: StoreState = {
      ...initialStoreState,
      seats: {
        "agent://claude-code/lead": {
          seatId: "agent://claude-code/lead",
          harness: "claude-code",
          role: "lead",
          status: "working",
        },
      },
      tasks: {
        tsk_lead: {
          taskId: "tsk_lead",
          from: "agent://user/console",
          to: "agent://claude-code/lead",
          goal: "run tool",
          state: "running",
        },
      },
    };

    // 1. Initial generic/empty tool call (e.g. name: Terminal, input: {})
    state = reduceEvent(state, {
      type: "tool.call",
      runId: "tsk_lead_run1",
      toolCallId: "toolu_abc_123",
      name: "Terminal",
      input: {},
    });

    expect(state.messages.length).toBe(1);
    expect(state.messages[0]!.toolCall?.name).toBe("Terminal");

    // 2. Updated tool call with actual command and input arrives with SAME toolCallId
    state = reduceEvent(state, {
      type: "tool.call",
      runId: "tsk_lead_run1",
      toolCallId: "toolu_abc_123",
      name: "`ls -la`",
      input: { command: "ls -la" },
    });

    // In-place update: exactly 1 tool card exists, updated with command!
    expect(state.messages.length).toBe(1);
    expect(state.messages[0]!.toolCall?.name).toBe("`ls -la`");
    expect(state.messages[0]!.toolCall?.input).toEqual({ command: "ls -la" });
  });

  it("projects A2UI surfaces with worker isolation and deterministic MeshLinkFlow transitions", () => {
    let state: StoreState = {
      ...initialStoreState,
      seats: {
        "agent://claude-code/lead": {
          seatId: "agent://claude-code/lead",
          harness: "claude-code",
          role: "lead",
          status: "idle",
        },
        "agent://codex/worker-1": {
          seatId: "agent://codex/worker-1",
          harness: "codex",
          role: "worker",
          status: "idle",
        },
      },
    };

    state = reduceAction(state, {
      kind: "frame",
      frame: {
        v: 1,
        seq: 1,
        type: "task",
        payload: {
          taskId: "tsk_worker_ui",
          from: "agent://claude-code/lead",
          to: "agent://codex/worker-1",
          goal: "Render test matrix",
          state: "running",
        },
      },
    });

    expect(state.activeFlows).toHaveLength(1);
    expect(state.activeFlows[0]).toMatchObject({
      taskId: "tsk_worker_ui",
      direction: "dispatch",
      status: "active",
      isCrossHarness: true,
    });

    state = reduceAction(state, {
      kind: "frame",
      frame: {
        v: 1,
        seq: 2,
        type: "event",
        payload: {
          type: "run.started",
          runId: "run_w_ui",
          taskId: "tsk_worker_ui",
          seatId: "agent://codex/worker-1",
        },
      },
    });

    state = reduceAction(state, {
      kind: "frame",
      frame: {
        v: 1,
        seq: 3,
        type: "event",
        payload: {
          type: "a2ui.messages",
          runId: "run_w_ui",
          taskId: "tsk_worker_ui",
          seatId: "agent://codex/worker-1",
          surfaceId: "worker-surf-1",
          title: "Test Matrix",
          messages: [
            {
              version: "1.0",
              createSurface: {
                surfaceId: "worker-surf-1",
                catalogId:
                  "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
                components: [
                  { id: "root", component: "Text", text: "Worker UI", variant: "body" },
                ],
              },
            },
          ],
        },
      },
    });

    expect(state.a2uiSurfaces["worker-surf-1"]).toBeDefined();
    // Worker A2UI surface appears directly in main group chat stream with seat metadata
    const surfMsg = state.messages.find((m) => m.a2uiSurfaces?.includes("worker-surf-1"));
    expect(surfMsg).toBeDefined();
    expect(surfMsg!.senderSeatId).toBe("agent://codex/worker-1");
    expect(surfMsg!.senderRole).toBe("worker");

    state = reduceAction(state, {
      kind: "frame",
      frame: {
        v: 1,
        seq: 4,
        type: "event",
        payload: {
          type: "run.finished",
          runId: "run_w_ui",
          status: "ok",
        },
      },
    });

    expect(state.activeFlows.some((f) => f.direction === "dispatch" && f.status === "completed")).toBe(true);
    expect(state.activeFlows.some((f) => f.direction === "return" && f.status === "completed")).toBe(true);
  });

  it("accumulates session token telemetry across runs, computes cleanly without emojis, and resets on session switch", () => {
    let state = initialStoreState;

    state = reduceAction(state, {
      kind: "frame",
      frame: {
        v: 1,
        seq: 1,
        type: "event",
        payload: {
          type: "run.finished",
          runId: "run_1",
          status: "ok",
          usage: {
            inputTokens: 200,
            outputTokens: 100,
            cacheReadTokens: 700,
            cacheCreationTokens: 100,
            durationMs: 2000,
            costUsd: 0.01,
          },
        },
      },
    });

    state = reduceAction(state, {
      kind: "frame",
      frame: {
        v: 1,
        seq: 2,
        type: "event",
        payload: {
          type: "run.finished",
          runId: "run_lead_2",
          status: "failed",
          error: "bad gateway",
          usage: {
            inputTokens: 100,
            outputTokens: 50,
            cacheReadTokens: 300,
            cacheCreationTokens: 0,
            durationMs: 1000,
          },
        },
      },
    });

    expect(state.sessionMetrics).toEqual({
      totalInputTokens: 300,
      totalOutputTokens: 150,
      cacheReadTokens: 1000,
      cacheCreationTokens: 100,
      totalTokens: 1550,
      outputDurationMs: 3000,
      costUsd: 0.01,
      runCount: 2,
    });

    // Failure & cancel messages must be emoji-free
    state = reduceAction(state, { kind: "cancel", reason: "手动中断" });
    const sysText = state.messages.map((m) => m.text || "").join("\n");
    expect(sysText).toContain("主 Agent 运行失败");
    expect(sysText).toContain("已暂停思考");
    expect(/[\p{Extended_Pictographic}\uFE0F]/u.test(sysText)).toBe(false);

    // Switching session resets telemetry cleanly
    state = reduceAction(state, { kind: "switch_session", sessionId: "sess_next" });
    expect(state.sessionMetrics).toEqual(initialStoreState.sessionMetrics);
  });

  it("emits System banner even when Lead produced partial text/tool output before timeout or failure", () => {
    let state = initialStoreState;
    state = reduceAction(state, {
      kind: "frame",
      frame: {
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
    });
    state = reduceAction(state, {
      kind: "frame",
      frame: {
        v: 1,
        seq: 2,
        type: "task",
        payload: {
          taskId: "tsk_timeout_case",
          from: "agent://user/console",
          to: "agent://claude-code/lead",
          goal: "investigate slow API",
          state: "running",
        },
      },
    });
    state = reduceAction(state, {
      kind: "frame",
      frame: {
        v: 1,
        seq: 3,
        type: "event",
        payload: {
          type: "run.started",
          runId: "run_timeout_lead",
          taskId: "tsk_timeout_case",
          seatId: "agent://claude-code/lead",
        },
      },
    });
    state = reduceAction(state, {
      kind: "frame",
      frame: {
        v: 1,
        seq: 4,
        type: "event",
        payload: {
          type: "text.delta",
          runId: "run_timeout_lead",
          text: "正在排查中...",
        },
      },
    });
    state = reduceAction(state, {
      kind: "frame",
      frame: {
        v: 1,
        seq: 5,
        type: "task",
        payload: {
          taskId: "tsk_timeout_case",
          from: "agent://user/console",
          to: "agent://claude-code/lead",
          goal: "investigate slow API",
          state: "timeout",
        },
      },
    });
    state = reduceAction(state, {
      kind: "frame",
      frame: {
        v: 1,
        seq: 6,
        type: "event",
        payload: {
          type: "run.finished",
          runId: "run_timeout_lead",
          status: "cancelled",
        },
      },
    });

    expect(state.isSubmitting).toBe(false);
    expect(state.tasks["tsk_timeout_case"]?.state).toBe("timeout");
    expect(state.seats["agent://claude-code/lead"]?.status).toBe("idle");
    const sysTimeout = state.messages.find((m) => m.channel === "system" && m.runId === "run_timeout_lead");
    expect(sysTimeout).toBeDefined();
    expect(sysTimeout?.text).toContain("执行超时");

    // Verify failure after partial assistant text also emits System message
    state = reduceAction(state, {
      kind: "frame",
      frame: {
        v: 1,
        seq: 7,
        type: "event",
        payload: {
          type: "run.started",
          runId: "run_fail_after_text",
          taskId: "tsk_fail_2",
          seatId: "agent://claude-code/lead",
        },
      },
    });
    state = reduceAction(state, {
      kind: "frame",
      frame: {
        v: 1,
        seq: 8,
        type: "event",
        payload: {
          type: "text.delta",
          runId: "run_fail_after_text",
          text: "先输出了一半",
        },
      },
    });
    state = reduceAction(state, {
      kind: "frame",
      frame: {
        v: 1,
        seq: 9,
        type: "event",
        payload: {
          type: "run.finished",
          runId: "run_fail_after_text",
          status: "failed",
          error: "Gateway 502",
        },
      },
    });
    const sysFail = state.messages.find((m) => m.channel === "system" && m.runId === "run_fail_after_text");
    expect(sysFail?.text).toContain("Gateway 502");
  });

  it("lead.disabled adapter.warn resets optimistic working lead state and failed tasks on disabled seats keep non-error status", () => {
    let state: StoreState = initialStoreState;

    // Seed a Lead seat and a disabled worker seat
    state = reduceAction(state, {
      kind: "frame",
      frame: {
        v: 1,
        seq: 1,
        type: "seat",
        payload: {
          seatId: "agent://claude-code/lead",
          harness: "claude-code",
          role: "lead",
          status: "idle",
          disabled: true,
        },
      },
    });

    state = reduceAction(state, {
      kind: "frame",
      frame: {
        v: 1,
        seq: 2,
        type: "seat",
        payload: {
          seatId: "agent://dsh/worker-1",
          harness: "dsh",
          role: "worker",
          status: "idle",
          disabled: true,
        },
      },
    });

    // Simulate optimistic local prompt send setting isSubmitting + working lead seat
    state = reduceAction(state, {
      kind: "local",
      message: {
        id: "msg_local_1",
        sender: "User",
        channel: "user",
        text: "Hello lead",
        timestamp: "17:00:01",
      },
    });
    expect(state.isSubmitting).toBe(true);
    expect(state.activeRunStartedAt).not.toBeNull();
    expect(state.seats["agent://claude-code/lead"]?.status).toBe("working");

    // Server replies with adapter.warn code: "lead.disabled"
    state = reduceAction(state, {
      kind: "frame",
      frame: {
        v: 1,
        seq: 3,
        type: "event",
        payload: {
          type: "adapter.warn",
          code: "lead.disabled",
          message: "主 Agent (agent://claude-code/lead) 当前已被禁用，请先启用",
        },
      },
    });

    expect(state.isSubmitting).toBe(false);
    expect(state.activeRunStartedAt).toBeNull();
    expect(state.seats["agent://claude-code/lead"]?.status).toBe("idle");

    // Failed task targeting a disabled worker seat must not overwrite seat status with "error"
    state = reduceAction(state, {
      kind: "frame",
      frame: {
        v: 1,
        seq: 4,
        type: "task",
        payload: {
          taskId: "tsk_disabled_worker",
          from: "agent://claude-code/lead",
          to: "agent://dsh/worker-1",
          goal: "test running -> disabled -> failed",
          state: "running",
        },
      },
    });
    state = reduceAction(state, {
      kind: "frame",
      frame: {
        v: 1,
        seq: 5,
        type: "task",
        payload: {
          taskId: "tsk_disabled_worker",
          from: "agent://claude-code/lead",
          to: "agent://dsh/worker-1",
          goal: "test running -> disabled -> failed",
          state: "failed",
        },
      },
    });
    expect(state.seats["agent://dsh/worker-1"]?.status).toBe("idle");
  });

  it("chat.rewind deterministically truncates downstream messages/subThreads/surfaces on recall & edit (S6 replay invariant)", () => {
    const frames: any[] = [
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
        type: "chat",
        payload: {
          id: "u_1",
          clientMsgId: "c_1",
          sender: "You",
          channel: "user",
          text: "第一轮消息",
          timestamp: "10:00:00",
        },
      },
      {
        v: 1,
        seq: 3,
        type: "chat",
        payload: {
          id: "a_1",
          sender: "Lead",
          channel: "assistant",
          text: "第一轮答复",
          timestamp: "10:00:05",
        },
      },
      {
        v: 1,
        seq: 4,
        type: "chat",
        payload: {
          id: "u_2",
          clientMsgId: "c_2",
          sender: "You",
          channel: "user",
          text: "准备撤回的消息",
          timestamp: "10:01:00",
        },
      },
      {
        v: 1,
        seq: 5,
        type: "task",
        payload: {
          taskId: "tsk_sub_2",
          from: "agent://claude-code/lead",
          to: "agent://dsh/worker-1",
          goal: "子任务",
          state: "running",
        },
      },
      {
        v: 1,
        seq: 6,
        type: "event",
        payload: {
          type: "run.started",
          runId: "run_w_2",
          taskId: "tsk_sub_2",
          seatId: "agent://dsh/worker-1",
        },
      },
      {
        v: 1,
        seq: 7,
        type: "event",
        payload: {
          type: "text.delta",
          runId: "run_w_2",
          text: "worker output for turn 2",
        },
      },
      {
        v: 1,
        seq: 8,
        type: "chat.rewind",
        payload: {
          targetMessageId: "u_2",
          targetClientMsgId: "c_2",
          action: "recall",
          recalledText: "准备撤回的消息",
          timestamp: "10:01:10",
        },
      },
    ];

    let state1 = initialStoreState;
    for (const f of frames) {
      state1 = reduceAction(state1, { kind: "frame", frame: f });
    }
    let state2 = initialStoreState;
    for (const f of frames) {
      state2 = reduceAction(state2, { kind: "frame", frame: f });
    }

    // S6 byte-identical deterministic replay
    expect(JSON.stringify(state1)).toBe(JSON.stringify(state2));

    // Turn 1 messages preserved; Turn 2 user message + worker message removed; recall tombstone appended
    expect(state1.messages.map((m) => m.id)).toEqual(["u_1", "a_1", "recalled_u_2"]);
    expect(state1.messages[2]!.recalled?.originalText).toBe("准备撤回的消息");
    expect(state1.isSubmitting).toBe(false);

    // Edit rewind on u_1 truncates without leaving a tombstone
    const edited = reduceAction(state1, {
      kind: "frame",
      frame: {
        v: 1,
        seq: 9,
        type: "chat.rewind",
        payload: {
          targetMessageId: "u_1",
          targetClientMsgId: "c_1",
          action: "edit",
          timestamp: "10:02:00",
        },
      },
    });
    expect(edited.messages).toHaveLength(0);
  });

  it("applySnapshot restores runSeatMap/runTaskMap and resolveRunContext routes lead text.delta after mid-run reconnect", () => {
    const state = applySnapshot(initialStoreState, {
      sessionId: "sess_mid_run",
      seats: [
        {
          seatId: "agent://claude-code/lead",
          harness: "claude-code",
          role: "lead",
          status: "working",
        },
      ],
      tasks: [
        {
          taskId: "tsk_live_42",
          from: "agent://user/console",
          to: "agent://claude-code/lead",
          goal: "check status",
          state: "running",
        },
      ],
      messages: [],
      runSeatMap: { tsk_live_42_1700000000: "agent://claude-code/lead" },
      runTaskMap: { tsk_live_42_1700000000: "tsk_live_42" },
      lastSeq: 12,
    });

    // Even if runId doesn't contain the word "lead", text.delta still routes to main chat
    const afterDelta = reduceEvent(state, {
      type: "text.delta",
      runId: "tsk_live_42_1700000000",
      text: "Recovered lead output after reconnect.",
    });
    expect(afterDelta.messages.some((m) => m.text?.includes("Recovered lead output"))).toBe(true);

    // Also works purely via taskId prefix fallback when runSeatMap wasn't present
    const withoutMap = { ...state, runSeatMap: {}, runTaskMap: {} };
    const afterFallback = reduceEvent(withoutMap, {
      type: "text.delta",
      runId: "tsk_live_42_1700000000",
      text: "Fallback routed output.",
    });
    expect(afterFallback.messages.some((m) => m.text?.includes("Fallback routed output"))).toBe(true);
  });

  it("tracks lastWarning on actionable adapter.warn and clears it when output streams or run finishes", () => {
    let state: StoreState = {
      ...initialStoreState,
      seats: {
        "agent://claude-code/lead": {
          seatId: "agent://claude-code/lead",
          harness: "claude-code",
          role: "lead",
          status: "working",
        },
      },
      isSubmitting: true,
    };

    state = reduceEvent(state, {
      type: "adapter.warn",
      code: "acp.stderr",
      message: "API Error: 429 all_accounts_limited",
    });
    expect(state.lastWarning).toMatchObject({
      code: "acp.stderr",
      message: "API Error: 429 all_accounts_limited",
    });

    // Clears when lead starts streaming output
    state = reduceEvent(state, {
      type: "text.delta",
      runId: "run_lead_ok",
      text: "Recovered reply",
    });
    expect(state.lastWarning).toBeNull();
  });

  it("merges interleaved concurrent @mention streams per runId and tracks multi-agent busy state", () => {
    let state: StoreState = {
      ...initialStoreState,
      seats: {
        "agent://codex/worker-1": {
          seatId: "agent://codex/worker-1",
          harness: "codex",
          role: "worker",
          label: "Codex",
          status: "idle",
        },
        "agent://dsh/worker-2": {
          seatId: "agent://dsh/worker-2",
          harness: "dsh",
          role: "worker",
          label: "DSH",
          status: "idle",
        },
      },
    };

    state = reduceAction(state, {
      kind: "local",
      targetSeatIds: ["agent://codex/worker-1", "agent://dsh/worker-2"],
      message: {
        id: "u_multi",
        sender: "You",
        channel: "user",
        mentions: ["agent://codex/worker-1", "agent://dsh/worker-2"],
        text: "@Codex @DSH 并行检查",
        timestamp: "12:00:00",
      },
    });
    expect(state.seats["agent://codex/worker-1"]?.status).toBe("working");
    expect(state.seats["agent://dsh/worker-2"]?.status).toBe("working");

    // Both tasks start concurrently from console (no delegation card emitted)
    for (const [seq, taskId, to, runId] of [
      [1, "tsk_1", "agent://codex/worker-1", "run_1"],
      [2, "tsk_2", "agent://dsh/worker-2", "run_2"],
    ] as const) {
      state = reduceAction(state, {
        kind: "frame",
        frame: {
          v: 1,
          seq,
          type: "task",
          payload: {
            taskId,
            from: "agent://user/console",
            to,
            goal: "并行检查",
            state: "running",
          },
        },
      });
      state = reduceAction(state, {
        kind: "frame",
        frame: {
          v: 1,
          seq: seq + 10,
          type: "event",
          payload: { type: "run.started", runId, taskId, seatId: to },
        },
      });
    }

    expect(state.messages.some((m) => Boolean(m.delegation))).toBe(false);

    // Interleaved text.delta frames from run_1 and run_2
    state = reduceEvent(state, { type: "text.delta", runId: "run_1", text: "Hello ", seq: 20 });
    state = reduceEvent(state, { type: "text.delta", runId: "run_2", text: "World ", seq: 21 });
    state = reduceEvent(state, { type: "text.delta", runId: "run_1", text: "from Codex", seq: 22 });
    state = reduceEvent(state, { type: "text.delta", runId: "run_2", text: "from DSH", seq: 23 });

    const assistantMsgs = state.messages.filter((m) => m.channel === "assistant");
    expect(assistantMsgs).toHaveLength(2);
    expect(assistantMsgs[0]?.sender).toBe("Codex");
    expect(assistantMsgs[0]?.text).toBe("Hello from Codex");
    expect(assistantMsgs[1]?.sender).toBe("DSH");
    expect(assistantMsgs[1]?.text).toBe("World from DSH");
    expect(state.isSubmitting).toBe(true);

    // First agent finishes -> second still running, so isSubmitting remains true
    state = reduceEvent(state, { type: "run.finished", runId: "run_1", status: "ok", seq: 24 });
    expect(state.seats["agent://codex/worker-1"]?.status).toBe("idle");
    expect(state.isSubmitting).toBe(true);

    // Second agent finishes -> isSubmitting becomes false
    state = reduceEvent(state, { type: "run.finished", runId: "run_2", status: "ok", seq: 25 });
    expect(state.seats["agent://dsh/worker-2"]?.status).toBe("idle");
    expect(state.isSubmitting).toBe(false);
    expect(state.activeRunStartedAt).toBeNull();
  });

  it("removes seat immutably on seat.removed frame and preserves S6 replay determinism", () => {
    const frames: any[] = [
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
          seatId: "agent://codex/worker-1",
          harness: "codex",
          role: "worker",
          status: "idle",
        },
      },
      {
        v: 1,
        seq: 3,
        type: "seat.removed",
        payload: { seatId: "agent://codex/worker-1" },
      },
    ];

    let s1 = initialStoreState;
    for (const f of frames) {
      s1 = reduceAction(s1, { kind: "frame", frame: f });
    }
    let s2 = initialStoreState;
    for (const f of frames) {
      s2 = reduceAction(s2, { kind: "frame", frame: f });
    }

    expect(JSON.stringify(s1)).toBe(JSON.stringify(s2));
    expect(s1.seats["agent://claude-code/lead"]).toBeDefined();
    expect(s1.seats["agent://codex/worker-1"]).toBeUndefined();
    expect(s1.lastSeq).toBe(3);
  });
});
