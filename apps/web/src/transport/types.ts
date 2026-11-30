export type {
  SeatView,
  TaskView,
  ServerFrame,
  ClientFrame,
} from "@orbit/protocol";

import type { ClientFrame, ServerFrame } from "@orbit/protocol";

export interface HarnessVisualInfo {
  id: string;
  name?: string;
  configured: boolean;
  status?: "ok" | "missing" | "error";
  disabled?: boolean;
}

export interface Transport {
  connect(): void;
  disconnect(): void;
  send(frame: ClientFrame): void;
  onFrame(listener: (frame: ServerFrame) => void): () => void;
}
