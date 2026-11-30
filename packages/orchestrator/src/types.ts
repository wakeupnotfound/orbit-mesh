import type {
  HarnessCapabilities,
  SeatHandle,
  SeatSpec,
} from "@orbit/adapter-sdk";
import type {
  HarnessKind,
  RunStatus,
  SeatStatus,
  TaskEnvelope,
} from "@orbit/protocol";

export interface SeatEntry {
  seatId: string; // e.g. agent://codex/worker-1
  harness: HarnessKind;
  role: "lead" | "worker";
  adapterId: string; // registered adapter instance name
  handle: SeatHandle;
  status: SeatStatus;
  disabled?: boolean;
  lastSeenAt: string;
  capabilities?: HarnessCapabilities;
  agentName?: string;
  agentVersion?: string;
  label?: string;
  model?: string;
  actualModel?: string;
  cwd?: string;
  contextUsed?: number;
  contextSize?: number;
  pendingReload?: boolean;
}

export type TaskState =
  | "queued"
  | "dispatched"
  | "running"
  | "done"
  | "failed"
  | "cancelled"
  | "timeout";

export interface TaskRecord {
  envelope: TaskEnvelope;
  parentTaskId: string | null;
  state: TaskState;
  runId?: string;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  resultText?: string;
  error?: string;
  deadlineAt?: number;
}

export interface TaskResult {
  taskId: string;
  status: RunStatus;
  resultText?: string;
  truncated?: boolean;
  error?: string;
}
