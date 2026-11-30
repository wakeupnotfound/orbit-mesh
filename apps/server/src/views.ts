import type { SeatView, TaskView } from "@orbit/protocol";
import type { SeatEntry, TaskRecord } from "@orbit/orchestrator";

export function toSeatView(entry: SeatEntry): SeatView {
  return {
    seatId: entry.seatId,
    harness: entry.harness,
    role: entry.role,
    status: entry.status,
    ...(entry.disabled ? { disabled: true } : {}),
    label: entry.label ?? entry.handle.spec.label,
    model: entry.model ?? entry.handle.spec.model ?? entry.handle.agentInfo?.model,
    actualModel: entry.actualModel,
    cwd: entry.cwd ?? entry.handle.spec.cwd,
    agentName: entry.agentName,
    agentVersion: entry.agentVersion,
    contextUsed: entry.contextUsed,
    contextSize: entry.contextSize,
    reportsUsage: entry.capabilities?.reportsUsage,
  };
}

export function toTaskView(record: TaskRecord): TaskView {
  return {
    taskId: record.envelope.taskId,
    from: record.envelope.from,
    to: record.envelope.to,
    goal: record.envelope.goal,
    state: record.state === "dispatched" ? "running" : record.state,
    parentTaskId: record.parentTaskId,
    sessionId: record.envelope.sessionId,
    attachments: record.envelope.attachments,
    startedAt: record.startedAt,
    finishedAt: record.finishedAt,
  };
}
