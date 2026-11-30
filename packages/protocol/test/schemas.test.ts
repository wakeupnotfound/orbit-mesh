import { describe, expect, it } from "vitest";
import {
  AgentEventSchema,
  ServerFrameSchema,
  ClientFrameSchema,
  AgentReportSchema,
  DEFAULT_CONSTRAINTS,
  nextSeatStatus,
  SeatIdSchema,
  SeatSchema,
  TaskEnvelopeSchema,
  redactSensitiveText,
  redactSensitiveValue,
  collectSecretsFromConfig,
} from "../src/index.js";

describe("SeatId", () => {
  it("接受 agent://harness/name", () => {
    expect(SeatIdSchema.parse("agent://codex/worker-1")).toBe("agent://codex/worker-1");
  });

  it("拒绝缺少 harness 段的 id", () => {
    expect(SeatIdSchema.safeParse("agent://worker-1").success).toBe(false);
  });

  it("拒绝大写与空格", () => {
    expect(SeatIdSchema.safeParse("agent://Codex/Worker 1").success).toBe(false);
  });
});

describe("Seat", () => {
  it("默认是 worker + idle", () => {
    const seat = SeatSchema.parse({
      id: "agent://hermes/mainer",
      harness: "hermes",
      label: "Hermes 主机",
      cwd: "/tmp/repo",
    });
    expect(seat.role).toBe("worker");
    expect(seat.status).toBe("idle");
  });
});

describe("TaskEnvelope", () => {
  const base = {
    taskId: "tsk_1",
    from: "agent://claude-code/main",
    to: "agent://hermes/worker-1",
    intent: "delegate",
    goal: "跑通 pnpm test",
    createdAt: "2026-10-31T10:00:00+08:00",
  };

  it("缺省 constraints 时给出 deadline 与 maxHops", () => {
    const task = TaskEnvelopeSchema.parse(base);
    expect(task.constraints.deadlineMs).toBe(900_000);
    expect(task.constraints.maxHops).toBe(2);
    expect(task.constraints).toEqual(DEFAULT_CONSTRAINTS);
    expect(task.context).toEqual({});
  });

  it("保持显式传入的 constraints", () => {
    const task = TaskEnvelopeSchema.parse({
      ...base,
      constraints: { maxHops: 1, deadlineMs: 1000, allowedTools: ["bash"] },
    });
    expect(task.constraints.maxHops).toBe(1);
    expect(task.constraints.allowedTools).toEqual(["bash"]);
  });

  it("拒绝空 goal 与超限 maxHops", () => {
    expect(TaskEnvelopeSchema.safeParse({ ...base, goal: "" }).success).toBe(false);
    expect(
      TaskEnvelopeSchema.safeParse({ ...base, constraints: { maxHops: 9 } }).success,
    ).toBe(false);
  });
});

describe("AgentReport", () => {
  it("evidence / artifacts 默认空数组，confidence 默认 high", () => {
    const r = AgentReportSchema.parse({ status: "done", summary: "测试通过" });
    expect(r.evidence).toEqual([]);
    expect(r.artifacts).toEqual([]);
    expect(r.confidence).toBe("high");
  });
});

