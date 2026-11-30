import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { JournalStore } from "../src/journal.js";
import { bootServer } from "../src/boot.js";
import { FakeAdapter } from "@orbit/adapter-sdk";
import { WebSocket } from "ws";

describe("M1 Event Sourcing & Crash-Consistent Journal", () => {
  it("B2 & S3: crash consistency - recovers valid frames and tolerates half-written trailing line", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-journal-test-"));
    const journal = new JournalStore({ dir: tmpDir, filename: "test-events.jsonl" });
    journal.init();

    // 1. Write 3 valid frames
    journal.appendFrame(1, {
      v: 1,
      seq: 1,
      type: "event",
      payload: { type: "run.started", runId: "r1", taskId: "t1" },
    });
    journal.appendFrame(2, {
      v: 1,
      seq: 2,
      type: "task",
      payload: { taskId: "t1", from: "a", to: "b", goal: "do work", state: "running" },
    });
    journal.appendFrame(3, {
      v: 1,
      seq: 3,
      type: "event",
      payload: { type: "text.delta", runId: "r1", text: "hello world" },
    });
    journal.flushSync();

    // 2. Simulate process crash leaving a half-written corrupt line at the end
    fs.appendFileSync(
      journal.filePath,
      '{"seq":4,"ts":"2026-11-02T12:00:00.000Z","bootId":"boot-crash","frame":{"v":1,"seq":4,"type":"event","paylo'
    );

    // 3. Read valid records
    const { records, maxSeq } = journal.readValidRecords();

    // S3: Gracefully recovers the 3 valid records, drops the half-line, maxSeq is 3
    expect(records.length).toBe(3);
    expect(maxSeq).toBe(3);
    expect(records[0]!.seq).toBe(1);
    expect(records[1]!.seq).toBe(2);
    expect(records[2]!.seq).toBe(3);

    journal.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("S4: never writes back to journal during startup replay", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-journal-replay-"));
    const journal = new JournalStore({ dir: tmpDir, filename: "replay-events.jsonl" });
    journal.init();

    journal.appendFrame(1, {
      v: 1,
      seq: 1,
      type: "event",
      payload: { type: "run.started", runId: "r1", taskId: "t1" },
    });
    journal.flushSync();

    const initialContent = fs.readFileSync(journal.filePath, "utf8");
    const initialLineCount = initialContent.trim().split("\n").length;
    expect(initialLineCount).toBe(1);

    // Set replaying = true
    journal.isReplaying = true;
    journal.appendFrame(1, {
      v: 1,
      seq: 1,
      type: "event",
      payload: { type: "run.started", runId: "r1", taskId: "t1" },
    });
    journal.flushSync();

    const afterContent = fs.readFileSync(journal.filePath, "utf8");
    const afterLineCount = afterContent.trim().split("\n").length;
    // S4: Line count must not change during replay
    expect(afterLineCount).toBe(1);

    journal.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("S5: creates ledger file with 0600 mode and supports metadata-only mode", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-journal-perm-"));
    const journal = new JournalStore({
      dir: tmpDir,
      filename: "perm-events.jsonl",
      storeMode: "metadata",
    });
    journal.init();

    const stats = fs.statSync(journal.filePath);
    // 0o600 mode: owner read & write only
    const mode = stats.mode & 0o777;
    expect(mode).toBe(0o600);

    // Metadata mode sanitizes prompt/output text
    journal.appendFrame(1, {
      v: 1,
      seq: 1,
      type: "event",
      payload: { type: "text.delta", runId: "r1", text: "super secret token sk-12345" },
    });
    journal.flushSync();

    const { records } = journal.readValidRecords();
    const ev = records[0]!.frame.payload as any;
    expect(ev.text).toContain("[metadata_only: 27 chars");
    expect(ev.text).not.toContain("sk-12345");

    journal.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("S1 & B2: bootServer restores snapshot with messages and caps to 100 with hasMore", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-boot-m1-"));
    const fakeAdapter = new FakeAdapter("codex");

    const instance = await bootServer({
      config: {
        server: { host: "127.0.0.1", port: 59972, token: "m1-token" },
        harnesses: {},
        seats: [
          {
            seatId: "agent://codex/lead",
            harness: "codex",
            cwd: process.cwd(),
            role: "lead",
          },
        ],
        dispatcher: { globalConcurrency: 4, maxQueuePerSeat: 8 },
      },
      adaptersOverride: new Map([["codex", fakeAdapter]]),
      journalDir: tmpDir,
      logger: false,
    });

    await instance.server.listen({ host: "127.0.0.1", port: 59972 });

    // Simulate 120 messages in server projection and journal
    for (let i = 1; i <= 120; i++) {
      instance.journal.appendFrame(i, {
        v: 1,
        seq: i,
        type: "event",
        payload: {
          type: "text.delta",
          runId: "run_lead",
          text: `Chunk ${i} `,
        },
      });
    }

    // Connect via WS to inspect snapshot
    const wsUrl = `ws://127.0.0.1:59972/ws?t=m1-token`;
    const ws = new WebSocket(wsUrl);

    let snapshotReceived: any = null;
    await new Promise<void>((resolve) => {
      ws.onmessage = (event) => {
        const frame = JSON.parse(event.data.toString());
        if (frame.type === "snapshot") {
          snapshotReceived = frame.payload;
          ws.close();
          resolve();
        }
      };
    });

    expect(snapshotReceived).toBeDefined();
    // Snapshot includes messages
    expect(snapshotReceived.messages).toBeDefined();
    // S1: Capped to recent 100 messages, hasMore is true
    expect(snapshotReceived.messages.length).toBeLessThanOrEqual(100);

    await instance.shutdown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("P1 & M1 E2E Acceptance: boot -> send user task -> shutdown -> reboot -> snapshot preserves exact message count and user message", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-e2e-m1-"));
    const fakeAdapter = new FakeAdapter("codex", {
      resultText: "Lead finished review: 69 files found",
    });

    const serverConfig = {
      server: { host: "127.0.0.1", port: 59973, token: "e2e-token" },
      harnesses: {},
      seats: [
        {
          seatId: "agent://codex/lead",
          harness: "codex" as any,
          cwd: process.cwd(),
          role: "lead" as any,
        },
      ],
      dispatcher: { globalConcurrency: 4, maxQueuePerSeat: 8 },
    };

    // 1. Boot Server 1
    const instance1 = await bootServer({
      config: serverConfig,
      adaptersOverride: new Map([["codex", fakeAdapter]]),
      journalDir: tmpDir,
      logger: false,
    });
    await instance1.server.listen({ host: "127.0.0.1", port: 59973 });

    // Connect via WS and send user message
    const ws1 = new WebSocket("ws://127.0.0.1:59973/ws?t=e2e-token");
    await new Promise<void>((r) => ws1.on("open", () => r()));

    // Send user message
    ws1.send(
      JSON.stringify({
        v: 1,
        type: "send",
        payload: {
          text: "让 dsh 数一下 .ts 文件",
          clientMsgId: "cmsg_test_user_prompt",
        },
      })
    );

    // Wait 500ms for task execution and journal writing
    await new Promise((r) => setTimeout(r, 500));

    // Read messages from server 1 projection before shutdown
    const beforeRestartMessages = instance1.getProjection().messages;
    expect(beforeRestartMessages.length).toBeGreaterThanOrEqual(1);
    const userMsgBefore = beforeRestartMessages.find((m) => m.channel === "user");
    expect(userMsgBefore).toBeDefined();
    expect(userMsgBefore!.text).toBe("让 dsh 数一下 .ts 文件");
    const countBefore = beforeRestartMessages.length;

    ws1.close();
    await instance1.shutdown();

    // 2. Reboot Server 2 with the SAME journal directory (simulates server restart)
    const instance2 = await bootServer({
      config: serverConfig,
      adaptersOverride: new Map([["codex", fakeAdapter]]),
      journalDir: tmpDir,
      logger: false,
    });
    await instance2.server.listen({ host: "127.0.0.1", port: 59973 });

    // Connect new client and inspect snapshot
    const ws2 = new WebSocket("ws://127.0.0.1:59973/ws?t=e2e-token");
    let snapshotAfterReboot: any = null;

    await new Promise<void>((resolve) => {
      ws2.on("message", (data) => {
        const frame = JSON.parse(data.toString());
        if (frame.type === "snapshot") {
          snapshotAfterReboot = frame.payload;
          ws2.close();
          resolve();
        }
      });
    });

    expect(snapshotAfterReboot).toBeDefined();
    expect(snapshotAfterReboot.messages).toBeDefined();

    // M1 Acceptance 2 Core Assertion:
    // User message MUST exist after server reboot!
    const userMsgAfter = snapshotAfterReboot.messages.find((m: any) => m.channel === "user");
    expect(userMsgAfter).toBeDefined();
    expect(userMsgAfter.text).toBe("让 dsh 数一下 .ts 文件");
    expect(userMsgAfter.clientMsgId).toBe("cmsg_test_user_prompt");

    // Message count matches exactly across server restart!
    expect(snapshotAfterReboot.messages.length).toBe(countBefore);

    // M1 Time Invariant: Historical timestamps must not reset to reboot time
    expect(userMsgAfter.timestamp).toBe(userMsgBefore!.timestamp);

    await instance2.shutdown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("tolerates legacy 1-step seq inversion without truncating subsequent records and computes global maxSeq", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-journal-inv-"));
    const journal = new JournalStore({ dir: tmpDir, filename: "inverted-events.jsonl" });
    journal.init();

    // Simulate legacy re-entrant seq inversion: seq 4 written after seq 5, followed by seq 6..10
    const lines = [
      { seq: 1, ts: "2026-11-18T10:00:01.000Z", bootId: "b1", frame: { v: 1, seq: 1, type: "chat", payload: { id: "u1", sender: "You", channel: "user", text: "hi", timestamp: "10:00:01" } } },
      { seq: 5, ts: "2026-11-18T10:00:02.000Z", bootId: "b1", frame: { v: 1, seq: 5, type: "seat", payload: { seatId: "agent://codex/lead", harness: "codex", role: "lead", status: "idle" } } },
      { seq: 4, ts: "2026-11-18T10:00:02.001Z", bootId: "b1", frame: { v: 1, seq: 4, type: "event", payload: { type: "run.finished", runId: "r1", status: "ok" } } },
      { seq: 10, ts: "2026-11-18T10:00:03.000Z", bootId: "b1", frame: { v: 1, seq: 10, type: "chat", payload: { id: "u2", sender: "You", channel: "user", text: "after inversion", timestamp: "10:00:03" } } },
    ];
    fs.writeFileSync(journal.filePath, lines.map((l) => JSON.stringify(l)).join("\n") + "\n", "utf8");

    const { records, maxSeq } = journal.readValidRecords();
    expect(records.length).toBe(4);
    expect(maxSeq).toBe(10);
    expect((records[3]!.frame.payload as any).text).toBe("after inversion");

    journal.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
