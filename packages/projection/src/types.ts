import type {
  A2uiSurfaceState,
  ChatMessage,
  SeatView,
  ServerFrame,
  SessionTelemetry,
  TaskView,
} from "@orbit/protocol";

export function createEmptySessionMetrics(): SessionTelemetry {
  return {
    totalInputTokens: 0,
    totalOutputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    totalTokens: 0,
    outputDurationMs: 0,
    costUsd: 0,
    runCount: 0,
  };
}

export interface MeshLinkFlow {
  id: string;
  taskId: string;
  runId?: string;
  fromSeatId: string;
  toSeatId: string;
  isCrossHarness: boolean;
  direction: "dispatch" | "return";
  status: "active" | "completed" | "failed";
  seq: number;
}

export interface StoreState {
  sessionId?: string;
  workspace?: string;
  seats: Record<string, SeatView>;
  tasks: Record<string, TaskView>;
  messages: ChatMessage[]; // Lead's main chat stream
  subThreads: Record<string, ChatMessage[]>; // taskId -> worker's internal stream
  a2uiSurfaces: Record<string, A2uiSurfaceState>; // surfaceId -> A2UI v1.0 surface history
  runSeatMap: Record<string, string>; // runId -> seatId
  runTaskMap: Record<string, string>; // runId -> taskId
  lastSeq: number;
  activeApproval: {
    approvalId: string;
    runId: string;
    title: string;
    detail: string;
  } | null;
  activeFlows: MeshLinkFlow[];
  sessionMetrics: SessionTelemetry;
  isSubmitting?: boolean;
  activeRunStartedAt?: number | null;
  lastWarning?: {
    runId?: string;
    code: string;
    message: string;
    timestamp: string;
  } | null;
}

export const initialStoreState: StoreState = {
  sessionId: "sess_legacy",
  workspace: "",
  seats: {},
  tasks: {},
  messages: [],
  subThreads: {},
  a2uiSurfaces: {},
  runSeatMap: {},
  runTaskMap: {},
  lastSeq: 0,
  activeApproval: null,
  activeFlows: [],
  sessionMetrics: createEmptySessionMetrics(),
  isSubmitting: false,
  activeRunStartedAt: null,
  lastWarning: null,
};

export const HARNESS_COLORS: Record<string, string> = {
  "claude-code": "#f59e0b",
  codex: "#34d399",
  hermes: "#fb923c",
  dsh: "#8ab4f8",
  openclaw: "#f472b6",
  opencode: "#a78bfa",
};

export type UiAction =
  | { kind: "frame"; frame: ServerFrame }
  | { kind: "local"; message: ChatMessage; targetSeatIds?: string[] }
  | { kind: "submit_start" }
  | { kind: "switch_session"; sessionId: string }
  | { kind: "cancel"; sessionId?: string; seatId?: string; reason?: string }
  | {
      kind: "rewind";
      targetMessageId: string;
      targetClientMsgId?: string;
      action: "recall" | "edit";
      recalledText?: string;
      timestamp?: string;
    };
