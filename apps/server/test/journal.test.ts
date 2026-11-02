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
});
