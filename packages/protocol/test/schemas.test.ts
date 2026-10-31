import { describe, expect, it } from "vitest";
import {
  AgentEventSchema,
  AgentReportSchema,
  DEFAULT_CONSTRAINTS,
  nextSeatStatus,
  SeatIdSchema,
  SeatSchema,
  TaskEnvelopeSchema,
} from "../src/schemas.js";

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
