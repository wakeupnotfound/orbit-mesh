import { AgentEventSchema, type AgentEvent } from "@orbit/protocol";
import type { SeatView, TaskView } from "../transport/types.js";
import type { ScriptStep } from "./single-hop.js";

export const initialSeatsFailure: SeatView[] = [
  { seatId: "agent://codex/lead", harness: "codex", role: "lead", status: "idle", label: "ops-lead", cwd: "/workspace" },
  { seatId: "agent://hermes/worker-1", harness: "hermes", role: "worker", status: "idle", label: "disk-manager", cwd: "/workspace" },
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
    delayMs: 200,
    event: AgentEventSchema.parse({
      type: "run.started",
      runId: "run_danger_01",
      taskId: "tsk_fail_01",
    }),
  },
  {
    delayMs: 200,
    event: AgentEventSchema.parse({
      type: "text.delta",
      runId: "run_danger_01",
      channel: "assistant",
      text: "准备清理老旧实例卷，该操作涉及不可逆磁盘擦除，需要人工审批授权...",
    }),
  },
  // Approval request: switches status to 'waiting', WAITS for human action in UI
  {
    delayMs: 300,
    event: AgentEventSchema.parse({
      type: "approval.requested",
      runId: "run_danger_01",
      approvalId: "appr_wipe_disk",
      title: "擦除线上缓存磁盘卷 vol-092ab",
      detail: "将执行 rm -rf /mnt/data/*，无法回滚，请确认是否授权？",
    }),
    waitFor: "approval:appr_wipe_disk",
  },
];
