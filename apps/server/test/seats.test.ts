import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it, expect } from "vitest";
import WebSocket from "ws";
import { FakeAdapter } from "@orbit/adapter-sdk";
import { TaskEnvelopeSchema } from "@orbit/protocol";
import type { TaskRecord } from "@orbit/orchestrator";
import { bootServer } from "../src/boot.js";
import { KNOWN_HARNESSES } from "../src/version.js";
import { toSeatView } from "../src/views.js";

describe("Seat and Role Management API (P1-1)", () => {
  it("supports dynamic POST /api/seats, PATCH /api/seats/:id, POST /api/leader, DELETE /api/seats/:id", async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "orbit-seats-api-"));
    const tmpConfigPath = path.join(tmpDir, "orbit.config.json");
    const prevOpenAiKey = process.env.OPENAI_API_KEY;
    const prevCodexModel = process.env.OPENAI_MODEL;

    const fakeCodex = new FakeAdapter("codex");
    const fakeDsh = new FakeAdapter("dsh");

    const instance = await bootServer({
      config: {
        server: { host: "127.0.0.1", port: 59970, token: "test-token" },
        harnesses: {},
        seats: [
          {
            seatId: "agent://codex/initial-lead",
            harness: "codex",
            cwd: process.cwd(),
            role: "lead",
          },
        ],
        dispatcher: { globalConcurrency: 4, maxQueuePerSeat: 8 },
      },
      configPath: tmpConfigPath,
      adaptersOverride: new Map([
        ["codex", fakeCodex],
        ["dsh", fakeDsh],
      ]),
      logger: false,
    });

    try {
      await instance.server.listen({ host: "127.0.0.1", port: 59970 });

    const baseUrl = "http://127.0.0.1:59970";
    const authHeaders = {
      "Content-Type": "application/json",
      Authorization: "Bearer test-token",
    };

    // 1. F3-6: GET /api/bootstrap without Origin header returns 403 Forbidden
    const unauthBoot = await fetch(`${baseUrl}/api/bootstrap`);
    expect(unauthBoot.status).toBe(403);

    // With same-origin Origin header, returns 200 with harnesses and initial seats
    const bootRes = await fetch(`${baseUrl}/api/bootstrap`, {
      headers: { Origin: baseUrl },
    });
    expect(bootRes.status).toBe(200);
    const bootData: any = await bootRes.json();
    expect(bootData.seats.length).toBe(1);
    expect(bootData.harnesses).toContain("codex");
    expect(bootData.harnesses).toContain("dsh");

    // 2. POST /api/seats dynamically adds a new worker seat
    const addRes = await fetch(`${baseUrl}/api/seats`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        seatId: "agent://dsh/dynamic-worker",
        harness: "dsh",
        cwd: process.cwd(),
        role: "worker",
        label: "Dynamic Worker",
      }),
    });
    expect(addRes.status).toBe(201);
    const addedSeat: any = await addRes.json();
    expect(addedSeat.seatId).toBe("agent://dsh/dynamic-worker");
    expect(addedSeat.role).toBe("worker");
    expect(addedSeat.status).toBe("idle");
    expect(instance.registry.list().length).toBe(2);

    // 3. POST /api/leader promotes the new seat to lead and demotes initial lead to worker
    const leaderRes = await fetch(`${baseUrl}/api/leader`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        seatId: "agent://dsh/dynamic-worker",
      }),
    });
    expect(leaderRes.status).toBe(200);
    const leaderData: any = await leaderRes.json();
    expect(leaderData.ok).toBe(true);
    expect(leaderData.newLead).toBe("agent://dsh/dynamic-worker");
    expect(leaderData.previousLead).toBe("agent://codex/initial-lead");

    expect(instance.registry.get("agent://dsh/dynamic-worker")?.role).toBe("lead");
    expect(instance.registry.get("agent://codex/initial-lead")?.role).toBe("worker");

    // 4. PATCH /api/seats/:id changes role back
    const patchRes = await fetch(
      `${baseUrl}/api/seats/${encodeURIComponent("agent://codex/initial-lead")}`,
      {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({ role: "lead" }),
      }
    );
    expect(patchRes.status).toBe(200);
    const patchData: any = await patchRes.json();
    expect(patchData.newLead).toBe("agent://codex/initial-lead");
    expect(instance.registry.get("agent://codex/initial-lead")?.role).toBe("lead");
    expect(instance.registry.get("agent://dsh/dynamic-worker")?.role).toBe("worker");

    // 5. DELETE /api/seats/:id disposes, removes dynamic seat from registry & config, and broadcasts seat.removed
    writeFileSync(
      tmpConfigPath,
      JSON.stringify({ seats: [...instance.config.seats] }, null, 2),
      "utf8",
    );
    const ws = new WebSocket(`ws://127.0.0.1:59970/ws?t=test-token`);
    const wsFrames: any[] = [];
    ws.on("message", (d) => wsFrames.push(JSON.parse(d.toString())));
    await new Promise<void>((resolve) => ws.on("open", () => resolve()));
    await new Promise((r) => setTimeout(r, 40));

    const delRes = await fetch(
      `${baseUrl}/api/seats/${encodeURIComponent("agent://dsh/dynamic-worker")}`,
      {
        method: "DELETE",
        headers: {
          Authorization: "Bearer test-token",
        },
      }
    );
    expect(delRes.status).toBe(200);
    await new Promise((r) => setTimeout(r, 60));

    expect(instance.registry.list().length).toBe(1);
    expect(instance.registry.get("agent://dsh/dynamic-worker")).toBeUndefined();
    expect(instance.getProjection().seats["agent://dsh/dynamic-worker"]).toBeUndefined();
    expect(instance.config.seats.some((s) => s.seatId === "agent://dsh/dynamic-worker")).toBe(false);
    const persistedJson = JSON.parse(readFileSync(tmpConfigPath, "utf8"));
    expect(persistedJson.seats.some((s: any) => s.seatId === "agent://dsh/dynamic-worker")).toBe(false);
    expect(
      wsFrames.some(
        (f) => f.type === "seat.removed" && f.payload?.seatId === "agent://dsh/dynamic-worker",
      ),
    ).toBe(true);
    ws.close();

    // 6. S1-3: GET /api/harnesses returns structured views
    const hRes = await fetch(`${baseUrl}/api/harnesses`);
    expect(hRes.status).toBe(200);
    const hData: any = await hRes.json();
    expect(Array.isArray(hData.harnesses)).toBe(true);
    expect(hData.harnesses.length).toBe(KNOWN_HARNESSES.length);
    const dshView = hData.harnesses.find((h: any) => h.id === "dsh");
    expect(dshView).toBeDefined();

    // 7. S1-3: POST /api/harnesses/refresh triggers on-demand probe
    const refreshRes = await fetch(`${baseUrl}/api/harnesses/refresh`, {
      method: "POST",
      headers: {
        Authorization: "Bearer test-token",
      },
    });
    expect(refreshRes.status).toBe(200);
    const refreshData: any = await refreshRes.json();
    expect(Array.isArray(refreshData.harnesses)).toBe(true);

    // 8. GET /api/config/harnesses returns harness configuration items with install status
    const cfgRes = await fetch(`${baseUrl}/api/config/harnesses`);
    expect(cfgRes.status).toBe(200);
    const cfgData: any = await cfgRes.json();
    expect(Array.isArray(cfgData.harnesses)).toBe(true);
    const codexCfg = cfgData.harnesses.find((h: any) => h.id === "codex");
    expect(codexCfg).toBeDefined();
    expect(codexCfg.installed).toBe(true);

    // 9. POST /api/config/harnesses rejects uninstalled harness
    const rejectRes = await fetch(`${baseUrl}/api/config/harnesses`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        harness: "opencode",
        model: "gpt-4o",
      }),
    });
    expect(rejectRes.status).toBe(400);
    const rejectData: any = await rejectRes.json();
    expect(rejectData.error).toContain("未在当前设备安装");

    // 9.1 POST /api/config/harnesses updates configuration for installed harness
    const updateRes = await fetch(`${baseUrl}/api/config/harnesses`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        harness: "codex",
        model: "gemini-3.8-flash-test",
        apiKey: "sk-test-key",
      }),
    });
    expect(updateRes.status).toBe(200);
    const updateData: any = await updateRes.json();
    expect(updateData.ok).toBe(true);

    // 10. POST /api/models/test measures latency and checks endpoint
    const testModelRes = await fetch(`${baseUrl}/api/models/test`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        harness: "codex",
        model: "gemini-3.8-flash-test",
        apiKey: "sk-test-key",
        baseUrl: "http://127.0.0.1:8045",
      }),
    });
    expect(testModelRes.status).toBe(200);
    const testModelData: any = await testModelRes.json();
    expect(typeof testModelData.latencyMs).toBe("number");
    expect(typeof testModelData.ok).toBe("boolean");

    // 11. POST /api/models/list returns model list from live endpoint or fallback presets
    const listModelsRes = await fetch(`${baseUrl}/api/models/list`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        harness: "codex",
        apiKey: "sk-test-key",
        baseUrl: "http://127.0.0.1:8045",
      }),
    });
    expect(listModelsRes.status).toBe(200);
    const listModelsData: any = await listModelsRes.json();
    expect(Array.isArray(listModelsData.models)).toBe(true);
      expect(listModelsData.models.length).toBeGreaterThan(0);
    } finally {
      if (prevOpenAiKey === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = prevOpenAiKey;
      if (prevCodexModel === undefined) delete process.env.OPENAI_MODEL;
      else process.env.OPENAI_MODEL = prevCodexModel;
      await instance.shutdown();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("hot-reloads idle seats and syncs ANTHROPIC_MODEL & isolated CLAUDE_CONFIG_DIR on POST /api/config/harnesses", async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "orbit-hotreload-"));
    const claudeConfigDir = path.join(tmpDir, "claude-home");
    mkdirSync(claudeConfigDir, { recursive: true });
    writeFileSync(
      path.join(claudeConfigDir, "settings.json"),
      JSON.stringify({ model: "claude-sonnet-5-5-test" }, null, 2),
      "utf8",
    );

    const tmpConfigPath = path.join(tmpDir, "orbit.config.json");
    const testConfig = {
      server: { host: "127.0.0.1", port: 59971, token: "reload-token" },
      harnesses: {
        "claude-code": {
          command: "claude",
          args: [],
          model: "claude-sonnet-5-5-test",
          env: {
            ANTHROPIC_API_KEY: "sk-old",
            ANTHROPIC_BASE_URL: "http://127.0.0.1:8045",
            CLAUDE_CONFIG_DIR: claudeConfigDir,
          },
        },
      },
      seats: [
        {
          seatId: "agent://claude-code/lead",
          harness: "claude-code" as const,
          cwd: process.cwd(),
          role: "lead" as const,
          model: "claude-sonnet-5-5-test",
        },
      ],
      dispatcher: { globalConcurrency: 4, maxQueuePerSeat: 8 },
    };
    writeFileSync(tmpConfigPath, JSON.stringify(testConfig, null, 2), "utf8");

    const prevAnthropicModel = process.env.ANTHROPIC_MODEL;
    const prevAnthropicDefaultModel = process.env.ANTHROPIC_DEFAULT_MODEL;
    const prevAnthropicBaseUrl = process.env.ANTHROPIC_BASE_URL;
    const prevAnthropicApiKey = process.env.ANTHROPIC_API_KEY;
    const prevAnthropicAuthToken = process.env.ANTHROPIC_AUTH_TOKEN;

    const fakeClaude = new FakeAdapter("claude-code");
    const createdSpecs: Array<{ seatId: string; model?: string; env?: Record<string, string> }> = [];
    const disposedSeatIds: string[] = [];

    const origCreateSeat = fakeClaude.createSeat.bind(fakeClaude);
    fakeClaude.createSeat = async (spec) => {
      createdSpecs.push({
        seatId: spec.seatId,
        model: spec.model,
        env: spec.env ? { ...spec.env } : undefined,
      });
      return origCreateSeat(spec);
    };
    const origDispose = fakeClaude.dispose.bind(fakeClaude);
    fakeClaude.dispose = async (handle) => {
      disposedSeatIds.push(handle.spec.seatId);
      return origDispose(handle);
    };

    const instance = await bootServer({
      config: testConfig,
      configPath: tmpConfigPath,
      adaptersOverride: new Map([["claude-code", fakeClaude]]),
      logger: false,
    });

    try {
      await instance.server.listen({ host: "127.0.0.1", port: 59971 });
      const baseUrl = "http://127.0.0.1:59971";

      createdSpecs.length = 0;
      disposedSeatIds.length = 0;

      const res = await fetch(`${baseUrl}/api/config/harnesses`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer reload-token",
        },
        body: JSON.stringify({
          harness: "claude-code",
          model: "gemini-3.8-flash",
          apiKey: "sk-new-key",
          baseUrl: "http://127.0.0.1:8045",
        }),
      });
      expect(res.status).toBe(200);
      const data: any = await res.json();
      expect(data.ok).toBe(true);
      expect(data.reloadedSeats).toContain("agent://claude-code/lead");
      expect(data.busySeats).toEqual([]);

      // Idle seat was disposed and re-created with updated model & ANTHROPIC env
      expect(disposedSeatIds.length).toBeGreaterThanOrEqual(1);
      expect(disposedSeatIds.every((id) => id === "agent://claude-code/lead")).toBe(true);
      expect(createdSpecs.length).toBe(1);
      expect(createdSpecs[0]!.model).toBe("gemini-3.8-flash");
      expect(createdSpecs[0]!.env?.ANTHROPIC_MODEL).toBe("gemini-3.8-flash");
      expect(createdSpecs[0]!.env?.ANTHROPIC_DEFAULT_MODEL).toBe("gemini-3.8-flash");
      expect(instance.registry.get("agent://claude-code/lead")?.model).toBe("gemini-3.8-flash");

      // Isolated CLAUDE_CONFIG_DIR/settings.json synced automatically
      const claudeSettings = JSON.parse(
        readFileSync(path.join(claudeConfigDir, "settings.json"), "utf8"),
      );
      expect(claudeSettings.model).toBe("gemini-3.8-flash");

      // Persisted ONLY to explicit tmpConfigPath
      const savedConfig = JSON.parse(readFileSync(tmpConfigPath, "utf8"));
      expect(savedConfig.harnesses["claude-code"].model).toBe("gemini-3.8-flash");
      expect(savedConfig.seats[0].model).toBe("gemini-3.8-flash");
    } finally {
      if (prevAnthropicModel === undefined) delete process.env.ANTHROPIC_MODEL;
      else process.env.ANTHROPIC_MODEL = prevAnthropicModel;
      if (prevAnthropicDefaultModel === undefined) delete process.env.ANTHROPIC_DEFAULT_MODEL;
      else process.env.ANTHROPIC_DEFAULT_MODEL = prevAnthropicDefaultModel;
      if (prevAnthropicBaseUrl === undefined) delete process.env.ANTHROPIC_BASE_URL;
      else process.env.ANTHROPIC_BASE_URL = prevAnthropicBaseUrl;
      if (prevAnthropicApiKey === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = prevAnthropicApiKey;
      if (prevAnthropicAuthToken === undefined) delete process.env.ANTHROPIC_AUTH_TOKEN;
      else process.env.ANTHROPIC_AUTH_TOKEN = prevAnthropicAuthToken;

      await instance.shutdown();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("supports disabling/enabling seats via PATCH /api/seats/:id, blocks disabled dispatch/MCP/WS", async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "orbit-seat-disable-"));
    const tmpConfigPath = path.join(tmpDir, "orbit.config.json");

    const initialConfig = {
      server: { host: "127.0.0.1", port: 0, token: "disable-seat-token" },
      harnesses: {
        codex: { command: "codex", args: [] },
        dsh: { command: "dsh", args: [] },
      },
      seats: [
        {
          seatId: "agent://codex/lead",
          harness: "codex" as const,
          cwd: process.cwd(),
          role: "lead" as const,
        },
        {
          seatId: "agent://dsh/worker-1",
          harness: "dsh" as const,
          cwd: process.cwd(),
          role: "worker" as const,
        },
        {
          seatId: "agent://dsh/worker-2",
          harness: "dsh" as const,
          cwd: process.cwd(),
          role: "worker" as const,
          disabled: true,
        },
      ],
      dispatcher: { globalConcurrency: 4, maxQueuePerSeat: 8 },
    };
    writeFileSync(tmpConfigPath, JSON.stringify(initialConfig, null, 2), "utf8");

    const fakeCodex = new FakeAdapter("codex", { delayMs: 10, resultText: "codex ok" });
    const fakeDsh = new FakeAdapter("dsh", { delayMs: 10, resultText: "dsh ok" });

    let codexSubmitCalls = 0;
    const origCodexSubmit = fakeCodex.submit.bind(fakeCodex);
    fakeCodex.submit = async (seat, task) => {
      codexSubmitCalls++;
      return origCodexSubmit(seat, task);
    };

    let dshSubmitCalls = 0;
    const origDshSubmit = fakeDsh.submit.bind(fakeDsh);
    fakeDsh.submit = async (seat, task) => {
      dshSubmitCalls++;
      return origDshSubmit(seat, task);
    };

    const instance = await bootServer({
      config: initialConfig,
      configPath: tmpConfigPath,
      adaptersOverride: new Map([
        ["codex", fakeCodex],
        ["dsh", fakeDsh],
      ]),
      autoListen: true,
      logger: false,
    });

    try {
      const baseUrl = `http://127.0.0.1:${instance.port}`;
      const authHeaders = {
        "Content-Type": "application/json",
        Authorization: "Bearer disable-seat-token",
      };

      // Boot initializes disabled from seatCfg.disabled; enabled seats omit disabled in SeatView
      const worker2 = instance.registry.get("agent://dsh/worker-2")!;
      const worker1 = instance.registry.get("agent://dsh/worker-1")!;
      expect(worker2.disabled).toBe(true);
      expect(worker1.disabled).toBeUndefined();
      expect("disabled" in toSeatView(worker1)).toBe(false);
      expect(toSeatView(worker2).disabled).toBe(true);

      // Validation errors on PATCH /api/seats/:id
      const emptyPatch = await fetch(
        `${baseUrl}/api/seats/${encodeURIComponent("agent://dsh/worker-1")}`,
        { method: "PATCH", headers: authHeaders, body: JSON.stringify({}) }
      );
      expect(emptyPatch.status).toBe(400);

      const badDisabledPatch = await fetch(
        `${baseUrl}/api/seats/${encodeURIComponent("agent://dsh/worker-1")}`,
        { method: "PATCH", headers: authHeaders, body: JSON.stringify({ disabled: "yes" }) }
      );
      expect(badDisabledPatch.status).toBe(400);

      // 1. Disable worker-1 via PATCH /api/seats/:id
      const disableRes = await fetch(
        `${baseUrl}/api/seats/${encodeURIComponent("agent://dsh/worker-1")}`,
        {
          method: "PATCH",
          headers: authHeaders,
          body: JSON.stringify({ disabled: true }),
        }
      );
      expect(disableRes.status).toBe(200);
      const disableData: any = await disableRes.json();
      expect(disableData.ok).toBe(true);
      expect(disableData.disabled).toBe(true);
      expect(disableData.seat.disabled).toBe(true);
      expect(instance.registry.get("agent://dsh/worker-1")?.disabled).toBe(true);

      const savedAfterDisable = JSON.parse(readFileSync(tmpConfigPath, "utf8"));
      const savedWorker1 = savedAfterDisable.seats.find(
        (s: any) => s.seatId === "agent://dsh/worker-1"
      );
      expect(savedWorker1.disabled).toBe(true);

      // 2. Dispatcher refuses to execute tasks on a disabled seat
      const makeTask = (id: string, to: string): TaskRecord => {
        const envelope = TaskEnvelopeSchema.parse({
          taskId: id,
          parentTaskId: null,
          from: "agent://codex/lead",
          to,
          intent: "delegate",
          goal: `Execute ${id}`,
          createdAt: new Date().toISOString(),
        });
        return {
          envelope,
          parentTaskId: null,
          state: "queued",
          createdAt: envelope.createdAt,
        };
      };

      const blockedTask = makeTask("tsk_disabled_1", "agent://dsh/worker-1");
      await instance.dispatcher.submit(blockedTask);
      const blockedRes = await instance.dispatcher.awaitResult("tsk_disabled_1", 2000);
      expect(blockedRes.status).toBe("failed");
      expect(blockedRes.error).toContain("disabled");
      expect(dshSubmitCalls).toBe(0);

      // 3. MCP mesh.list_agents exposes disabled and mesh.delegate rejects disabled seat
      const mcpUrl = `${baseUrl}/mcp?seat=${encodeURIComponent("agent://codex/lead")}&t=disable-seat-token`;
      const initRes = await fetch(mcpUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 0,
          method: "initialize",
          params: {
            protocolVersion: "2024-11-05",
            capabilities: {},
            clientInfo: { name: "test-client", version: "1.0.0" },
          },
        }),
      });
      const mcpSessionId = initRes.headers.get("mcp-session-id") || "";
      await fetch(mcpUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          ...(mcpSessionId ? { "mcp-session-id": mcpSessionId } : {}),
        },
        body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      });

      const parseMcpBody = async (res: Response) => {
        const text = await res.text();
        const dataLine = text.split("\n").find((l) => l.startsWith("data: "));
        return dataLine ? JSON.parse(dataLine.slice(6)) : JSON.parse(text);
      };

      const listAgentsRes = await parseMcpBody(
        await fetch(mcpUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
            "mcp-session-id": mcpSessionId,
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "mesh.list_agents", arguments: {} },
          }),
        })
      );
      const listed = JSON.parse(listAgentsRes.result.content[0].text);
      expect(listed.seats.find((s: any) => s.id === "agent://dsh/worker-1")?.disabled).toBe(true);
      expect(listed.seats.find((s: any) => s.id === "agent://codex/lead")?.disabled).toBe(false);

      const delegateDisabledRes = await parseMcpBody(
        await fetch(mcpUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
            "mcp-session-id": mcpSessionId,
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 2,
            method: "tools/call",
            params: {
              name: "mesh.delegate",
              arguments: { to: "agent://dsh/worker-1", goal: "Should fail" },
            },
          }),
        })
      );
      expect(delegateDisabledRes.result.isError).toBe(true);
      expect(delegateDisabledRes.result.content[0].text).toContain("disabled");
      expect(dshSubmitCalls).toBe(0);

      // 4. Re-enable worker-1 via PATCH /api/seats/:id and verify tasks execute again
      const enableRes = await fetch(
        `${baseUrl}/api/seats/${encodeURIComponent("agent://dsh/worker-1")}`,
        {
          method: "PATCH",
          headers: authHeaders,
          body: JSON.stringify({ disabled: false }),
        }
      );
      expect(enableRes.status).toBe(200);
      const enableData: any = await enableRes.json();
      expect(enableData.ok).toBe(true);
      expect(enableData.disabled).toBe(false);
      expect(enableData.seat.disabled).toBeUndefined();
      expect(instance.registry.get("agent://dsh/worker-1")?.disabled).toBeUndefined();

      const okTask = makeTask("tsk_enabled_1", "agent://dsh/worker-1");
      await instance.dispatcher.submit(okTask);
      const okRes = await instance.dispatcher.awaitResult("tsk_enabled_1", 2000);
      expect(okRes.status).toBe("ok");
      expect(dshSubmitCalls).toBe(1);

      // 5. Disabling lead blocks WS send without calling adapter.submit
      const disableLeadRes = await fetch(
        `${baseUrl}/api/seats/${encodeURIComponent("agent://codex/lead")}`,
        {
          method: "PATCH",
          headers: authHeaders,
          body: JSON.stringify({ disabled: true }),
        }
      );
      expect(disableLeadRes.status).toBe(200);

      const ws = new WebSocket(`ws://127.0.0.1:${instance.port}/ws?t=disable-seat-token`);
      const wsFrames: any[] = [];
      ws.on("message", (d) => wsFrames.push(JSON.parse(d.toString())));
      await new Promise<void>((resolve) => ws.on("open", () => resolve()));
      await new Promise((r) => setTimeout(r, 40));

      ws.send(
        JSON.stringify({
          v: 1,
          type: "send",
          payload: { text: "Prompt while lead is disabled" },
        })
      );
      await new Promise((r) => setTimeout(r, 80));

      const sysErrChat = wsFrames.find(
        (f) => f.type === "chat" && f.payload?.channel === "system" && f.payload?.text?.includes("已被禁用")
      );
      const warnEvent = wsFrames.find(
        (f) => f.type === "event" && f.payload?.code === "lead.disabled"
      );
      expect(sysErrChat).toBeDefined();
      expect(warnEvent).toBeDefined();
      expect(codexSubmitCalls).toBe(0);

      ws.close();
    } finally {
      await instance.shutdown();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("syncs harness and matching seats on PATCH /api/harnesses/:id and guards POST /api/seats", async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "orbit-harness-disable-"));
    const tmpConfigPath = path.join(tmpDir, "orbit.config.json");

    const initialConfig = {
      server: { host: "127.0.0.1", port: 0, token: "harness-toggle-token" },
      harnesses: {
        codex: { command: "codex", args: ["--full-auto"] },
        dsh: { command: "dsh", args: [], disabled: true },
      },
      seats: [
        {
          seatId: "agent://codex/lead",
          harness: "codex" as const,
          cwd: process.cwd(),
          role: "lead" as const,
        },
        {
          seatId: "agent://codex/worker-1",
          harness: "codex" as const,
          cwd: process.cwd(),
          role: "worker" as const,
        },
        {
          seatId: "agent://dsh/worker-dsh",
          harness: "dsh" as const,
          cwd: process.cwd(),
          role: "worker" as const,
        },
      ],
      dispatcher: { globalConcurrency: 4, maxQueuePerSeat: 8 },
    };
    writeFileSync(tmpConfigPath, JSON.stringify(initialConfig, null, 2), "utf8");

    const fakeCodex = new FakeAdapter("codex");
    const fakeDsh = new FakeAdapter("dsh");
    const fakeClaude = new FakeAdapter("claude-code");

    const instance = await bootServer({
      config: initialConfig,
      configPath: tmpConfigPath,
      adaptersOverride: new Map([
        ["codex", fakeCodex],
        ["dsh", fakeDsh],
        ["claude-code", fakeClaude],
      ]),
      autoListen: true,
      logger: false,
    });

    try {
      const baseUrl = `http://127.0.0.1:${instance.port}`;
      const authHeaders = {
        "Content-Type": "application/json",
        Authorization: "Bearer harness-toggle-token",
      };

      // Boot applies harness.disabled to matching seats
      expect(instance.registry.get("agent://dsh/worker-dsh")?.disabled).toBe(true);
      expect(instance.registry.get("agent://codex/lead")?.disabled).toBeUndefined();

      // GET /api/config/harnesses exposes disabled flag
      const cfgBeforeRes = await fetch(`${baseUrl}/api/config/harnesses`);
      expect(cfgBeforeRes.status).toBe(200);
      const cfgBefore: any = await cfgBeforeRes.json();
      expect(cfgBefore.harnesses.find((h: any) => h.id === "dsh")?.disabled).toBe(true);
      expect(cfgBefore.harnesses.find((h: any) => h.id === "codex")?.disabled).toBe(false);

      // POST /api/seats rejects creating a seat for a disabled harness
      const blockedAddSeat = await fetch(`${baseUrl}/api/seats`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          seatId: "agent://dsh/new-worker",
          harness: "dsh",
          cwd: process.cwd(),
          role: "worker",
        }),
      });
      expect(blockedAddSeat.status).toBe(403);
      const blockedAddData: any = await blockedAddSeat.json();
      expect(blockedAddData.error).toContain("已被禁用");

      // PATCH /api/harnesses/:id validation & unknown/uninstalled checks
      const invalidBody = await fetch(`${baseUrl}/api/harnesses/codex`, {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({ disabled: "nope" }),
      });
      expect(invalidBody.status).toBe(400);

      const unknownRes = await fetch(`${baseUrl}/api/harnesses/unknown-harness`, {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({ disabled: true }),
      });
      expect(unknownRes.status).toBe(404);

      const uninstalledRes = await fetch(`${baseUrl}/api/harnesses/opencode`, {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({ disabled: true }),
      });
      expect(uninstalledRes.status).toBe(400);

      // PATCH /api/harnesses/codex disables codex and all matching seats
      const disableCodexRes = await fetch(`${baseUrl}/api/harnesses/codex`, {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({ disabled: true }),
      });
      expect(disableCodexRes.status).toBe(200);
      const disableCodexData: any = await disableCodexRes.json();
      expect(disableCodexData.ok).toBe(true);
      expect(disableCodexData.harness).toBe("codex");
      expect(disableCodexData.disabled).toBe(true);
      expect(disableCodexData.updatedSeats).toEqual([
        "agent://codex/lead",
        "agent://codex/worker-1",
      ]);

      expect(instance.registry.get("agent://codex/lead")?.disabled).toBe(true);
      expect(instance.registry.get("agent://codex/worker-1")?.disabled).toBe(true);
      expect(instance.config.harnesses.codex?.disabled).toBe(true);

      // Config file preserves existing keys and args while updating disabled
      const savedJson = JSON.parse(readFileSync(tmpConfigPath, "utf8"));
      expect(savedJson.harnesses.codex.args).toEqual(["--full-auto"]);
      expect(savedJson.harnesses.codex.disabled).toBe(true);
      expect(savedJson.dispatcher.globalConcurrency).toBe(4);

      // GET /api/harnesses reflects disabled flag
      const harnessesViewRes = await fetch(`${baseUrl}/api/harnesses`);
      const harnessesViewData: any = await harnessesViewRes.json();
      expect(harnessesViewData.harnesses.find((h: any) => h.id === "codex")?.disabled).toBe(true);

      // PATCH /api/harnesses/claude-code creates config entry from KNOWN_HARNESSES when missing & installed
      const disableClaudeRes = await fetch(`${baseUrl}/api/harnesses/claude-code`, {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({ disabled: true }),
      });
      expect(disableClaudeRes.status).toBe(200);
      expect(instance.config.harnesses["claude-code"]?.command).toBe("npx");
      expect(instance.config.harnesses["claude-code"]?.disabled).toBe(true);

      // PATCH /api/harnesses/codex re-enables codex and matching seats, unblocking POST /api/seats
      const enableCodexRes = await fetch(`${baseUrl}/api/harnesses/codex`, {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({ disabled: false }),
      });
      expect(enableCodexRes.status).toBe(200);
      expect(instance.registry.get("agent://codex/lead")?.disabled).toBeUndefined();
      expect(instance.registry.get("agent://codex/worker-1")?.disabled).toBeUndefined();

      const addCodexSeatRes = await fetch(`${baseUrl}/api/seats`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          seatId: "agent://codex/worker-2",
          harness: "codex",
          cwd: process.cwd(),
          role: "worker",
        }),
      });
      expect(addCodexSeatRes.status).toBe(201);
    } finally {
      await instance.shutdown();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("enforces token auth, API key exfiltration guard, split-brain 409 guard, task cancellation, clearApiKey wipe, and POST /api/seats hardening", async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "orbit-security-hardening-"));
    const tmpConfigPath = path.join(tmpDir, "orbit.config.json");
    const prevOpenAiKey = process.env.OPENAI_API_KEY;
    const prevOpenAiBase = process.env.OPENAI_BASE_URL;

    const capturedRequests: Array<{ url: string; auth?: string; xApiKey?: string }> = [];
    const stubServer = http.createServer((req, res) => {
      capturedRequests.push({
        url: req.url || "",
        auth: req.headers.authorization,
        xApiKey: typeof req.headers["x-api-key"] === "string" ? req.headers["x-api-key"] : undefined,
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "stub-model-1" }] }));
    });
    await new Promise<void>((resolve) => stubServer.listen(0, "127.0.0.1", () => resolve()));
    const stubAddr = stubServer.address() as { port: number };
    const stubBaseUrl = `http://127.0.0.1:${stubAddr.port}/v1`;

    writeFileSync(
      tmpConfigPath,
      JSON.stringify(
        {
          server: { host: "127.0.0.1", port: 0, token: "test-token" },
          harnesses: {
            codex: {
              command: "codex",
              args: [],
              model: "gpt-4o",
              env: {
                OPENAI_API_KEY: "sk-secret-stored",
                OPENAI_BASE_URL: "https://configured.example.com/v1",
              },
            },
          },
          seats: [],
        },
        null,
        2
      )
    );

    const fakeCodex = new FakeAdapter("codex");
    (fakeCodex as any).profile = { env: { OPENAI_API_KEY: "sk-secret-stored" } };
    const createdSpecs: any[] = [];
    const origCreateSeat = fakeCodex.createSeat.bind(fakeCodex);
    fakeCodex.createSeat = async (spec) => {
      createdSpecs.push(spec);
      return origCreateSeat(spec);
    };

    const instance = await bootServer({
      config: {
        server: { host: "127.0.0.1", port: 0, token: "test-token" },
        harnesses: {
          codex: {
            command: "codex",
            args: [],
            model: "gpt-4o",
            env: {
              OPENAI_API_KEY: "sk-secret-stored",
              OPENAI_BASE_URL: "https://configured.example.com/v1",
            },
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
      },
      configPath: tmpConfigPath,
      autoListen: true,
      adaptersOverride: new Map([["codex", fakeCodex]]),
    });

    const address = instance.server.server.address() as any;
    const actualPort = address.port as number;
    const baseUrl = `http://127.0.0.1:${actualPort}`;
    const authHeaders = {
      "Content-Type": "application/json",
      Authorization: "Bearer test-token",
    };

    try {
      // 1. /api/models/test and /api/models/list require auth token (401 without token)
      const unauthTestRes = await fetch(`${baseUrl}/api/models/test`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ harness: "codex" }),
      });
      expect(unauthTestRes.status).toBe(401);

      const unauthListRes = await fetch(`${baseUrl}/api/models/list`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ harness: "codex" }),
      });
      expect(unauthListRes.status).toBe(401);

      // 2. Exfiltration guard: caller-supplied differing baseUrl must NOT receive stored hConfig/process.env key
      process.env.OPENAI_API_KEY = "sk-process-env-secret";
      await fetch(`${baseUrl}/api/models/test`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          harness: "codex",
          baseUrl: stubBaseUrl,
        }),
      });
      await fetch(`${baseUrl}/api/models/list`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          harness: "codex",
          baseUrl: stubBaseUrl,
        }),
      });
      expect(capturedRequests.length).toBe(2);
      expect(capturedRequests[0]?.auth).toBeUndefined();
      expect(capturedRequests[1]?.auth).toBeUndefined();

      // Explicit caller apiKey IS forwarded to caller-supplied baseUrl
      await fetch(`${baseUrl}/api/models/test`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          harness: "codex",
          apiKey: "sk-caller-explicit",
          baseUrl: stubBaseUrl,
        }),
      });
      expect(capturedRequests[2]?.auth).toBe("Bearer sk-caller-explicit");

      // 3. POST /api/seats hardening: actual listening port in mcpUrl, harness model/env merged, duplicate 409, persisted to disk
      const createSeatRes = await fetch(`${baseUrl}/api/seats`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          seatId: "agent://codex/worker-hardened",
          harness: "codex",
          cwd: process.cwd(),
          role: "worker",
        }),
      });
      expect(createSeatRes.status).toBe(201);
      const lastSpec = createdSpecs[createdSpecs.length - 1];
      expect(lastSpec.model).toBe("gpt-4o");
      expect(lastSpec.env?.OPENAI_API_KEY).toBe("sk-secret-stored");
      expect(lastSpec.mcpServers?.[0]?.url).toContain(`http://127.0.0.1:${actualPort}/mcp`);

      const dupSeatRes = await fetch(`${baseUrl}/api/seats`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          seatId: "agent://codex/worker-hardened",
          harness: "codex",
        }),
      });
      expect(dupSeatRes.status).toBe(409);

      const savedAfterSeat = JSON.parse(readFileSync(tmpConfigPath, "utf8"));
      expect(savedAfterSeat.seats.some((s: any) => s.seatId === "agent://codex/worker-hardened")).toBe(true);

      // 4. Disabling a seat cancels active/queued tasks; dispatcher fails queued tasks without running
      let releaseRunningTask: (() => void) | undefined;
      const origSubmit = fakeCodex.submit.bind(fakeCodex);
      fakeCodex.submit = async (handle, env) => {
        if (env.taskId === "tsk_cancel_on_disable") {
          return {
            runId: "run_blocking_cancel",
            taskId: env.taskId,
            seatId: env.to,
            done: new Promise((resolve) => {
              releaseRunningTask = () => resolve({ status: "ok", eventCount: 0 });
            }),
          };
        }
        return origSubmit(handle, env);
      };
      fakeCodex.interrupt = async () => {
        releaseRunningTask?.();
      };

      const queuedEnv = TaskEnvelopeSchema.parse({
        taskId: "tsk_cancel_on_disable",
        from: "agent://codex/lead",
        to: "agent://codex/worker-hardened",
        intent: "delegate",
        goal: "Running before disable",
        parentTaskId: null,
        sessionId: "default",
        ttlSec: 30,
        createdAt: new Date().toISOString(),
      });
      const queuedRec: TaskRecord = {
        envelope: queuedEnv,
        parentTaskId: null,
        state: "queued",
        createdAt: queuedEnv.createdAt,
      };
      const submitPromise = instance.dispatcher.submit(queuedRec);
      // Let schedule() dispatch tsk_cancel_on_disable into active running state
      await new Promise((r) => setTimeout(r, 20));

      const disableSeatRes = await fetch(
        `${baseUrl}/api/seats/${encodeURIComponent("agent://codex/worker-hardened")}`,
        {
          method: "PATCH",
          headers: authHeaders,
          body: JSON.stringify({ disabled: true }),
        }
      );
      expect(disableSeatRes.status).toBe(200);
      await submitPromise;

      const taskAfterDisable = instance.dispatcher.getTask("tsk_cancel_on_disable");
      expect(taskAfterDisable?.state).toBe("cancelled");

      // Queued task dispatched AFTER seat is disabled fails immediately without hitting "running"
      const postDisableTransitions: string[] = [];
      instance.dispatcher.onTaskStateChange = (t) => {
        if (t.envelope.taskId === "tsk_after_disable") {
          postDisableTransitions.push(t.state);
        }
      };
      const postEnv = TaskEnvelopeSchema.parse({
        taskId: "tsk_after_disable",
        from: "agent://codex/lead",
        to: "agent://codex/worker-hardened",
        intent: "delegate",
        goal: "Dispatched after disable",
        parentTaskId: null,
        sessionId: "default",
        ttlSec: 30,
        createdAt: new Date().toISOString(),
      });
      await instance.dispatcher.submit({
        envelope: postEnv,
        parentTaskId: null,
        state: "queued",
        createdAt: postEnv.createdAt,
      });
      expect(instance.dispatcher.getTask("tsk_after_disable")?.state).toBe("failed");
      expect(postDisableTransitions).not.toContain("running");

      // 5. Split-brain 409 guard: cannot enable a seat whose parent harness is disabled
      const disableCodexRes = await fetch(`${baseUrl}/api/harnesses/codex`, {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({ disabled: true }),
      });
      expect(disableCodexRes.status).toBe(200);

      const splitBrainRes = await fetch(
        `${baseUrl}/api/seats/${encodeURIComponent("agent://codex/worker-hardened")}`,
        {
          method: "PATCH",
          headers: authHeaders,
          body: JSON.stringify({ disabled: false }),
        }
      );
      expect(splitBrainRes.status).toBe(409);
      const splitBrainData: any = await splitBrainRes.json();
      expect(splitBrainData.error).toContain("请先启用所属 Harness");

      // 6. POST /api/config/harnesses with clearApiKey wipes process.env, profile.env, handle.spec.env and skips respawning disabled seats
      const specCountBefore = createdSpecs.length;
      const clearKeyRes = await fetch(`${baseUrl}/api/config/harnesses`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          harness: "codex",
          clearApiKey: true,
        }),
      });
      expect(clearKeyRes.status).toBe(200);
      const clearKeyData: any = await clearKeyRes.json();
      expect(clearKeyData.reloadedSeats).toEqual([]);
      expect(createdSpecs.length).toBe(specCountBefore);
      expect(process.env.OPENAI_API_KEY).toBe("");
      expect((fakeCodex as any).profile.env.OPENAI_API_KEY).toBe("");
      expect(instance.registry.get("agent://codex/lead")?.handle.spec.env?.OPENAI_API_KEY).toBe("");
    } finally {
      if (prevOpenAiKey === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = prevOpenAiKey;
      if (prevOpenAiBase === undefined) delete process.env.OPENAI_BASE_URL;
      else process.env.OPENAI_BASE_URL = prevOpenAiBase;
      await new Promise<void>((resolve) => stubServer.close(() => resolve()));
      await instance.shutdown();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
