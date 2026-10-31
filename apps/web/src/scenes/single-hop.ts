import { AgentEventSchema, type AgentEvent } from "@orbit/protocol";
import type { SeatView, TaskView } from "../transport/types.js";

export const initialSeatsSingleHop: SeatView[] = [
  { seatId: "agent://codex/lead", harness: "codex", role: "lead", status: "idle", label: "orchestrator", cwd: "/workspace" },
  { seatId: "agent://hermes/worker-1", harness: "hermes", role: "worker", status: "idle", label: "cart-fixer", cwd: "/workspace" },
];

export const initialTasksSingleHop: TaskView[] = [
  {
    taskId: "tsk_single_01",
    from: "agent://codex/lead",
    to: "agent://hermes/worker-1",
    goal: "分析并修复购物车结算金额精度丢失问题",
    state: "queued",
  },
];

export interface ScriptStep {
  delayMs: number;
  event: AgentEvent;
  waitFor?: string;
}

// Every event is strictly validated through AgentEventSchema.parse!
export const singleHopScript: ScriptStep[] = [
  {
    delayMs: 400,
    event: AgentEventSchema.parse({
      type: "run.started",
      runId: "run_s1_01",
      taskId: "tsk_single_01",
    }),
  },
  {
    delayMs: 600,
    event: AgentEventSchema.parse({
      type: "text.delta",
      runId: "run_s1_01",
      channel: "thought",
      text: "开始定位购物车金额计算模块，先查看结算核心逻辑...",
    }),
  },
  {
    delayMs: 900,
    event: AgentEventSchema.parse({
      type: "tool.call",
      runId: "run_s1_01",
      toolCallId: "call_git_grep",
      name: "grep",
      input: { pattern: "totalAmount.*float", path: "src/cart" },
    }),
  },
  {
    delayMs: 1200,
    event: AgentEventSchema.parse({
      type: "tool.result",
      runId: "run_s1_01",
      toolCallId: "call_git_grep",
      name: "grep",
      ok: true,
      output: "cart/checkout.ts:42: const total = items.reduce((acc, i) => acc + i.price, 0);",
    }),
  },
  {
    delayMs: 1000,
    event: AgentEventSchema.parse({
      type: "text.delta",
      runId: "run_s1_01",
      channel: "assistant",
      text: "在 checkout.ts 第 42 行发现浮点累加导致精度截断问题，正在引入 Decimal.js 修复并补全单测...",
    }),
  },
  {
    delayMs: 1400,
    event: AgentEventSchema.parse({
      type: "report",
      runId: "run_s1_01",
      report: {
        status: "done",
        summary: "已修复浮点数截断问题，新增 4 条回归用例全部通过。",
        evidence: ["pnpm test cart/checkout.test.ts (4 passed)"],
        artifacts: [{ path: "src/cart/checkout.ts", kind: "diff" }],
        confidence: "high",
      },
    }),
  },
  {
    delayMs: 500,
    event: AgentEventSchema.parse({
      type: "run.finished",
      runId: "run_s1_01",
      status: "ok",
      usage: {
        durationMs: 4500,
        costUsd: 0.018,
        contextUsed: 3200,
        contextSize: 200000,
      },
    }),
  },
];
