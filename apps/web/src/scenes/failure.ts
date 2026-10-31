import { AgentEventSchema, type AgentEvent } from "@orbit/protocol";
import type { SeatView, TaskView } from "../transport/types.js";
import type { ScriptStep } from "./single-hop.js";

export const initialSeatsFailure: SeatView[] = [
  { seatId: "agent://codex/lead", harness: "codex", role: "lead", status: "idle", label: "Codex (Lead)", cwd: "/workspace" },
  { seatId: "agent://hermes/worker-1", harness: "hermes", role: "worker", status: "idle", label: "Hermes (Deployer)", cwd: "/workspace" },
];

export const initialTasksFailure: TaskView[] = [
  {
    taskId: "tsk_fail_01",
    from: "agent://codex/lead",
    to: "agent://hermes/worker-1",
    goal: "生产集群危险运维指令执行",
    state: "queued",
  },
];

export const failureScript: ScriptStep[] = [
  {
    delayMs: 300,
    event: AgentEventSchema.parse({
      type: "run.started",
      runId: "run_danger_01",
      taskId: "tsk_fail_01",
    }),
  },
  {
    delayMs: 500,
    event: AgentEventSchema.parse({
      type: "text.delta",
      runId: "run_danger_01",
      channel: "assistant",
      text: "准备清理老旧实例卷，该操作涉及不可逆磁盘擦除，需要人工审批授权...",
    }),
  },
  // Approval request: switches status to 'waiting'
  {
    delayMs: 700,
    event: AgentEventSchema.parse({
      type: "approval.requested",
      runId: "run_danger_01",
      approvalId: "appr_wipe_disk",
      title: "擦除线上缓存磁盘卷 vol-092ab",
      detail: "将执行 rm -rf /mnt/data/*，无法回滚，请确认是否授权？",
    }),
  },
  // User cancels/rejects in UI
  {
    delayMs: 1600,
    event: AgentEventSchema.parse({
      type: "run.finished",
      runId: "run_danger_01",
      status: "cancelled",
      error: "用户拒绝审批操作，任务被安全中断",
    }),
  },
  // Seat process terminated / disconnected
  {
    delayMs: 500,
    event: AgentEventSchema.parse({
      type: "adapter.warn",
      runId: "run_danger_01",
      code: "acp.exit",
      message: "Process for seat agent://hermes/worker-1 exited: code=0, signal=SIGTERM",
    }),
  },
];
