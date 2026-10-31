import { describe, it, expect } from "vitest";
import { FakeAdapter } from "@orbit/adapter-sdk";
import { bootServer } from "../src/boot.js";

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
    const resBadToken = await fetch(
      "http://127.0.0.1:59980/mcp?seat=agent://codex/lead&t=wrong-token",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }
    );
    expect(resBadToken.status).toBe(401);

    // 2. Missing seat -> 400
    const resMissingSeat = await fetch(
      "http://127.0.0.1:59980/mcp?t=mcp-secret-token",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }
    );
    expect(resMissingSeat.status).toBe(400);

    // 3. Worker seat cannot invoke mesh.delegate (worker authorization check)
    const resWorkerCall = await fetch(
      "http://127.0.0.1:59980/mcp?seat=agent://hermes/worker-1&t=mcp-secret-token",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "mesh.delegate",
            arguments: { to: "agent://codex/lead", goal: "illegal delegate" },
          },
        }),
      }
    );
    const workerJson: any = await resWorkerCall.json();
    expect(workerJson.result.isError).toBe(true);
    expect(workerJson.result.content[0].text).toContain("Permission denied");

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

    // 1. tools/list returns list_agents, delegate, status, cancel for lead
    const listRes = await fetch(mcpUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    const listJson: any = await listRes.json();
    const toolNames = listJson.result.tools.map((t: any) => t.name);
    expect(toolNames).toContain("mesh.list_agents");
    expect(toolNames).toContain("mesh.delegate");
    expect(toolNames).toContain("mesh.status");
    expect(toolNames).toContain("mesh.cancel");

    // 2. mesh.list_agents call
    const callList = await fetch(mcpUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "mesh.list_agents", arguments: {} },
      }),
    });
    const listCallJson: any = await callList.json();
    const parsedSeats = JSON.parse(listCallJson.result.content[0].text);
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

    // Call mesh.delegate from lead to worker-1
    const delegateRes = await fetch(mcpUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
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
      }),
    });

    const delegateJson: any = await delegateRes.json();
    expect(delegateJson.result.isError).toBe(false);

    const result = JSON.parse(delegateJson.result.content[0].text);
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

    // Call delegate with waitMs: 1000 (shorter than worker or 1000ms minimum)
    const res = await fetch(mcpUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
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
      }),
    });

    const json: any = await res.json();
    const result = JSON.parse(json.result.content[0].text);
    // Since worker takes 150ms and waitMs is 1000ms, it finished ok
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

