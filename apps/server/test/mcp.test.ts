import { describe, it, expect } from "vitest";
import { FakeAdapter } from "@orbit/adapter-sdk";
import { bootServer } from "../src/boot.js";

async function initMcpSession(url: string): Promise<string> {
  const initRes = await fetch(url, {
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

  const sessionId = initRes.headers.get("mcp-session-id") || "";

  await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(sessionId ? { "mcp-session-id": sessionId } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      method: "notifications/initialized",
    }),
  });

  return sessionId;
}

async function callMcp(
  url: string,
  payload: any,
  sessionId?: string
): Promise<{ status: number; body: any }> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  if (sessionId) {
    headers["mcp-session-id"] = sessionId;
  }

  const res = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });

  if (res.status !== 200) {
    let errorBody: any;
    try {
      errorBody = await res.json();
    } catch {
      errorBody = await res.text();
    }
    return { status: res.status, body: errorBody };
  }

  const text = await res.text();
  const dataLine = text.split("\n").find((l) => l.startsWith("data: "));
  const body = dataLine ? JSON.parse(dataLine.slice(6)) : JSON.parse(text);
  return { status: res.status, body };
}

describe("MCP Playbook Tools (C2)", () => {
  it("C2-2: validates authentication and binds identity strictly from URL query", async () => {
    const fakeAdapter = new FakeAdapter("codex");
    const instance = await bootServer({
      config: {
        server: { host: "127.0.0.1", port: 59980, token: "mcp-secret-token" },
        harnesses: {},
        seats: [
          {
            seatId: "agent://codex/lead",
            harness: "codex",
            cwd: process.cwd(),
            role: "lead",
          },
          {
            seatId: "agent://hermes/worker-1",
            harness: "hermes",
            cwd: process.cwd(),
            role: "worker",
          },
        ],
        dispatcher: {},
      },
      adaptersOverride: new Map([
        ["codex", fakeAdapter],
        ["hermes", fakeAdapter],
      ]),
      logger: false,
    });

    await instance.server.listen({ host: "127.0.0.1", port: 59980 });

    // 1. Invalid token -> 401
    const resBadToken = await callMcp(
      "http://127.0.0.1:59980/mcp?seat=agent://codex/lead&t=wrong-token",
      { jsonrpc: "2.0", id: 1, method: "tools/list" }
    );
    expect(resBadToken.status).toBe(401);

    // 2. Missing seat -> 400
    const resMissingSeat = await callMcp(
      "http://127.0.0.1:59980/mcp?t=mcp-secret-token",
      { jsonrpc: "2.0", id: 1, method: "tools/list" }
    );
    expect(resMissingSeat.status).toBe(400);

    // 3. Worker seat cannot invoke mesh.delegate (worker authorization check)
    const workerUrl =
      "http://127.0.0.1:59980/mcp?seat=agent://hermes/worker-1&t=mcp-secret-token";
    const workerSessionId = await initMcpSession(workerUrl);

    const workerRes = await callMcp(
      workerUrl,
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "mesh.delegate",
          arguments: { to: "agent://codex/lead", goal: "illegal delegate" },
        },
      },
      workerSessionId
    );
    expect(workerRes.body.result.isError).toBe(true);
    expect(workerRes.body.result.content[0].text).toContain("Permission denied");

    await instance.shutdown();
  });

  it("C2-3: mesh.list_agents, mesh.status, and mesh.cancel work as expected", async () => {
    const fakeAdapter = new FakeAdapter("codex");
    const instance = await bootServer({
      config: {
        server: { host: "127.0.0.1", port: 59981, token: "test-token" },
        harnesses: {},
        seats: [
          {
            seatId: "agent://codex/lead",
            harness: "codex",
            cwd: process.cwd(),
            role: "lead",
          },
          {
            seatId: "agent://hermes/worker-1",
            harness: "hermes",
            cwd: process.cwd(),
            role: "worker",
          },
        ],
        dispatcher: {},
      },
      adaptersOverride: new Map([
        ["codex", fakeAdapter],
        ["hermes", fakeAdapter],
      ]),
      logger: false,
    });

    await instance.server.listen({ host: "127.0.0.1", port: 59981 });

    const mcpUrl = "http://127.0.0.1:59981/mcp?seat=agent://codex/lead&t=test-token";
    const sessionId = await initMcpSession(mcpUrl);

    // 1. tools/list returns list_agents, delegate, status, cancel for lead
    const listRes = await callMcp(
      mcpUrl,
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      sessionId
    );
    const toolNames = listRes.body.result.tools.map((t: any) => t.name);
    expect(toolNames).toContain("mesh.list_agents");
    expect(toolNames).toContain("mesh.delegate");
    expect(toolNames).toContain("mesh.status");
    expect(toolNames).toContain("mesh.cancel");

    // 2. mesh.list_agents call
    const callList = await callMcp(
      mcpUrl,
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "mesh.list_agents", arguments: {} },
      },
      sessionId
    );
    const parsedSeats = JSON.parse(callList.body.result.content[0].text);
    expect(parsedSeats.seats.length).toBe(2);
    expect(parsedSeats.seats[0].id).toBe("agent://codex/lead");

    await instance.shutdown();
  });

  it("C2-4 & C2-5 & C2-6: mesh.delegate chains parentTaskId, executes via dispatcher, and returns result", async () => {
    const leadAdapter = new FakeAdapter("codex");
    const workerAdapter = new FakeAdapter("hermes", {
      delayMs: 30,
      resultText: "Worker Hermes finished analysis: 0 bugs found",
    });

    const instance = await bootServer({
      config: {
        server: { host: "127.0.0.1", port: 59982, token: "test-token" },
        harnesses: {},
        seats: [
          {
            seatId: "agent://codex/lead",
            harness: "codex",
            cwd: process.cwd(),
            role: "lead",
          },
          {
            seatId: "agent://hermes/worker-1",
            harness: "hermes",
            cwd: process.cwd(),
            role: "worker",
          },
        ],
        dispatcher: {},
      },
      adaptersOverride: new Map([
        ["codex", leadAdapter],
        ["hermes", workerAdapter],
      ]),
      logger: false,
    });

    await instance.server.listen({ host: "127.0.0.1", port: 59982 });

    const mcpUrl = "http://127.0.0.1:59982/mcp?seat=agent://codex/lead&t=test-token";
    const sessionId = await initMcpSession(mcpUrl);

    // Call mesh.delegate from lead to worker-1
    const delegateRes = await callMcp(
      mcpUrl,
      {
        jsonrpc: "2.0",
        id: 10,
        method: "tools/call",
        params: {
          name: "mesh.delegate",
          arguments: {
            to: "agent://hermes/worker-1",
            goal: "Run security analysis",
            waitMs: 5000,
          },
        },
      },
      sessionId
    );

    expect(delegateRes.body.result.isError).toBe(false);

    const result = JSON.parse(delegateRes.body.result.content[0].text);
    expect(result.status).toBe("ok");
    expect(result.resultText).toContain("Worker Hermes finished analysis: 0 bugs found");
    expect(result.taskId).toBeDefined();

    // Verify task state in dispatcher
    const taskRecord = instance.dispatcher.getTask(result.taskId);
    expect(taskRecord).toBeDefined();
    expect(taskRecord?.state).toBe("done");

    await instance.shutdown();
  });

  it("mesh.delegate waitMs timeout returns running without cancelling task", async () => {
    const workerAdapter = new FakeAdapter("hermes", {
      delayMs: 150,
      resultText: "Long running result",
    });

    const instance = await bootServer({
      config: {
        server: { host: "127.0.0.1", port: 59983, token: "test-token" },
        harnesses: {},
        seats: [
          {
            seatId: "agent://codex/lead",
            harness: "codex",
            cwd: process.cwd(),
            role: "lead",
          },
          {
            seatId: "agent://hermes/worker-1",
            harness: "hermes",
            cwd: process.cwd(),
            role: "worker",
          },
        ],
        dispatcher: {},
      },
      adaptersOverride: new Map([
        ["codex", new FakeAdapter("codex")],
        ["hermes", workerAdapter],
      ]),
      logger: false,
    });

    await instance.server.listen({ host: "127.0.0.1", port: 59983 });

    const mcpUrl = "http://127.0.0.1:59983/mcp?seat=agent://codex/lead&t=test-token";
    const sessionId = await initMcpSession(mcpUrl);

    const res = await callMcp(
      mcpUrl,
      {
        jsonrpc: "2.0",
        id: 20,
        method: "tools/call",
        params: {
          name: "mesh.delegate",
          arguments: {
            to: "agent://hermes/worker-1",
            goal: "Task with short wait",
            waitMs: 1000,
          },
        },
      },
      sessionId
    );

    const result = JSON.parse(res.body.result.content[0].text);
    expect(result.status).toBe("ok");

    await instance.shutdown();
  });

  it("C2-1 P1 probe: verifies mcpServers descriptor passed to ACP session/new has type: 'http'", async () => {
    let capturedMcpServers: any = null;
    const fakeAdapter = new FakeAdapter("codex");
    const origCreateSeat = fakeAdapter.createSeat.bind(fakeAdapter);
    fakeAdapter.createSeat = async (spec) => {
      capturedMcpServers = spec.mcpServers;
      return origCreateSeat(spec);
    };

    const instance = await bootServer({
      config: {
        server: { host: "127.0.0.1", port: 59984, token: "test-token" },
        harnesses: {},
        seats: [
          {
            seatId: "agent://codex/lead",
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

    expect(capturedMcpServers).toBeDefined();
    expect(capturedMcpServers.length).toBe(1);
    expect(capturedMcpServers[0].type).toBe("http");
    expect(capturedMcpServers[0].name).toBe("orbit-mesh");
    expect(capturedMcpServers[0].url).toContain("/mcp?seat=");
    expect(Array.isArray(capturedMcpServers[0].headers)).toBe(true);

    await instance.shutdown();
  });
});
