import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { bootServer } from "../src/boot.js";
import { OrbitLogger } from "../src/logger.js";

describe("OrbitLogger & Structured Logging API", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const d of tempDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it("filters by level, redacts secrets, persists 0600 JSONL, and hydrates across restarts", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-log-unit-"));
    tempDirs.push(dir);

    const logger = new OrbitLogger({
      dir,
      minLevel: "info",
      getSecrets: () => ["super-secret-token-999"],
    });
    logger.init();

    // Below minLevel -> ignored
    expect(logger.debug("http", "debug skipped")).toBeNull();

    const infoEntry = logger.info("server", "Started with sk-ant-1234567890abcdef and Bearer tok_abc", {
      source: "boot",
      meta: { token: "super-secret-token-999", ok: true },
    });
    expect(infoEntry).not.toBeNull();
    expect(infoEntry!.message).not.toContain("sk-ant-1234567890abcdef");
    expect(infoEntry!.message).not.toContain("tok_abc");
    expect(JSON.stringify(infoEntry!.meta)).not.toContain("super-secret-token-999");

    logger.warn("harness", "Missing binary gemini");
    logger.error("agent", "Task execution crashed", { source: "run_1" });

    logger.setMinLevel("debug");
    logger.debug("pty", "PTY resized to 100x30");

    const stats = logger.getStats();
    expect(stats).toEqual({ debug: 1, info: 1, warn: 1, error: 1, total: 4 });

    // File permissions & content check
    expect(fs.existsSync(logger.filePath)).toBe(true);
    const mode = fs.statSync(logger.filePath).mode & 0o777;
    expect(mode).toBe(0o600);
    const rawDisk = fs.readFileSync(logger.filePath, "utf8");
    expect(rawDisk).not.toContain("sk-ant-1234567890abcdef");
    expect(rawDisk).not.toContain("super-secret-token-999");

    // Query filters
    expect(logger.query({ level: "error" }).entries).toHaveLength(1);
    expect(logger.query({ minLevel: "warn" }).entries).toHaveLength(2);
    expect(logger.query({ category: "pty" }).entries).toHaveLength(1);
    expect(logger.query({ search: "GEMINI" }).entries).toHaveLength(1);
    expect(logger.query({ sinceId: 2 }).entries).toHaveLength(2);

    // Exports
    expect(logger.exportText({ level: "error" })).toContain("[ERROR] [agent] (run_1) Task execution crashed");
    expect(JSON.parse(logger.exportJsonl({ level: "warn" }).trim()).category).toBe("harness");

    logger.close();

    // Re-hydrate in a fresh OrbitLogger instance
    const hydrated = new OrbitLogger({ dir, minLevel: "debug" });
    hydrated.init();
    const res = hydrated.query();
    expect(res.total).toBe(4);
    expect(res.nextId).toBe(5);
    const nextEntry = hydrated.info("system", "After restart");
    expect(nextEntry!.id).toBe(5);
    hydrated.close();
  });

  it("rotates active log files when maxFileBytes is exceeded and bounds rotated count", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-log-rot-"));
    tempDirs.push(dir);

    const logger = new OrbitLogger({
      dir,
      maxFileBytes: 300,
      maxRotatedFiles: 2,
      minLevel: "info",
    });
    logger.init();

    for (let i = 0; i < 20; i += 1) {
      logger.info("rot", `Rotation test log payload line #${i} padding-xxxxxxxxxxxx`);
    }

    const base = path.join(dir, "logs", "orbit.log.jsonl");
    const rot1 = path.join(dir, "logs", "orbit.log.1.jsonl");
    const rot2 = path.join(dir, "logs", "orbit.log.2.jsonl");
    const rot3 = path.join(dir, "logs", "orbit.log.3.jsonl");

    expect(fs.existsSync(base)).toBe(true);
    expect(fs.existsSync(rot1)).toBe(true);
    expect(fs.existsSync(rot2)).toBe(true);
    expect(fs.existsSync(rot3)).toBe(false);

    logger.clear();
    const clearedSnap = logger.query();
    expect(clearedSnap.entries).toHaveLength(1);
    expect(clearedSnap.entries[0]!.message).toContain("cleared");
    logger.close();
  });

  it("exposes /api/logs*, streams live entries over /ws/logs, and records EventBus + HTTP activity", async () => {
    const journalDir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-log-srv-"));
    tempDirs.push(journalDir);

    const instance = await bootServer({
      config: {
        server: { host: "127.0.0.1", port: 0, token: "log-srv-secret-tok" },
        harnesses: {},
        seats: [],
        dispatcher: { globalConcurrency: 2, maxQueuePerSeat: 4 },
      },
      journalDir,
      logger: false,
      diagnostics: false,
    });

    const baseUrl = await instance.server.listen({ host: "127.0.0.1", port: 0 });
    const wsUrl = baseUrl.replace(/^http/, "ws") + "/ws/logs?t=log-srv-secret-tok";
    const headers = {
      Authorization: "Bearer log-srv-secret-tok",
      "Content-Type": "application/json",
    };

    try {
      // 1. Unauthorized requests must be rejected
      const unauthRes = await fetch(`${baseUrl}/api/logs`);
      expect(unauthRes.status).toBe(401);

      // 2. Query startup logs
      const logsRes = await fetch(`${baseUrl}/api/logs`, { headers });
      expect(logsRes.status).toBe(200);
      const logsBody: any = await logsRes.json();
      expect(Array.isArray(logsBody.entries)).toBe(true);
      expect(logsBody.entries.some((e: any) => e.category === "server")).toBe(true);

      // 3. Runtime level validation & PATCH
      const badLvlRes = await fetch(`${baseUrl}/api/logs/level`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ level: "verbose" }),
      });
      expect(badLvlRes.status).toBe(400);

      const okLvlRes = await fetch(`${baseUrl}/api/logs/level`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ level: "debug" }),
      });
      expect(okLvlRes.status).toBe(200);
      expect((await okLvlRes.json() as any).minLevel).toBe("debug");

      // 4. WebSocket /ws/logs receives snapshot + real-time client/EventBus/clear frames
      const ws = new WebSocket(wsUrl);
      const seenMessages: any[] = [];

      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Timed out waiting for /ws/logs snapshot")), 4000);
        ws.on("message", (buf) => {
          const msg = JSON.parse(buf.toString("utf8"));
          seenMessages.push(msg);
          if (msg.type === "snapshot") {
            clearTimeout(timer);
            resolve();
          }
        });
        ws.on("error", (err) => {
          clearTimeout(timer);
          reject(err);
        });
      });

      // Trigger client log ingestion + EventBus warning event
      const postClientRes = await fetch(`${baseUrl}/api/logs/client`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          level: "warn",
          category: "client",
          source: "ui-test",
          message: "UI captured failure with sk-live-secret-1234567890",
        }),
      });
      expect(postClientRes.status).toBe(201);

      instance.bus.emit({
        type: "adapter.warn",
        code: "smoke.warn",
        message: "Adapter test warning from bus",
      });

      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Timed out waiting for live log stream")), 4000);
        const check = setInterval(() => {
          const entryTexts = seenMessages
            .filter((m) => m.type === "entry")
            .map((m) => m.entry.message);
          if (
            entryTexts.some((t) => t.includes("UI captured failure")) &&
            entryTexts.some((t) => t.includes("Adapter test warning from bus"))
          ) {
            clearInterval(check);
            clearTimeout(timer);
            resolve();
          }
        }, 25);
      });

      const uiEntry = seenMessages
        .filter((m) => m.type === "entry")
        .map((m) => m.entry)
        .find((e) => e.message.includes("UI captured failure"));
      expect(uiEntry.message).not.toContain("sk-live-secret-1234567890");
      expect(uiEntry.message).toContain("[REDACTED]");

      // 5. Export endpoints
      const exportTextRes = await fetch(`${baseUrl}/api/logs/export?format=text&category=client`, { headers });
      expect(exportTextRes.status).toBe(200);
      expect(exportTextRes.headers.get("content-disposition")).toContain("orbit-logs.log");
      expect(await exportTextRes.text()).toContain("UI captured failure");

      const exportJsonlRes = await fetch(`${baseUrl}/api/logs/export?format=jsonl`, { headers });
      expect(exportJsonlRes.status).toBe(200);
      expect(exportJsonlRes.headers.get("content-disposition")).toContain("orbit-logs.jsonl");

      // 6. Clear logs broadcasts cleared frame over WS
      const clearRes = await fetch(`${baseUrl}/api/logs/clear`, {
        method: "POST",
        headers: { Authorization: "Bearer log-srv-secret-tok" },
      });
      expect(clearRes.status).toBe(200);

      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Timed out waiting for cleared WS frame")), 3000);
        const check = setInterval(() => {
          if (seenMessages.some((m) => m.type === "cleared")) {
            clearInterval(check);
            clearTimeout(timer);
            resolve();
          }
        }, 25);
      });

      ws.close();
    } finally {
      await instance.shutdown();
    }
  });
});
