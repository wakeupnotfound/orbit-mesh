import type { AgentEvent, HarnessKind, SeatStatus } from "@orbit/protocol";

export interface SeatView {
  seatId: string;
  harness: HarnessKind;
  role: "lead" | "worker";
  status: SeatStatus;
  label?: string;
  cwd?: string;
}

export interface TaskView {
  taskId: string;
  from: string;
  to: string;
  goal: string;
  state: "queued" | "running" | "done" | "failed" | "cancelled" | "timeout";
  parentTaskId?: string | null;
  startedAt?: string;
  finishedAt?: string;
}

export type ServerFrame =
  | {
      v: 1;
      seq: number;
      type: "hello";
      payload: { serverId: string; resumed: boolean };
    }
  | {
      v: 1;
      seq: number;
      type: "snapshot";
      payload: { seats: SeatView[]; tasks: TaskView[]; lastSeq: number };
    }
  | {
      v: 1;
      seq: number;
      type: "event";
      payload: AgentEvent;
    };

export type ClientFrame =
  | { v: 1; type: "send"; payload: { text: string } }
  | { v: 1; type: "resume"; payload: { lastSeq: number } }
  | { v: 1; type: "approval"; payload: { approvalId: string; optionId: string } };

export interface Transport {
  connect(): void;
  disconnect(): void;
  send(frame: ClientFrame): void;
  onFrame(listener: (frame: ServerFrame) => void): () => void;
}
