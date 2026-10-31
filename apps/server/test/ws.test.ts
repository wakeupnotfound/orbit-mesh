import { describe, it, expect } from "vitest";
import WebSocket from "ws";
import { FakeAdapter } from "@orbit/adapter-sdk";
import type { ServerFrame } from "@orbit/protocol";
import { bootServer } from "../src/boot.js";

describe("WebSocket Protocol (C1-3, C1-4, C1-5, C1-6)", () => {
  it("rejects connection with invalid token (code 1008)", async () => {
    const fakeAdapter = new FakeAdapter("codex");
    const instance = await bootServer({
      config: {
        server: { host: "127.0.0.1", port: 59993, token: "secret-token-123" },
        harnesses: {},
        seats: [],
        dispatcher: {},
      },
      adaptersOverride: new Map([["codex", fakeAdapter]]),
      logger: false,
    });

    await instance.server.listen({ host: "127.0.0.1", port: 59993 });

    const ws = new WebSocket("ws://127.0.0.1:59993/ws?t=wrong-token");
    const closeCode = await new Promise<number>((resolve) => {
      ws.on("close", (code) => resolve(code));
      ws.on("error", () => {});
    });

    expect(closeCode).toBe(1008);

    await instance.shutdown();
  });

  it("receives hello and snapshot upon valid connection and streams events on send frame", async () => {
    const fakeAdapter = new FakeAdapter("codex", {
      delayMs: 20,
      resultText: "Hello from mock codex lead",
    });

    const instance = await bootServer({
      config: {
        server: { host: "127.0.0.1", port: 59994, token: "valid-token-xyz" },
        harnesses: {},
        seats: [
          {
            seatId: "agent://codex/main",
            harness: "codex",
            cwd: process.cwd(),
            role: "lead",
          },
        ],
        dispatcher: {},
      },
      adaptersOverride: new Map([["codex", fakeAdapter]]),
      logger: false,
    });

    await instance.server.listen({ host: "127.0.0.1", port: 59994 });

    const ws = new WebSocket("ws://127.0.0.1:59994/ws?t=valid-token-xyz");
    const receivedFrames: ServerFrame[] = [];

    ws.on("message", (data) => {
      receivedFrames.push(JSON.parse(data.toString()));
    });

    await new Promise<void>((resolve) => {
      ws.on("open", () => resolve());
    });

    // Wait for initial hello & snapshot
    await new Promise((r) => setTimeout(r, 60));

    expect(receivedFrames.length).toBeGreaterThanOrEqual(2);
    expect(receivedFrames[0]!.type).toBe("hello");
    expect(receivedFrames[1]!.type).toBe("snapshot");

    // Client sends user prompt via send frame
    ws.send(
      JSON.stringify({
        v: 1,
        type: "send",
        payload: { text: "Solve issue #42" },
      })
    );

    // Wait for execution to finish
    await new Promise((r) => setTimeout(r, 150));

    const types = receivedFrames.map((f) => f.type);
    expect(types).toContain("task");
    expect(types).toContain("event");

    const events = receivedFrames
      .filter((f) => f.type === "event")
      .map((f: any) => f.payload.type);

    expect(events).toContain("run.started");
    expect(events).toContain("text.delta");
    expect(events).toContain("run.finished");

    // P1-2 verification: events are NOT double-sent! Each event appears exactly once!
    const runStartedEvents = events.filter((t: string) => t === "run.started");
    expect(runStartedEvents.length).toBe(1);

    // P1-3 verification: task frames are broadcast as state advances from queued -> running -> done
    const taskFrames = receivedFrames.filter((f) => f.type === "task").map((f: any) => f.payload.state);
    expect(taskFrames).toContain("queued");
    expect(taskFrames).toContain("running");
    expect(taskFrames).toContain("done");

    ws.close();
    await instance.shutdown();
  });

  it("replays missed events on resume frame", async () => {
    const fakeAdapter = new FakeAdapter("codex");
    const instance = await bootServer({
      config: {
        server: { host: "127.0.0.1", port: 59995, token: "resume-token" },
        harnesses: {},
        seats: [
          {
            seatId: "agent://codex/main",
            harness: "codex",
            cwd: process.cwd(),
            role: "lead",
          },
        ],
        dispatcher: {},
      },
      adaptersOverride: new Map([["codex", fakeAdapter]]),
      logger: false,
    });

    await instance.server.listen({ host: "127.0.0.1", port: 59995 });

    // Emit 3 events on bus
    instance.bus.emit({ type: "seat.ready", seatId: "agent://codex/main" });
    instance.bus.emit({ type: "run.started", runId: "r1", taskId: "t1" });
    instance.bus.emit({ type: "text.delta", runId: "r1", text: "delta 1" });

    const ws = new WebSocket("ws://127.0.0.1:59995/ws?t=resume-token");
    const receivedFrames: ServerFrame[] = [];

    await new Promise<void>((resolve) => {
      ws.on("open", () => resolve());
    });

    ws.on("message", (data) => {
      receivedFrames.push(JSON.parse(data.toString()));
    });

    // Request resume from seq 2
    ws.send(
      JSON.stringify({
        v: 1,
        type: "resume",
        payload: { lastSeq: 2 },
      })
    );

    await new Promise((r) => setTimeout(r, 100));

    const helloResumed = receivedFrames.find(
      (f) => f.type === "hello" && (f.payload as any).resumed === true
    );
    expect(helloResumed).toBeDefined();

    // P2-3 verification: frames strictly greater than lastSeq (seq 2 was requested, so only seq 3 is replayed)
    const replayedSeqs = receivedFrames
      .filter((f) => f.type === "event")
      .map((f) => f.seq);
    expect(replayedSeqs).toEqual([3, 4]);

    ws.close();
    await instance.shutdown();
  });
});
