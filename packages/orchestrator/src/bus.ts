import type { AgentEvent } from "@orbit/protocol";

export class EventBus {
  private seq = 0;
  private readonly buffer: Array<{ event: AgentEvent; seq: number }> = [];
  private readonly maxBufferSize: number;
  private readonly subscribers = new Set<
    (event: AgentEvent, seq: number) => void
  >();
  private isDispatching = false;
  private readonly pendingEmits: Array<AgentEvent & { seq?: number }> = [];

  constructor(maxBufferSize = 1000) {
    this.maxBufferSize = maxBufferSize;
  }

  get lastSeq(): number {
    return this.seq;
  }

  setInitialSeq(initialSeq: number): void {
    this.seq = Math.max(this.seq, initialSeq);
  }

  nextSeq(): number {
    return ++this.seq;
  }

  emit(event: AgentEvent & { seq?: number }): void {
    if (this.isDispatching) {
      this.pendingEmits.push(event);
      return;
    }

    this.isDispatching = true;
    try {
      let nextEvent: (AgentEvent & { seq?: number }) | undefined = event;
      while (nextEvent) {
        this.dispatchOne(nextEvent);
        nextEvent = this.pendingEmits.shift();
      }
    } finally {
      this.isDispatching = false;
    }
  }

  private dispatchOne(event: AgentEvent & { seq?: number }): void {
    const currentSeq = event.seq ?? ++this.seq;
    if (event.seq && event.seq > this.seq) {
      this.seq = event.seq;
    }
    const sequencedEvent: AgentEvent & { seq: number } = {
      ...event,
      seq: currentSeq,
    };

    if (this.buffer.length >= this.maxBufferSize) {
      this.buffer.shift();
    }
    this.buffer.push({ event: sequencedEvent, seq: currentSeq });

    for (const sub of this.subscribers) {
      try {
        sub(sequencedEvent, currentSeq);
      } catch {
        // Subscriber error must not affect other subscribers
      }
    }
  }

  subscribe(fn: (e: AgentEvent, seq: number) => void): () => void {
    this.subscribers.add(fn);
    return () => {
      this.subscribers.delete(fn);
    };
  }

  replayFrom(
    seq: number,
    limit?: number
  ): { events: AgentEvent[]; truncated: boolean } {
    if (this.buffer.length === 0) {
      return { events: [], truncated: false };
    }

    const oldestSeq = this.buffer[0]!.seq;
    if (seq < oldestSeq - 1) {
      // Requested seq fell out of the ring buffer window
      const events = this.buffer.slice(0, limit).map((b) => b.event);
      return { events, truncated: true };
    }

    // Client already has 'seq', replay frames with seq > requested
    const matching = this.buffer.filter((b) => b.seq > seq);
    const events = (limit ? matching.slice(0, limit) : matching).map(
      (b) => b.event
    );

    return { events, truncated: false };
  }
}
