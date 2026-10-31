import type { SeatView, TaskView } from "@orbit/protocol";
import type { SeatEntry, TaskRecord } from "@orbit/orchestrator";

export function toSeatView(entry: SeatEntry): SeatView {
  return {
    seatId: entry.seatId,
    harness: entry.harness,
    role: entry.role,
    status: entry.status,
    label: entry.handle.spec.label,
    cwd: entry.handle.spec.cwd,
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
    startedAt: record.startedAt,
    finishedAt: record.finishedAt,
  };
}
