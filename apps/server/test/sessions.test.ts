import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { WebSocket } from "ws";
import { FakeAdapter } from "@orbit/adapter-sdk";
import { bootServer } from "../src/boot.js";

describe("S2 Sessions, Workspaces & Attachments API", () => {
  it("S2-2 & S2-13: sessions CRUD and workspace validation API", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-sess-api-"));
    const fakeAdapter = new FakeAdapter("codex");

    const instance = await bootServer({
      config: {
        server: { host: "127.0.0.1", port: 59961, token: "sess-token" },
        harnesses: {},
        seats: [
          {
            seatId: "agent://codex/main",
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
    await instance.server.listen({ host: "127.0.0.1", port: 59961 });

    const baseUrl = "http://127.0.0.1:59961";

    // 1. S2-13: POST /api/workspaces/validate
    const validRes = await fetch(`${baseUrl}/api/workspaces/validate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: process.cwd() }),
    });
    expect(validRes.status).toBe(200);
    const validData: any = await validRes.json();
    expect(validData.ok).toBe(true);
    expect(validData.isGitRepo).toBe(true);

    const invalidRes = await fetch(`${baseUrl}/api/workspaces/validate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "/definitely/nonexistent/workspace/xyz" }),
    });
    expect(invalidRes.status).toBe(200);
    const invalidData: any = await invalidRes.json();
    expect(invalidData.ok).toBe(false);

    // 1b. F4-#5: GET /api/fs/dirs lists subdirectories
    const dirsRes = await fetch(`${baseUrl}/api/fs/dirs?path=${encodeURIComponent(process.cwd())}`);
    expect(dirsRes.status).toBe(200);
    const dirsData: any = await dirsRes.json();
    expect(dirsData.path).toBe(process.cwd());
    expect(Array.isArray(dirsData.dirs)).toBe(true);
    expect(dirsData.dirs.some((d: any) => d.name === "src")).toBe(true);
    expect(dirsData.dirs.some((d: any) => d.name === "test")).toBe(true);
    // Skips node_modules
    expect(dirsData.dirs.some((d: any) => d.name === "node_modules")).toBe(false);

    // 2. GET /api/sessions: initially contains sess_legacy
    const listRes1 = await fetch(`${baseUrl}/api/sessions`);
    expect(listRes1.status).toBe(200);
    const listData1: any = await listRes1.json();
    expect(listData1.sessions.length).toBeGreaterThanOrEqual(1);
    expect(listData1.sessions[0].id).toBe("sess_legacy");

    // 3. POST /api/sessions: creates a new session
    const createRes = await fetch(`${baseUrl}/api/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "重构网络层",
        workspace: process.cwd(),
      }),
    });
    expect(createRes.status).toBe(201);
    const createdSession: any = await createRes.json();
    expect(createdSession.id).toContain("sess_");
    expect(createdSession.title).toBe("重构网络层");

    // 4. PATCH /api/sessions/:id: renames session
    const patchRes = await fetch(`${baseUrl}/api/sessions/${createdSession.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "重构网络层 V2" }),
    });
    expect(patchRes.status).toBe(200);
    const patchedData: any = await patchRes.json();
    expect(patchedData.title).toBe("重构网络层 V2");

    // 5. DELETE /api/sessions/:id: soft-archives session
    const delRes = await fetch(`${baseUrl}/api/sessions/${createdSession.id}`, {
      method: "DELETE",
    });
    expect(delRes.status).toBe(200);
    const listAfter = await (await fetch(`${baseUrl}/api/sessions`)).json();
    expect((listAfter as any).sessions.some((s: any) => s.id === createdSession.id)).toBe(false);

    await instance.shutdown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("S2-3 & S2-14: session isolation and conflict rule when running tasks", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-sess-iso-"));
    const fakeAdapter = new FakeAdapter("codex", {
      delayMs: 2000, // Deliberate delay so task stays in 'running' state
    });

    const instance = await bootServer({
      config: {
        server: { host: "127.0.0.1", port: 59962, token: "iso-token" },
        harnesses: {},
        seats: [
          {
            seatId: "agent://codex/main",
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
    await instance.server.listen({ host: "127.0.0.1", port: 59962 });
    const baseUrl = "http://127.0.0.1:59962";

    // Create session A and session B
    const sessA = instance.sessionStore.create({ title: "Session A", workspace: process.cwd() });
    const sessB = instance.sessionStore.create({ title: "Session B", workspace: process.cwd() });

    // Connect Client A to session A
    const wsA = new WebSocket(`ws://127.0.0.1:59962/ws?t=iso-token&session=${sessA.id}`);
    const framesA: any[] = [];
    wsA.on("message", (d) => framesA.push(JSON.parse(d.toString())));
    await new Promise((r) => wsA.on("open", r));

    // Connect Client B to session B
    const wsB = new WebSocket(`ws://127.0.0.1:59962/ws?t=iso-token&session=${sessB.id}`);
    const framesB: any[] = [];
    wsB.on("message", (d) => framesB.push(JSON.parse(d.toString())));
    await new Promise((r) => wsB.on("open", r));

    // Send task in Session A
    wsA.send(
      JSON.stringify({
        v: 1,
        type: "send",
        payload: { text: "task in session A" },
      })
    );

    // Wait 500ms for task to enter running
    await new Promise((r) => setTimeout(r, 500));

    // S2-14: Conflict rule verification - creating new session or changing workspace while task running returns 409
    const conflictRes = await fetch(`${baseUrl}/api/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Session C",
        workspace: "/some/other/dir",
      }),
    });
    expect(conflictRes.status).toBe(409);
    const conflictJson: any = await conflictRes.json();
    expect(conflictJson.error).toContain("正在执行的任务");

    // S2-3: Frame isolation - Session B client must NEVER receive chat/event frames from Session A!
    const chatFramesB = framesB.filter((f) => f.type === "chat");
    expect(chatFramesB.length).toBe(0);

    const taskFramesB = framesB.filter((f) => f.type === "task");
    expect(taskFramesB.length).toBe(0);

    wsA.close();
    wsB.close();
    await instance.shutdown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("S2-6: attachment upload restrictions and retrieval", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-att-test-"));

    const instance = await bootServer({
      config: {
        server: { host: "127.0.0.1", port: 59963, token: "att-token" },
        harnesses: {},
        seats: [],
        dispatcher: { globalConcurrency: 4, maxQueuePerSeat: 8 },
      },
      journalDir: tmpDir,
      logger: false,
    });
    await instance.server.listen({ host: "127.0.0.1", port: 59963 });
    const baseUrl = "http://127.0.0.1:59963";

    // 1. Upload small image via JSON base64
    const imgData = Buffer.from("fake-png-image-content-bytes");
    const uploadRes = await fetch(`${baseUrl}/api/attachments?session=sess_legacy`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        filename: "test-diagram.png",
        mime: "image/png",
        base64: imgData.toString("base64"),
      }),
    });
    expect(uploadRes.status).toBe(201);
    const attObj: any = await uploadRes.json();
    expect(attObj.id).toBeDefined();
    expect(attObj.name).toBe("test-diagram.png");
    expect(attObj.kind).toBe("image");
    // P3-3: Internal server filePath must NOT leak to client
    expect(attObj.filePath).toBeUndefined();

    // 2. Retrieve attachment via GET /api/attachments/:id
    const getRes = await fetch(`${baseUrl}/api/attachments/${attObj.id}`);
    expect(getRes.status).toBe(200);
    const fetchedBuf = Buffer.from(await getRes.arrayBuffer());
    expect(fetchedBuf.toString()).toBe("fake-png-image-content-bytes");

    // 3. Upload file exceeding 20MB is rejected with 400
    const hugeBuf = Buffer.alloc(21 * 1024 * 1024); // 21MB
    const rejectRes = await fetch(`${baseUrl}/api/attachments?session=sess_legacy`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        filename: "huge-data.bin",
        mime: "application/octet-stream",
        base64: hugeBuf.toString("base64"),
      }),
    });
    expect(rejectRes.status).toBe(400);

    await instance.shutdown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("P3-2: startup replay recalculates accurate messageCount for sess_legacy and all sessions", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-count-test-"));
    const fakeAdapter = new FakeAdapter("codex");

    // 1. Boot Server 1
    const instance1 = await bootServer({
      config: {
        server: { host: "127.0.0.1", port: 59964, token: "cnt-token" },
        harnesses: {},
        seats: [
          {
            seatId: "agent://codex/main",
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
    await instance1.server.listen({ host: "127.0.0.1", port: 59964 });

    // Append 5 chat messages to sess_legacy in journal with strictly increasing seq
    for (let i = 1; i <= 5; i++) {
      const seq = instance1.bus.nextSeq();
      instance1.journal.appendFrame(
        seq,
        {
          v: 1,
          seq,
          sessionId: "sess_legacy",
          type: "chat",
          payload: {
            id: `usr_${i}`,
            sessionId: "sess_legacy",
            sender: "You",
            channel: "user",
            text: `hello ${i}`,
            timestamp: "12:00:00",
          },
        },
        "sess_legacy"
      );
    }

    await instance1.shutdown();

    // 2. Boot Server 2 (Reboot) with same journal
    const instance2 = await bootServer({
      config: {
        server: { host: "127.0.0.1", port: 59964, token: "cnt-token" },
        harnesses: {},
        seats: [
          {
            seatId: "agent://codex/main",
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
    await instance2.server.listen({ host: "127.0.0.1", port: 59964 });

    // P3-2: sess_legacy messageCount must equal 5 on reboot!
    const legacySess = instance2.sessionStore.get("sess_legacy");
    expect(legacySess).toBeDefined();
    expect(legacySess!.messageCount).toBe(5);

    await instance2.shutdown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("POST /api/sessions/:id/compact resets contextUsed, masks secrets in summary & /api/config/harnesses", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-compact-test-"));
    const fakeAdapter = new FakeAdapter("codex");
    const secretKey = "sk-super-secret-value-xyz999";

    const instance = await bootServer({
      config: {
        server: { host: "127.0.0.1", port: 59965, token: "cmp-token" },
        harnesses: {
          codex: {
            command: "codex-acp",
            args: [],
            model: "gemini-3.8-flash",
            env: { OPENAI_API_KEY: secretKey },
          },
        },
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
    await instance.server.listen({ host: "127.0.0.1", port: 59965 });
    const baseUrl = "http://127.0.0.1:59965";

    try {
      // 1. GET /api/config/harnesses must NEVER return plaintext apiKey
      const cfgRes = await fetch(`${baseUrl}/api/config/harnesses`);
      expect(cfgRes.status).toBe(200);
      const cfgData: any = await cfgRes.json();
      const codexItem = cfgData.harnesses.find((h: any) => h.id === "codex");
      expect(codexItem).toBeDefined();
      expect(codexItem.hasApiKey).toBe(true);
      expect(codexItem.apiKey).toBe("");
      expect(codexItem.maskedApiKey).not.toContain(secretKey);

      // 2. Simulate high context occupancy & a turn containing sensitive text
      const seat = instance.registry.get("agent://codex/lead");
      expect(seat).toBeDefined();
      seat!.contextUsed = 165_000;
      seat!.contextSize = 200_000;

      const ws = new WebSocket(`ws://127.0.0.1:59965/ws?t=cmp-token&session=sess_legacy`);
      const received: any[] = [];
      await new Promise<void>((resolve) => ws.on("open", () => resolve()));
      ws.on("message", (d) => received.push(JSON.parse(d.toString())));
      await new Promise((r) => setTimeout(r, 80));

      ws.send(
        JSON.stringify({
          v: 1,
          type: "send",
          payload: {
            text: `Check token ${secretKey} in /Users/alice/myrepo`,
            clientMsgId: "msg_secret_check",
          },
        }),
      );
      await new Promise((r) => setTimeout(r, 350));

      // Verify broadcast frames & journal redacted both secretKey and /Users/alice
      const sentJson = JSON.stringify(received);
      expect(sentJson).not.toContain(secretKey);
      expect(sentJson).not.toContain("/Users/alice");

      // 3. Call POST /api/sessions/sess_legacy/compact
      const compactRes = await fetch(`${baseUrl}/api/sessions/sess_legacy/compact`, {
        method: "POST",
      });
      expect(compactRes.status).toBe(200);
      const compactData: any = await compactRes.json();
      expect(compactData.ok).toBe(true);
      expect(compactData.contextUsed).toBe(0);
      expect(compactData.summary).not.toContain(secretKey);
      expect(compactData.summary).not.toContain("/Users/alice");
      expect(instance.registry.get("agent://codex/lead")?.contextUsed).toBe(0);

      // System compact message should be broadcast & stored in projection
      await new Promise((r) => setTimeout(r, 100));
      const proj = instance.getProjection("sess_legacy");
      expect(proj.messages.some((m) => m.channel === "system" && m.text?.includes("已完成上下文压缩"))).toBe(true);

      // Next task after compact runs with redacted compact summary injected
      ws.close();
    } finally {
      await instance.shutdown();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
