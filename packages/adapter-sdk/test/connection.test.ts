import { describe, it, expect } from "vitest";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { AcpConnection } from "../src/acp/connection.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const FAKE_AGENT_PATH = join(__dirname, "fixtures", "fake-agent.mjs");

function createTestConnection(mode = "echo", extraOpts: Partial<Parameters<typeof AcpConnection.spawn>[0]> = {}) {
  return AcpConnection.spawn({
    command: process.execPath,
    args: [FAKE_AGENT_PATH, `--mode=${mode}`],
    cwd: process.cwd(),
    requestTimeoutMs: 5000,
    ...extraOpts,
  });
}

describe("AcpConnection", () => {
  it("test #6: performs initialize round-trip and receives protocolVersion: 1", async () => {
    const conn = await createTestConnection("echo");
    expect(conn.alive).toBe(true);

    const result = await conn.request<{ protocolVersion: number }>("initialize", {
      protocolVersion: 1,
      clientInfo: { name: "test-client", version: "1.0.0" },
    });

    expect(result.protocolVersion).toBe(1);
    await conn.close();
  });

  it("test #7: handles concurrent requests resolved in reverse order by agent", async () => {
    const conn = await createTestConnection("reverse");

    // Send two requests concurrently
    const p1 = conn.request<{ order: number; params: { q: string } }>("query", { q: "first" });
    const p2 = conn.request<{ order: number; params: { q: string } }>("query", { q: "second" });

    const [r1, r2] = await Promise.all([p1, p2]);

    expect(r1.order).toBe(1);
    expect(r1.params.q).toBe("first");

    expect(r2.order).toBe(2);
    expect(r2.params.q).toBe("second");

    await conn.close();
  });

  it("test #8: rejects on timeout (requestTimeoutMs: 100) and cleans up pending table", async () => {
    const conn = await createTestConnection("echo", { requestTimeoutMs: 100 });

    // Method "hang" causes fake-agent to never reply
    const start = Date.now();
    await expect(conn.request("hang", { data: 123 })).rejects.toThrow(
      /Request 'hang' timed out after \d+ms/
    );
    const elapsed = Date.now() - start;
    expect(elapsed).toBeGreaterThanOrEqual(90);
    // Explicitly verify pending table was cleaned up
    expect(conn.pendingCount).toBe(0);

    // Verify connection is still alive and subsequent fast request succeeds
    const initResult = await conn.request<{ protocolVersion: number }>("initialize");
    expect(initResult.protocolVersion).toBe(1);
    expect(conn.pendingCount).toBe(0);

    await conn.close();
  });

  it("test #9: rejects all pending requests and sets alive === false when agent exits (process.exit(1))", async () => {
    const conn = await createTestConnection("echo");
    expect(conn.alive).toBe(true);

    const pendingPromise = conn.request("trigger_exit");

    await expect(pendingPromise).rejects.toThrow(/ACP process exited/);
    expect(conn.alive).toBe(false);
    expect(conn.pendingCount).toBe(0);

    // Request on dead connection immediately rejects
    await expect(conn.request("echo", {})).rejects.toThrow(/ACP connection is closed/);

    await conn.close();
  });

  it("test #10: ignores unexpected response with unknown id without crashing read loop", async () => {
    const stderrLogs: string[] = [];
    const conn = await createTestConnection("echo", {
      onStderr: (chunk) => stderrLogs.push(chunk),
    });

    // trigger_unknown_id sends an unsolicited response for unknown-id-88888, then the real response
    const res = await conn.request<{ ok: boolean }>("trigger_unknown_id");
    expect(res.ok).toBe(true);

    // Connection remains healthy
    const nextRes = await conn.request<{ protocolVersion: number }>("initialize");
    expect(nextRes.protocolVersion).toBe(1);

    // Stderr received the unknown id warning
    expect(stderrLogs.some((l) => l.includes("unknown id"))).toBe(true);

    await conn.close();
  });

  it("test #11: handles agent-to-client session/request_permission request and returns matching id", async () => {
    const conn = await createTestConnection("echo");

    let receivedMethod = "";
    let receivedParams: unknown = null;

    conn.setRequestHandler(async (method, params) => {
      receivedMethod = method;
      receivedParams = params;
      return {
        outcome: { outcome: "selected", optionId: "allow_once" },
      };
    });

    const result = await conn.request<{
      clientResponse: { id: string; result: { outcome: { outcome: string; optionId: string } } };
      receivedId: string;
    }>("trigger_agent_request", {
      method: "session/request_permission",
      params: { tool: "bash", command: "ls" },
    });

    expect(receivedMethod).toBe("session/request_permission");
    expect(receivedParams).toEqual({ tool: "bash", command: "ls" });
    expect(result.receivedId).toMatch(/^perm-/);
    expect(result.clientResponse.result.outcome.outcome).toBe("selected");
    expect(result.clientResponse.result.outcome.optionId).toBe("allow_once");

    await conn.close();
  });

  it("test #12: returns -32601 Method not found when no requestHandler is registered, and connection survives", async () => {
    const conn = await createTestConnection("echo");

    // Do NOT set requestHandler
    const result = await conn.request<{
      clientResponse: { id: string; error: { code: number; message: string } };
      receivedId: string;
    }>("trigger_agent_request", {
      method: "session/request_permission",
      params: { tool: "bash" },
    });

    expect(result.clientResponse.error.code).toBe(-32601);
    expect(result.clientResponse.error.message).toContain("Method not found");
    expect(conn.alive).toBe(true);

    // Process is still fully alive and working
    const checkAlive = await conn.request<{ protocolVersion: number }>("initialize");
    expect(checkAlive.protocolVersion).toBe(1);

    await conn.close();
  });

  it("test #13: sends 200KB single frame without truncation and triggers drain backpressure branch", async () => {
    const conn = await createTestConnection("echo");

    // 200 KB string
    const largePayload = "a".repeat(200 * 1024);

    const result = await conn.request<{ payloadLength: number; payloadByteLength: number }>(
      "echo_large",
      { payload: largePayload }
    );

    expect(result.payloadLength).toBe(200 * 1024);
    expect(result.payloadByteLength).toBe(200 * 1024);
    expect(conn.hadDrain).toBe(true);
    expect(conn.drainCount).toBeGreaterThanOrEqual(1);

    await conn.close();
  });

  it("test #14: process really dies after close() and kill(pid, 0) throws ESRCH", async () => {
    const conn = await createTestConnection("echo");
    const pid = conn.pid;
    expect(pid).toBeDefined();

    // Process is alive before close
    expect(() => process.kill(pid!, 0)).not.toThrow();

    await conn.close();

    expect(conn.alive).toBe(false);

    // Give kernel a few milliseconds to reap child
    let dead = false;
    for (let i = 0; i < 20; i++) {
      try {
        process.kill(pid!, 0);
        await new Promise((r) => setTimeout(r, 50));
      } catch (err: any) {
        if (err.code === "ESRCH") {
          dead = true;
          break;
        }
      }
    }

    expect(dead).toBe(true);
    expect(() => process.kill(pid!, 0)).toThrow(/ESRCH/);
  });
});
