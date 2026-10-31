import { AgentEventSchema, type AgentEvent } from "@orbit/protocol";
import type { SeatView, TaskView } from "../transport/types.js";
import type { ScriptStep } from "./single-hop.js";

export const initialSeatsThreeHop: SeatView[] = [
  { seatId: "agent://codex/lead", harness: "codex", role: "lead", status: "idle", label: "Codex (Lead)", cwd: "/workspace" },
  { seatId: "agent://hermes/worker-1", harness: "hermes", role: "worker", status: "idle", label: "Hermes (Arch)", cwd: "/workspace" },
  { seatId: "agent://codex/worker-2", harness: "codex", role: "worker", status: "idle", label: "Codex (Test)", cwd: "/workspace" },
];

export const initialTasksThreeHop: TaskView[] = [
  {
    taskId: "tsk_root_01",
    from: "agent://codex/lead",
    to: "agent://hermes/worker-1",
    goal: "微服务重构与跨库端到端测试",
    state: "queued",
  },
  {
    taskId: "tsk_child_02",
    from: "agent://hermes/worker-1",
    to: "agent://codex/worker-2",
    goal: "执行全量回归套件并抓取崩溃日志",
    state: "queued",
    parentTaskId: "tsk_root_01",
  },
];

export const threeHopScript: ScriptStep[] = [
  // 1. Root task starts on Hermes
  {
    delayMs: 300,
    event: AgentEventSchema.parse({
      type: "run.started",
      runId: "run_root_01",
      taskId: "tsk_root_01",
    }),
  },
  {
    delayMs: 500,
    event: AgentEventSchema.parse({
      type: "text.delta",
      runId: "run_root_01",
      channel: "assistant",
      text: "已规划拆分方案，正在派发测试套件到 Codex Worker-2 验证跨库调用...",
    }),
  },
  // 2. Child task starts on Codex Worker-2
  {
    delayMs: 600,
    event: AgentEventSchema.parse({
      type: "run.started",
      runId: "run_child_02",
      taskId: "tsk_child_02",
    }),
  },
  {
    delayMs: 800,
    event: AgentEventSchema.parse({
      type: "tool.call",
      runId: "run_child_02",
      toolCallId: "call_e2e_run",
      name: "bash",
      input: { command: "pnpm test:e2e" },
    }),
  },
  // 3. Child tool fails
  {
    delayMs: 1100,
    event: AgentEventSchema.parse({
      type: "tool.result",
      runId: "run_child_02",
      toolCallId: "call_e2e_run",
      name: "bash",
      ok: false,
      output: "Error: connect ECONNREFUSED 127.0.0.1:5432 (Postgres offline)",
    }),
  },
  {
    delayMs: 700,
    event: AgentEventSchema.parse({
      type: "run.finished",
      runId: "run_child_02",
      status: "failed",
      error: "Postgres database container is not running",
    }),
  },
  // 4. Hermes catches failure and retries
  {
    delayMs: 900,
    event: AgentEventSchema.parse({
      type: "text.delta",
      runId: "run_root_01",
      channel: "thought",
      text: "检测到从任务失败：本地容器未拉起，自动执行 docker-compose up -d db 修复后重试...",
    }),
  },
  {
    delayMs: 800,
    event: AgentEventSchema.parse({
      type: "tool.call",
      runId: "run_root_01",
      toolCallId: "call_docker_up",
      name: "bash",
      input: { command: "docker-compose up -d postgres" },
    }),
  },
  {
    delayMs: 1000,
    event: AgentEventSchema.parse({
      type: "tool.result",
      runId: "run_root_01",
      toolCallId: "call_docker_up",
      name: "bash",
      ok: true,
      output: "Container orbit-postgres started (healthy)",
    }),
  },
  {
    delayMs: 1200,
    event: AgentEventSchema.parse({
      type: "report",
      runId: "run_root_01",
      report: {
        status: "done",
        summary: "数据库恢复后重试通过，微服务拆分验证成功。",
        evidence: ["docker ps: orbit-postgres healthy", "pnpm test:e2e (18 passed)"],
        artifacts: [{ path: "docker-compose.yml", kind: "config" }],
        confidence: "high",
      },
    }),
  },
  {
    delayMs: 500,
    event: AgentEventSchema.parse({
      type: "run.finished",
      runId: "run_root_01",
      status: "ok",
      usage: {
        durationMs: 8200,
        costUsd: 0.042,
        contextUsed: 6800,
        contextSize: 200000,
      },
    }),
  },
];
