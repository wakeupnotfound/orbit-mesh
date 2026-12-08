import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { FakeAdapter } from "@orbit/adapter-sdk";
import type { TaskRecord } from "@orbit/orchestrator";
import { TaskEnvelopeSchema } from "@orbit/protocol";
import { bootServer } from "../src/boot.js";
import { OrbitLogger } from "../src/logger.js";
import { PtySessionManager } from "../src/workspace-pty.js";

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)
  );
  return sorted[idx]!;
}

describe("Orbit Mesh Stress & Load Benchmarks", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const d of tempDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it("Scenario 1: high-throughput log burst (10,000 entries), bounded memory, secret redaction & multi-rotation", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-stress-log-"));
    tempDirs.push(dir);

    const logger = new OrbitLogger({
      dir,
      minLevel: "info",
      maxMemoryEntries: 2000,
      maxFileBytes: 64 * 1024,
      maxRotatedFiles: 3,
      getSecrets: () => ["stress-secret-xyz"],
    });
    logger.init();

    const totalWrites = 10_000;
    const heapBefore = process.memoryUsage().heapUsed;
    const t0 = performance.now();

    for (let i = 0; i < totalWrites; i += 1) {
      logger.info(
        "stress",
        `Burst log #${i} payload sk-stress-1234567890 token=stress-secret-xyz ok`,
        {
          source: `worker-${i % 8}`,
          meta: { seq: i, secret: "stress-secret-xyz" },
        }
      );
    }

    const elapsedMs = Math.max(0.01, performance.now() - t0);
    const heapAfter = process.memoryUsage().heapUsed;
    const heapDeltaMb = Number(((heapAfter - heapBefore) / (1024 * 1024)).toFixed(2));
    const throughput = Math.round((totalWrites / elapsedMs) * 1000);

    const snap = logger.query({ limit: 2000 });
    expect(snap.entries).toHaveLength(2000);
    expect(snap.stats.total).toBe(2000);
    expect(snap.nextId).toBe(totalWrites + 1);

    const logsDir = path.join(dir, "logs");
    const files = fs.readdirSync(logsDir).filter((f) => f.startsWith("orbit.log"));
    expect(files.length).toBeLessThanOrEqual(4);
    expect(fs.existsSync(path.join(logsDir, "orbit.log.1.jsonl"))).toBe(true);
    expect(fs.existsSync(path.join(logsDir, "orbit.log.4.jsonl"))).toBe(false);

    const activeDisk = fs.readFileSync(logger.filePath, "utf8");
    expect(activeDisk).not.toContain("sk-stress-1234567890");
    expect(activeDisk).not.toContain("stress-secret-xyz");

    console.info(
      `[STRESS][1_LOG_BURST] entries=${totalWrites} durationMs=${elapsedMs.toFixed(1)} throughput=${throughput}/s rotatedFiles=${files.length} heapDeltaMB=${heapDeltaMb}`
    );
    logger.close();
  }, 30_000);

  it("Scenario 2: concurrent WebSocket /ws/logs fan-out (20 clients x 300 entries = 6,000 frames)", async () => {
    const journalDir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-stress-ws-"));
    tempDirs.push(journalDir);

    const instance = await bootServer({
      config: {
        server: { host: "127.0.0.1", port: 0, token: "stress-ws-tok" },
        harnesses: {},
        seats: [],
        dispatcher: { globalConcurrency: 4, maxQueuePerSeat: 8 },
      },
      journalDir,
      logger: false,
      diagnostics: false,
    });

    const baseUrl = await instance.server.listen({ host: "127.0.0.1", port: 0 });
    const wsUrl = baseUrl.replace(/^http/, "ws") + "/ws/logs?t=stress-ws-tok";
    const clientCount = 20;
    const messageCount = 300;
    const sockets: WebSocket[] = [];
    const clientReceivedIds: number[][] = Array.from({ length: clientCount }, () => []);

    try {
      await Promise.all(
        Array.from({ length: clientCount }, (_, idx) => {
          return new Promise<void>((resolve, reject) => {
            const ws = new WebSocket(wsUrl);
            sockets.push(ws);
            const timer = setTimeout(() => reject(new Error(`WS ${idx} snapshot timeout`)), 5000);
            ws.on("message", (buf) => {
              const msg = JSON.parse(buf.toString("utf8"));
              if (msg.type === "snapshot") {
                clearTimeout(timer);
                resolve();
              } else if (msg.type === "entry" && msg.entry?.category === "ws-stress") {
                clientReceivedIds[idx]!.push(msg.entry.id);
              }
            });
            ws.on("error", (err) => {
              clearTimeout(timer);
              reject(err);
            });
          });
        })
      );

      const t0 = performance.now();
      for (let i = 0; i < messageCount; i += 1) {
        instance.orbitLogger.info("ws-stress", `fanout payload #${i}`, { source: "bench" });
      }

      await new Promise<void>((resolve, reject) => {
        const deadline = setTimeout(
          () => reject(new Error("Timed out waiting for 20 WS fan-out delivery")),
          10_000
        );
        const timer = setInterval(() => {
          if (clientReceivedIds.every((arr) => arr.length >= messageCount)) {
            clearInterval(timer);
            clearTimeout(deadline);
            resolve();
          }
        }, 15);
      });

      const elapsedMs = Math.max(0.01, performance.now() - t0);
      const totalFrames = clientCount * messageCount;
      const frameThroughput = Math.round((totalFrames / elapsedMs) * 1000);

      for (const ids of clientReceivedIds) {
        expect(ids).toHaveLength(messageCount);
        for (let j = 1; j < ids.length; j += 1) {
          expect(ids[j]!).toBeGreaterThan(ids[j - 1]!);
        }
      }

      console.info(
        `[STRESS][2_WS_FANOUT] clients=${clientCount} entries=${messageCount} totalFrames=${totalFrames} durationMs=${elapsedMs.toFixed(1)} framesPerSec=${frameThroughput}`
      );
    } finally {
      for (const ws of sockets) {
        try {
          ws.close();
        } catch {}
      }
      await instance.shutdown();
    }
  }, 30_000);

  it("Scenario 3: concurrent HTTP API load (200 requests, concurrency=25, P50/P95/P99 latency)", async () => {
    const journalDir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-stress-http-"));
    tempDirs.push(journalDir);

    const instance = await bootServer({
      config: {
        server: { host: "127.0.0.1", port: 0, token: "stress-http-tok" },
        harnesses: {},
        seats: [],
        dispatcher: { globalConcurrency: 4, maxQueuePerSeat: 8 },
      },
      journalDir,
      logger: false,
      diagnostics: false,
    });

    const baseUrl = await instance.server.listen({ host: "127.0.0.1", port: 0 });
    const headers = {
      Authorization: "Bearer stress-http-tok",
      "Content-Type": "application/json",
    };

    const waves = 8;
    const concurrency = 25;
    const totalRequests = waves * concurrency;
    const latencies: number[] = [];
    let failures = 0;

    try {
      const tStart = performance.now();

      for (let w = 0; w < waves; w += 1) {
        await Promise.all(
          Array.from({ length: concurrency }, async (_, c) => {
            const idx = w * concurrency + c;
            const kind = idx % 4;
            const reqStart = performance.now();
            let res: Response;
            if (kind === 0) {
              res = await fetch(`${baseUrl}/api/logs?limit=50`, { headers });
            } else if (kind === 1) {
              res = await fetch(`${baseUrl}/api/logs/client`, {
                method: "POST",
                headers,
                body: JSON.stringify({
                  level: "info",
                  category: "client",
                  source: "stress-http",
                  message: `HTTP stress entry ${idx}`,
                }),
              });
            } else if (kind === 2) {
              res = await fetch(`${baseUrl}/api/config/harnesses`, { headers });
            } else {
              res = await fetch(`${baseUrl}/api/workspace/pty/sessions`, { headers });
            }
            latencies.push(performance.now() - reqStart);
            if (!res.ok) failures += 1;
            await res.arrayBuffer();
          })
        );
      }

      const elapsedMs = Math.max(0.01, performance.now() - tStart);
      latencies.sort((a, b) => a - b);
      const qps = Math.round((totalRequests / elapsedMs) * 1000);
      const p50 = percentile(latencies, 50).toFixed(2);
      const p95 = percentile(latencies, 95).toFixed(2);
      const p99 = percentile(latencies, 99).toFixed(2);

      expect(failures).toBe(0);
      expect(latencies).toHaveLength(totalRequests);

      console.info(
        `[STRESS][3_HTTP_LOAD] requests=${totalRequests} concurrency=${concurrency} failures=${failures} durationMs=${elapsedMs.toFixed(1)} qps=${qps} p50Ms=${p50} p95Ms=${p95} p99Ms=${p99}`
      );
    } finally {
      await instance.shutdown();
    }
  }, 30_000);

  it("Scenario 4: multi-agent concurrent Dispatcher + EventBus storm (4 seats x 10 tasks = 40 tasks)", async () => {
    const journalDir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-stress-disp-"));
    tempDirs.push(journalDir);

    let activeCount = 0;
    let maxConcurrentObserved = 0;
    const fakeAdapter = new FakeAdapter("codex", {
      delayMs: 2,
      onExecute: async (task, emit) => {
        activeCount += 1;
        if (activeCount > maxConcurrentObserved) {
          maxConcurrentObserved = activeCount;
        }
        emit({
          type: "tool.call",
          runId: "",
          name: "stress.compute",
          input: { taskId: task.taskId },
        } as any);
        emit({ type: "text.delta", runId: "", text: "part1 " } as any);
        emit({ type: "text.delta", runId: "", text: "part2" } as any);
        await new Promise((r) => setTimeout(r, 8));
        activeCount -= 1;
      },
    });

    const seatIds = [
      "agent://codex/stress-1",
      "agent://codex/stress-2",
      "agent://codex/stress-3",
      "agent://codex/stress-4",
    ];

    const instance = await bootServer({
      config: {
        server: { host: "127.0.0.1", port: 0, token: "stress-disp-tok" },
        harnesses: {},
        seats: seatIds.map((seatId) => ({
          seatId,
          harness: "codex" as const,
          cwd: process.cwd(),
          role: "worker" as const,
        })),
        dispatcher: { globalConcurrency: 4, maxQueuePerSeat: 20 },
      },
      adaptersOverride: new Map([["codex", fakeAdapter]]),
      journalDir,
      logger: false,
      diagnostics: false,
    });

    try {
      const t0 = performance.now();
      const tasksPerSeat = 10;
      const submittedTaskIds: string[] = [];

      for (let round = 0; round < tasksPerSeat; round += 1) {
        for (let s = 0; s < seatIds.length; s += 1) {
          const seatId = seatIds[s]!;
          const envelope = TaskEnvelopeSchema.parse({
            taskId: `tsk_stress_${round}_${s}`,
            from: "agent://codex/lead",
            to: seatId,
            intent: "delegate",
            goal: `Stress task round ${round} seat ${s}`,
            context: {},
            constraints: { deadlineMs: 30_000, maxHops: 2 },
            createdAt: new Date().toISOString(),
          });
          const record: TaskRecord = {
            envelope,
            parentTaskId: null,
            state: "queued",
            createdAt: envelope.createdAt,
          };
          instance.router.registerTaskRecord(record);
          await instance.dispatcher.submit(record);
          submittedTaskIds.push(envelope.taskId);
        }
      }

      const results = await Promise.all(
        submittedTaskIds.map((id) => instance.dispatcher.awaitResult(id, 20_000))
      );
      const elapsedMs = Math.max(0.01, performance.now() - t0);

      expect(results).toHaveLength(40);
      expect(results.every((r) => r.status === "ok")).toBe(true);
      expect(maxConcurrentObserved).toBeLessThanOrEqual(4);
      expect(maxConcurrentObserved).toBeGreaterThanOrEqual(2);

      const agentLogs = instance.orbitLogger.query({ category: "agent", limit: 2000 }).entries;
      const startedCount = agentLogs.filter((e) => e.message.startsWith("Run started")).length;
      const finishedCount = agentLogs.filter((e) => e.message.startsWith("Run finished")).length;
      expect(startedCount).toBe(40);
      expect(finishedCount).toBe(40);

      console.info(
        `[STRESS][4_DISPATCHER] totalTasks=${results.length} globalConcurrency=4 maxObserved=${maxConcurrentObserved} durationMs=${elapsedMs.toFixed(1)} startedLogs=${startedCount} finishedLogs=${finishedCount}`
      );
    } finally {
      await instance.shutdown();
    }
  }, 30_000);

  it("Scenario 5: PTY concurrent session cap (12), overflow rejection & auto-pruning recovery", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-stress-pty-"));
    tempDirs.push(dir);
    const orbitLogger = new OrbitLogger({ dir, minLevel: "debug" });
    orbitLogger.init();

    const ptyManager = new PtySessionManager(orbitLogger);

    try {
      const t0 = performance.now();
      const createdIds: string[] = [];
      for (let i = 0; i < 12; i += 1) {
        const meta = ptyManager.createSession({
          cwd: dir,
          command: process.execPath,
          args: ["-e", "setTimeout(() => { console.log('PTY_DONE'); process.exit(0); }, 250);"],
          title: `stress-pty-${i}`,
        });
        createdIds.push(meta.id);
      }

      expect(ptyManager.listSessions()).toHaveLength(12);
      expect(() =>
        ptyManager.createSession({
          cwd: dir,
          command: process.execPath,
          args: ["-e", "process.exit(0)"],
        })
      ).toThrow(/Maximum concurrent PTY sessions \(12\)/);

      // Wait until all 12 exit cleanly
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Timed out waiting for PTY exits")), 6000);
        const poll = setInterval(() => {
          const allDead = ptyManager.listSessions().every((s) => !s.alive);
          if (allDead) {
            clearInterval(poll);
            clearTimeout(timer);
            resolve();
          }
        }, 30);
      });

      // Next session automatically prunes exited entries and succeeds
      const recovered = ptyManager.createSession({
        cwd: dir,
        command: process.execPath,
        args: ["-e", "process.exit(0)"],
        title: "pty-recovered",
      });
      const elapsedMs = Math.max(0.01, performance.now() - t0);
      expect(recovered.title).toBe("pty-recovered");
      expect(ptyManager.listSessions().length).toBeLessThanOrEqual(12);

      console.info(
        `[STRESS][5_PTY_CAPACITY] concurrentCap=12 overflowRejected=true prunedAndRecovered=true durationMs=${elapsedMs.toFixed(1)}`
      );
    } finally {
      ptyManager.disposeAll();
      orbitLogger.close();
    }
  }, 30_000);
});