describe("AgentEvent", () => {
  it("解析 run.finished 并携带 usage", () => {
    const e = AgentEventSchema.parse({
      type: "run.finished",
      runId: "run_1",
      status: "ok",
      usage: { durationMs: 1234 },
    });
    expect(e.type).toBe("run.finished");
  });

  it("拒绝未知事件类型", () => {
    expect(AgentEventSchema.safeParse({ type: "run.exploded", runId: "r" }).success).toBe(false);
  });

  it("approval.requested 的 detail 可省略", () => {
    const e = AgentEventSchema.parse({
      type: "approval.requested",
      runId: "run_1",
      approvalId: "ap_1",
      title: "允许执行 rm -rf build",
    });
    expect(e.type === "approval.requested" && e.detail).toBe("");
  });

  it("text.delta 支持 optional channel（默认为 assistant，支持 thought，拒绝非法值）", () => {
    const e1 = AgentEventSchema.parse({
      type: "text.delta",
      runId: "run_1",
      text: "hello",
    });
    expect(e1.type === "text.delta" && (e1.channel ?? "assistant")).toBe("assistant");

    const e2 = AgentEventSchema.parse({
      type: "text.delta",
      runId: "run_1",
      text: "thinking...",
      channel: "thought",
    });
    expect(e2.type === "text.delta" && e2.channel).toBe("thought");

    expect(
      AgentEventSchema.safeParse({
        type: "text.delta",
        runId: "run_1",
        text: "bad",
        channel: "invalid_channel",
      }).success
    ).toBe(false);
  });

  it("tool.call 与 tool.result 支持 optional toolCallId 与 output，向后兼容", () => {
    // With toolCallId
    const c1 = AgentEventSchema.parse({
      type: "tool.call",
      runId: "run_1",
      toolCallId: "call_1",
      name: "bash",
      input: { cmd: "ls" },
    });
    expect(c1.type === "tool.call" && c1.toolCallId).toBe("call_1");

    // Without toolCallId (backward compatible)
    const c2 = AgentEventSchema.parse({
      type: "tool.call",
      runId: "run_1",
      name: "bash",
      input: {},
    });
    expect(c2.type === "tool.call" && c2.toolCallId).toBeUndefined();

    // Result with output
    const r1 = AgentEventSchema.parse({
      type: "tool.result",
      runId: "run_1",
      toolCallId: "call_1",
      name: "bash",
      ok: true,
      output: "file.txt",
    });
    expect(r1.type === "tool.result" && r1.output).toBe("file.txt");

    // Reject empty toolCallId
    expect(
      AgentEventSchema.safeParse({
        type: "tool.call",
        runId: "run_1",
        toolCallId: "",
        name: "bash",
        input: {},
      }).success
    ).toBe(false);
  });

  it("run.finished 支持 optional truncated 与 error 字段", () => {
    const e = AgentEventSchema.parse({
      type: "run.finished",
      runId: "run_1",
      status: "ok",
      truncated: true,
      error: "Hit max tokens",
    });
    expect(e.type === "run.finished" && e.truncated).toBe(true);
    expect(e.type === "run.finished" && e.error).toBe("Hit max tokens");

    // Reject non-boolean truncated
    expect(
      AgentEventSchema.safeParse({
        type: "run.finished",
        runId: "run_1",
        status: "ok",
        truncated: "yes",
      }).success
    ).toBe(false);
  });
});

describe("nextSeatStatus", () => {
  it("run.started → working，approval → waiting", () => {
    expect(nextSeatStatus("idle", { type: "run.started", runId: "r", taskId: "t" })).toBe("working");
    expect(
      nextSeatStatus("working", {
        type: "approval.requested",
        runId: "r",
        approvalId: "a",
        title: "x",
        detail: "",
      }),
    ).toBe("waiting");
  });

  it("失败 → error，正常结束 → idle", () => {
    expect(nextSeatStatus("working", { type: "run.finished", runId: "r", status: "failed" })).toBe("error");
    expect(nextSeatStatus("working", { type: "run.finished", runId: "r", status: "ok" })).toBe("idle");
  });

  it("文本增量不改变状态", () => {
    expect(nextSeatStatus("working", { type: "text.delta", runId: "r", text: "hi" })).toBe("working");
  });
});
describe("ServerFrame & ClientFrame (C1)", () => {
  it("解析 ServerFrame: hello, snapshot, event, task, seat", () => {
    const hello = ServerFrameSchema.parse({
      v: 1,
      seq: 1,
      type: "hello",
      payload: { serverId: "srv_1", resumed: false },
    });
    expect(hello.type).toBe("hello");

    const snapshot = ServerFrameSchema.parse({
      v: 1,
      seq: 2,
      type: "snapshot",
      payload: {
        seats: [
          {
            seatId: "agent://codex/main",
            harness: "codex",
            role: "lead",
            status: "idle",
          },
        ],
        tasks: [
          {
            taskId: "t1",
            from: "agent://codex/main",
            to: "agent://codex/worker-1",
            goal: "build",
            state: "running",
          },
        ],
        lastSeq: 2,
      },
    });
    expect(snapshot.type).toBe("snapshot");

    const taskFrame = ServerFrameSchema.parse({
      v: 1,
      seq: 3,
      type: "task",
      payload: {
        taskId: "t1",
        from: "agent://codex/main",
        to: "agent://codex/worker-1",
        goal: "build",
        state: "cancelled",
      },
    });
    expect(taskFrame.type).toBe("task");

    const seatFrame = ServerFrameSchema.parse({
      v: 1,
      seq: 4,
      type: "seat",
      payload: {
        seatId: "agent://codex/main",
        harness: "codex",
        role: "lead",
        status: "working",
      },
    });
    expect(seatFrame.type).toBe("seat");
  });

  it("解析 ClientFrame: send, resume, approval", () => {
    const send = ClientFrameSchema.parse({
      v: 1,
      type: "send",
      payload: { text: "Hello" },
    });
    expect(send.type).toBe("send");

    const resume = ClientFrameSchema.parse({
      v: 1,
      type: "resume",
      payload: { lastSeq: 42 },
    });
    expect(resume.type).toBe("resume");

    const approval = ClientFrameSchema.parse({
      v: 1,
      type: "approval",
      payload: { approvalId: "appr_1", optionId: "allow" },
    });
    expect(approval.type).toBe("approval");

    const cancel = ClientFrameSchema.parse({
      v: 1,
      type: "cancel",
      payload: { sessionId: "sess_1", reason: "用户手动暂停" },
    });
    expect(cancel.type).toBe("cancel");
    expect((cancel as any).payload.reason).toBe("用户手动暂停");
  });
});

