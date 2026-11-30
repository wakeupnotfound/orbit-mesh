import { describe, it, expect } from "vitest";
import { EventBus } from "../src/bus.js";

describe("EventBus (B1-8)", () => {
  it("assigns monotonically increasing seq starting from 1 synchronously in emit", () => {
    const bus = new EventBus();
    const received: Array<{ type: string; seq: number }> = [];

    bus.subscribe((e, seq) => {
      received.push({ type: e.type, seq });
    });

    bus.emit({ type: "seat.ready", seatId: "agent://codex/worker-1" });
    bus.emit({ type: "run.started", runId: "r1", taskId: "t1" });
    bus.emit({ type: "text.delta", runId: "r1", text: "hello" });

    expect(received.map((r) => r.seq)).toEqual([1, 2, 3]);
    expect(bus.lastSeq).toBe(3);
  });

  it("isolates subscriber errors so one failing subscriber does not affect others", () => {
    const bus = new EventBus();
    const healthyReceived: number[] = [];

    bus.subscribe(() => {
      throw new Error("Failing subscriber error");
    });
    bus.subscribe((_, seq) => {
      healthyReceived.push(seq);
    });

    bus.emit({ type: "seat.ready", seatId: "agent://codex/worker-1" });
    expect(healthyReceived).toEqual([1]);
  });

  it("replays from a given seq and signals truncated when seq falls out of ring buffer", () => {
    const bus = new EventBus(5); // buffer capacity 5

    for (let i = 1; i <= 8; i++) {
      bus.emit({ type: "text.delta", runId: "r1", text: `chunk ${i}` });
    }
    expect(bus.lastSeq).toBe(8);

    // Oldest seq currently in buffer is 4 (items 4, 5, 6, 7, 8)
    // Client has seq 5, requesting replayFrom(5) returns frames 6, 7, 8 without truncation
    const replayNormal = bus.replayFrom(5);
    expect(replayNormal.truncated).toBe(false);
    expect(replayNormal.events.length).toBe(3); // 6, 7, 8
    expect((replayNormal.events[0] as any).seq).toBe(6);

    // Requesting seq 2 (which was evicted) should return truncated: true
    const replayEvicted = bus.replayFrom(2);
    expect(replayEvicted.truncated).toBe(true);
    expect(replayEvicted.events.length).toBe(5);
  });

  it("unsubscribes cleanly", () => {
    const bus = new EventBus();
    const count: number[] = [];
    const unsub = bus.subscribe((_, seq) => count.push(seq));

    bus.emit({ type: "text.delta", runId: "r1", text: "1" });
    unsub();
    bus.emit({ type: "text.delta", runId: "r1", text: "2" });

    expect(count).toEqual([1]);
  });

  it("queues re-entrant emits in strict FIFO order so downstream subscribers never observe inverted seqs", () => {
    const bus = new EventBus();
    const observedBySecondSubscriber: number[] = [];

    // First subscriber synchronously triggers a nested emit (like Dispatcher emitting during run.finished)
    bus.subscribe((event) => {
      if (event.type === "run.finished") {
        bus.emit({ type: "seat.ready", seatId: "agent://codex/lead" });
      }
    });

    // Second subscriber (like ws.ts / journal) must observe seq 1 BEFORE seq 2
    bus.subscribe((_event, seq) => {
      observedBySecondSubscriber.push(seq);
    });

    bus.emit({ type: "run.finished", runId: "r1", status: "ok" });
    expect(observedBySecondSubscriber).toEqual([1, 2]);
  });
});
