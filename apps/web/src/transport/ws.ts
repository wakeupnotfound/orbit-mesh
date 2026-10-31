import type { ClientFrame, ServerFrame, Transport } from "./types.js";

export class WsTransport implements Transport {
  private ws: WebSocket | null = null;
  private listeners = new Set<(frame: ServerFrame) => void>();
  private reconnectTimer?: NodeJS.Timeout;
  private backoffMs = 500;
  private maxBackoffMs = 5000;
  private isClosedManually = false;
  private lastReceivedSeq = 0;

  constructor(private url: string) {}

  connect(): void {
    this.isClosedManually = false;
    this.createSocket();
  }

  private createSocket(): void {
    try {
      this.ws = new WebSocket(this.url);

      this.ws.onopen = () => {
        this.backoffMs = 500;
        if (this.lastReceivedSeq > 0) {
          this.send({
            v: 1,
            type: "resume",
            payload: { lastSeq: this.lastReceivedSeq },
          });
        }
      };

      this.ws.onmessage = (event) => {
        try {
          const frame: ServerFrame = JSON.parse(event.data.toString());
          if (frame.seq && frame.seq > this.lastReceivedSeq) {
            this.lastReceivedSeq = frame.seq;
          }
          for (const l of this.listeners) {
            try {
              l(frame);
            } catch {
              // Ignore subscriber errors
            }
          }
        } catch {
          // Ignore parse errors
        }
      };

      this.ws.onclose = () => {
        if (!this.isClosedManually) {
          this.scheduleReconnect();
        }
      };

      this.ws.onerror = () => {
        // Will trigger onclose
      };
    } catch {
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => {
      this.backoffMs = Math.min(this.maxBackoffMs, this.backoffMs * 1.5);
      this.createSocket();
    }, this.backoffMs);
  }

  disconnect(): void {
    this.isClosedManually = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }

  send(frame: ClientFrame): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(frame));
    }
  }

  onFrame(listener: (frame: ServerFrame) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}