describe("redactSensitiveText & redactSensitiveValue", () => {
  it("遮蔽 Bearer 头、sk- 密钥、环境变量、URL 查询参数与用户主目录", () => {
    const cmd =
      'curl -s -H "Authorization: Bearer sk-tp-MjE2LTabc1234567890" https://api.example.com/v1?t=orbit-secret-999 --data \'{"apiKey":"my-json-secret-value","totalTokens":1024}\'';
    const redacted = redactSensitiveText(cmd);
    expect(redacted).not.toContain("sk-tp-MjE2LTabc1234567890");
    expect(redacted).not.toContain("orbit-secret-999");
    expect(redacted).not.toContain("my-json-secret-value");
    expect(redacted).toContain("Authorization: Bearer [REDACTED]");
    expect(redacted).toContain("?t=[REDACTED]");
    expect(redacted).toContain('"totalTokens":1024');

    const envText = "DEEPSEEK_API_KEY=sk-1234567890abcdef workdir=/Users/alice/Documents/repo";
    const redactedEnv = redactSensitiveText(envText);
    expect(redactedEnv).toBe("DEEPSEEK_API_KEY=[REDACTED] workdir=~/Documents/repo");
  });

  it("收集配置密钥并在结构化对象中遮蔽（保留功能性 workspace/cwd 字段）", () => {
    const secrets = collectSecretsFromConfig(
      {
        harnesses: {
          dsh: { apiKey: "custom-secret-alpha-9876", env: { CUSTOM_TOKEN: "tok-beta-123456" } },
        },
      },
      "daemon-token-xyz",
    );
    expect(secrets).toContain("custom-secret-alpha-9876");
    expect(secrets).toContain("tok-beta-123456");
    expect(secrets).toContain("daemon-token-xyz");

    const frame = redactSensitiveValue(
      {
        type: "tool.call",
        workspace: "/Users/alice/Projects/orbit-mesh",
        input: {
          command: "echo custom-secret-alpha-9876 && ls /Users/alice/Projects/orbit-mesh",
          token: "bearer-nested-tok",
        },
        usage: { inputTokens: 120, totalTokens: 150 },
      },
      { extraSecrets: secrets },
    );
    expect(frame.workspace).toBe("/Users/alice/Projects/orbit-mesh");
    expect(frame.input.command).toBe("echo [REDACTED] && ls ~/Projects/orbit-mesh");
    expect(frame.input.token).toBe("[REDACTED]");
    expect(frame.usage.totalTokens).toBe(150);
  });
});
