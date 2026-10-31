export type {
  SeatView,
  TaskView,
  ServerFrame,
  ClientFrame,
} from "@orbit/protocol";

import type { ClientFrame, ServerFrame } from "@orbit/protocol";

export interface Transport {
  connect(): void;
  disconnect(): void;
  send(frame: ClientFrame): void;
  onFrame(listener: (frame: ServerFrame) => void): () => void;
}
