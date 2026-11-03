import type {
  AgentEvent,
  ChatMessage,
  SeatView,
  TaskView,
  ServerFrame,
} from "@orbit/protocol";

export interface PacketAnimation {
  id: string;
  runId: string;
  fromSeatId: string;
  toSeatId: string;
  isCrossHarness: boolean;
  type: "dispatch" | "return";
  color: string;
  startedAt: number;
  durationMs: number;
}

export interface StoreState {
  sessionId?: string;
  workspace?: string;
  seats: Record<string, SeatView>;
  tasks: Record<string, TaskView>;
  messages: ChatMessage[]; // Lead's main chat stream
  subThreads: Record<string, ChatMessage[]>; // taskId -> worker's internal stream
  runSeatMap: Record<string, string>; // runId -> seatId
  runTaskMap: Record<string, string>; // runId -> taskId
  lastSeq: number;
  activeApproval: {
    approvalId: string;
    runId: string;
    title: string;
    detail: string;
  } | null;
  packets: PacketAnimation[];
  isSubmitting?: boolean;
  activeRunStartedAt?: number | null;
}

export const initialStoreState: StoreState = {
  sessionId: "sess_legacy",
  workspace: "",
  seats: {},
  tasks: {},
  messages: [],
  subThreads: {},
  runSeatMap: {},
  runTaskMap: {},
  lastSeq: 0,
  activeApproval: null,
  packets: [],
  isSubmitting: false,
  activeRunStartedAt: null,
};

export const HARNESS_COLORS: Record<string, string> = {
  "claude-code": "#b45309",
  codex: "#15803d",
  hermes: "#b45309",
  dsh: "#0369a1",
  openclaw: "#c2410c",
  opencode: "#7e22ce",
};

export type UiAction =
  | { kind: "frame"; frame: ServerFrame }
  | { kind: "local"; message: ChatMessage }
  | { kind: "submit_start" };
