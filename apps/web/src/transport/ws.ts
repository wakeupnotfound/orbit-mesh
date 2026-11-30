import type { ClientFrame, ServerFrame, Transport } from "./types.js";

export class WsTransport implements Transport {
  private ws: WebSocket | null = null;
  private listeners = new Set<(frame: ServerFrame) => void>();
  private reconnectTimer?: NodeJS.Timeout;
  private backoffMs = 500;
  private maxBackoffMs = 5000;
  private isClosedManually = false;
  private lastReceivedSeq = 0;
  public onAuthFailed?: () => void;

  constructor(private url: string) {}

  connect(): void {
    this.isClosedManually = false;
    this.lastReceivedSeq = 0;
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

          // F2-5: Sequence deduplication
          // Always anchor snapshot watermark to frame.seq (the server bus's actual live seq)
          // rather than a potentially higher stale sessionMeta.lastSeq.
          let shouldAccept = false;
          if (frame.type === "snapshot") {
            this.lastReceivedSeq = frame.seq ?? frame.payload.lastSeq ?? 0;
            shouldAccept = true;
          } else if (frame.seq > this.lastReceivedSeq) {
            this.lastReceivedSeq = frame.seq;
            shouldAccept = true;
          } else if (!frame.seq) {
            shouldAccept = true;
          }

          if (!shouldAccept) {
            // Discard duplicate / stale frame
            return;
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

      this.ws.onclose = (event) => {
        // F2-5: Stop reconnect on 1008 (Policy Violation / Invalid Token)
        if (event.code === 1008) {
          this.isClosedManually = true;
          this.onAuthFailed?.();
          return;
        }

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
