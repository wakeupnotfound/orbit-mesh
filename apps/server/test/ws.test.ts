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

    const startSeq = instance.bus.lastSeq;

    // Emit 2 events on bus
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

    // Request resume from startSeq
    ws.send(
      JSON.stringify({
        v: 1,
        type: "resume",
        payload: { lastSeq: startSeq },
      })
    );

    await new Promise((r) => setTimeout(r, 100));

    const helloResumed = receivedFrames.find(
      (f) => f.type === "hello" && (f.payload as any).resumed === true
    );
    expect(helloResumed).toBeDefined();

    // P2-3 verification: frames strictly greater than lastSeq
    const replayedSeqs = receivedFrames
      .filter((f) => f.type === "event")
      .map((f) => f.seq);
    expect(replayedSeqs).toEqual([startSeq + 1, startSeq + 2]);

    ws.close();
    await instance.shutdown();
  });

  it("compiles streamed <a2ui> Express blocks and routes client a2ui.action back to lead", async () => {
    const fakeAdapter = new FakeAdapter("codex", {
      delayMs: 15,
      resultText:
        'Summary ready.\n<a2ui>\nsurface("live-summary")\nt = Text("Done", "body")\nroot = Card(t)\n</a2ui>',
    });

    const instance = await bootServer({
      config: {
        server: { host: "127.0.0.1", port: 59996, token: "ws-a2ui-token" },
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

    await instance.server.listen({ host: "127.0.0.1", port: 59996 });

    const ws = new WebSocket("ws://127.0.0.1:59996/ws?t=ws-a2ui-token");
    const frames: ServerFrame[] = [];
    ws.on("message", (d) => frames.push(JSON.parse(d.toString())));

    await new Promise<void>((resolve) => ws.on("open", () => resolve()));
    await new Promise((r) => setTimeout(r, 50));

    // Trigger agent turn producing <a2ui> block
    ws.send(
      JSON.stringify({
        v: 1,
        type: "send",
        payload: { text: "Build card" },
      })
    );
    await new Promise((r) => setTimeout(r, 150));

    const a2uiEvent = frames.find(
      (f) => f.type === "event" && (f.payload as any).type === "a2ui.messages"
    ) as any;
    expect(a2uiEvent).toBeDefined();
    expect(a2uiEvent.payload.surfaceId).toBe("live-summary");

    // Send a2ui.action back from renderer
    ws.send(
      JSON.stringify({
        v: 1,
        type: "a2ui.action",
        payload: {
          surfaceId: "live-summary",
          name: "confirm_deploy",
          sourceComponentId: "btn_1",
          context: { env: "prod" },
        },
      })
    );
    await new Promise((r) => setTimeout(r, 150));

    const actionChat = frames.find(
      (f) =>
        f.type === "chat" &&
        (f.payload as any).a2uiAction?.actionName === "confirm_deploy"
    );
    expect(actionChat).toBeDefined();

    ws.close();
    await instance.shutdown();
  });

  it("supports message.recall and message.edit over WebSocket with strictly monotonic seqs", async () => {
    const fakeAdapter = new FakeAdapter("codex", {
      delayMs: 15,
      resultText: "Reply from mock lead",
    });

    const instance = await bootServer({
      config: {
        server: { host: "127.0.0.1", port: 59997, token: "ws-rewind-token" },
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

    await instance.server.listen({ host: "127.0.0.1", port: 59997 });

    const ws = new WebSocket("ws://127.0.0.1:59997/ws?t=ws-rewind-token");
    const frames: ServerFrame[] = [];
    ws.on("message", (d) => frames.push(JSON.parse(d.toString())));

    await new Promise<void>((resolve) => ws.on("open", () => resolve()));
    await new Promise((r) => setTimeout(r, 50));

    // 1. Send initial message
    ws.send(
      JSON.stringify({
        v: 1,
        type: "send",
        payload: { text: "Original prompt", clientMsgId: "cmsg_orig" },
      })
    );
    await new Promise((r) => setTimeout(r, 140));

    const userMsg = instance.getProjection().messages.find((m) => m.clientMsgId === "cmsg_orig");
    expect(userMsg).toBeDefined();

    // 2. Edit the message and resend
    ws.send(
      JSON.stringify({
        v: 1,
        type: "message.edit",
        payload: {
          messageId: userMsg!.id,
          clientMsgId: "cmsg_orig",
          text: "Edited prompt v2",
          newClientMsgId: "cmsg_edited_v2",
        },
      })
    );
    await new Promise((r) => setTimeout(r, 180));

    const editRewind = frames.find(
      (f) => f.type === "chat.rewind" && (f.payload as any).action === "edit"
    );
    expect(editRewind).toBeDefined();

    const editedUserMsg = instance.getProjection().messages.find((m) => m.clientMsgId === "cmsg_edited_v2");
    expect(editedUserMsg).toBeDefined();
    expect(editedUserMsg!.text).toBe("Edited prompt v2");
    expect(editedUserMsg!.edited).toBe(true);

    // 3. Recall the edited message
    ws.send(
      JSON.stringify({
        v: 1,
        type: "message.recall",
        payload: {
          messageId: editedUserMsg!.id,
          clientMsgId: "cmsg_edited_v2",
        },
      })
    );
    await new Promise((r) => setTimeout(r, 120));

    const recallRewind = frames.find(
      (f) => f.type === "chat.rewind" && (f.payload as any).action === "recall"
    );
    expect(recallRewind).toBeDefined();
    expect((recallRewind!.payload as any).recalledText).toBe("Edited prompt v2");

    const finalMsgs = instance.getProjection().messages;
    expect(finalMsgs.some((m) => m.recalled?.originalText === "Edited prompt v2")).toBe(true);
    expect(finalMsgs.some((m) => m.channel === "user" && m.text === "Edited prompt v2")).toBe(false);

    // Verify all post-snapshot broadcast frames have strictly monotonic seqs (no seq inversion!)
    const liveSeqs = frames.filter((f) => f.type !== "hello" && f.type !== "snapshot").map((f) => f.seq);
    for (let i = 1; i < liveSeqs.length; i++) {
      expect(liveSeqs[i]!).toBeGreaterThan(liveSeqs[i - 1]!);
    }

    ws.close();
    await instance.shutdown();
  });
});
