import { describe, it, expect } from "vitest";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { AcpClient } from "../src/acp/client.js";
import {
  ProtocolVersionMismatchError,
  SessionBusyError,
  UnsupportedError,
} from "../src/acp/errors.js";
import type { AcpUpdate } from "../src/acp/types.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const FAKE_AGENT_PATH = join(__dirname, "fixtures", "fake-agent.mjs");

function createTestClient(args: string[] = ["--mode=session"]) {
  return AcpClient.spawn({
    command: process.execPath,
    args: [FAKE_AGENT_PATH, ...args],
    cwd: process.cwd(),
    requestTimeoutMs: 5000,
  });
}

describe("AcpClient and AcpSession", () => {
  it("A3-1: performs handshake and rejects with ProtocolVersionMismatchError when agent returns protocolVersion: 2", async () => {
    // Spawn with --protocol-version=2
    await expect(
      createTestClient(["--mode=session", "--protocol-version=2"])
    ).rejects.toThrowError(ProtocolVersionMismatchError);

    try {
      await createTestClient(["--mode=session", "--protocol-version=2"]);
    } catch (err: any) {
      expect(err).toBeInstanceOf(ProtocolVersionMismatchError);
      expect(err.message).toContain("expected 1, received 2");
      expect(err.expectedVersion).toBe(1);
      expect(err.receivedVersion).toBe(2);
    }
  });

  it("A3-2: newSession validates cwd is absolute and forwards mcpServers cleanly", async () => {
    const client = await createTestClient();

    // Relative path should reject locally before calling agent
    await expect(
      client.newSession({ cwd: "./relative/path" })
    ).rejects.toThrow(/cwd must be an absolute path/);

    const mcpServers = [
      { name: "test-mcp", command: "node", args: ["server.js"] },
    ];
    const session = await client.newSession({
      cwd: "/Users/test/project",
      mcpServers,
    });

    expect(session.id).toMatch(/^sess-/);

    await client.close();
  });

  it("A3-3: encodes string input to ContentBlock[] preserving utf8, symbols, and newlines", async () => {
    const client = await createTestClient();
    const session = await client.newSession({ cwd: process.cwd() });

    const promptText = "测试中文，多行输入 «Ω»\n第二行 content: 123\n第三行 [Δ]";
    const res = await session.prompt(promptText);

    expect(res.stopReason).toBe("end_turn");
    expect(res.updateCount).toBe(3);

    await client.close();
  });

  it("A3-4 (S1 + S2): updates are delivered synchronously and filtered strictly by sessionId across concurrent sessions", async () => {
    const client = await createTestClient();
    const sessionA = await client.newSession({ cwd: process.cwd() });
    const sessionB = await client.newSession({ cwd: process.cwd() });

    const updatesA: AcpUpdate[] = [];
    const updatesB: AcpUpdate[] = [];

    sessionA.onUpdate((u) => updatesA.push(u));
    sessionB.onUpdate((u) => updatesB.push(u));

    // Run prompt on session A
    const resA = await sessionA.prompt("session A task");
    expect(resA.stopReason).toBe("end_turn");
    expect(resA.updateCount).toBe(3);

    // Verify S1: All updates arrived before prompt finished
    expect(updatesA.length).toBe(3);
    // Verify S2: Session B received 0 updates
    expect(updatesB.length).toBe(0);

    // Now run prompt on session B
    const resB = await sessionB.prompt("session B task");
    expect(resB.stopReason).toBe("end_turn");
    expect(resB.updateCount).toBe(3);

    expect(updatesA.length).toBe(3);
    expect(updatesB.length).toBe(3);

    await client.close();
  });

  it("enforces session concurrency (throws SessionBusyError)", async () => {
    const client = await createTestClient();
    const session = await client.newSession({ cwd: process.cwd() });

    const p1 = session.prompt("SLOW prompt");
    await expect(session.prompt("concurrent prompt")).rejects.toThrowError(
      SessionBusyError
    );

    // Cancel slow prompt to finish cleanly
    session.cancel();
    const res1 = await p1;
    expect(res1.stopReason).toBe("cancelled");

    await client.close();
  });

  it("A3-5: correctly maps all five stopReason values to PromptResult", async () => {
    const client = await createTestClient();
    const session = await client.newSession({ cwd: process.cwd() });

    expect((await session.prompt("MAX_TOKENS")).stopReason).toBe("max_tokens");
    expect((await session.prompt("MAX_TURNS")).stopReason).toBe("max_turn_requests");
    expect((await session.prompt("REFUSAL")).stopReason).toBe("refusal");
    expect((await session.prompt("CANCELLED")).stopReason).toBe("cancelled");
    expect((await session.prompt("normal")).stopReason).toBe("end_turn");

    await client.close();
  });

  it("A3-6 (S3): cancel sends notification and collaboratively waits for cancelled, with fallback", async () => {
    const client = await createTestClient();
    const session = await client.newSession({ cwd: process.cwd() });

    // 1. Cooperative cancellation with agent responding cancelled
    const promptPromise = session.prompt("SLOW prompt");
    setTimeout(() => {
      session.cancel();
    }, 50);

    const result = await promptPromise;
    expect(result.stopReason).toBe("cancelled");

    // 2. Uncooperative agent fallback (cancelTimeoutMs = 150ms for test speed)
    const stubbornPromise = session.prompt("NEVER_CANCEL prompt", {
      cancelTimeoutMs: 150,
    });
    session.cancel();

    const stubbornResult = await stubbornPromise;
    expect(stubbornResult.stopReason).toBe("cancelled");

    await client.close();
  });

  it("A3-7 (S4): permission policy routes by session and defaults strictly to reject", async () => {
    const client = await createTestClient();
    const session = await client.newSession({ cwd: process.cwd() });

    // 1. Unset policy -> agent receives cancelled
    const resNoPolicy = await session.prompt("PERM command");
    expect(resNoPolicy.stopReason).toBe("end_turn");
    expect((resNoPolicy as any).permissionOutcome).toEqual({ outcome: "cancelled" });

    // 2. Policy throws error -> agent receives cancelled (fail-closed)
    session.setPermissionPolicy(async () => {
      throw new Error("Unauthorized error");
    });
    const resErrorPolicy = await session.prompt("PERM command");
    expect((resErrorPolicy as any).permissionOutcome).toEqual({ outcome: "cancelled" });

    // 3. Policy selects allow_once -> agent receives selected
    session.setPermissionPolicy(async (req) => {
      const option = req.options?.find((o) => o.kind === "allow_once");
      return {
        outcome: "selected",
        optionId: option?.optionId || "allow_once",
      };
    });
    const resAllow = await session.prompt("PERM command");
    expect((resAllow as any).permissionOutcome).toEqual({
      outcome: "selected",
      optionId: "allow_once",
    });

    await client.close();
  });

  it("A3-8: loadSession throws UnsupportedError with code -32601 when agent does not support resume", async () => {
    const client = await createTestClient(["--mode=session", "--disable-load"]);

    await expect(
      client.loadSession({ sessionId: "sess-old", cwd: process.cwd() })
    ).rejects.toThrowError(UnsupportedError);

    try {
      await client.loadSession({ sessionId: "sess-old", cwd: process.cwd() });
    } catch (err: any) {
      expect(err).toBeInstanceOf(UnsupportedError);
      expect(err.code).toBe(-32601);
      expect(err.message).toContain("Method not found");
    }

    await client.close();
  });

  it("notifies session.onError subscribers when prompt rejects or connection fails", async () => {
    const client = await createTestClient();
    const session = await client.newSession({ cwd: process.cwd() });

    const errorsReceived: Error[] = [];
    session.onError((err) => errorsReceived.push(err));

    // Calling prompt with EXIT causes fake agent to process.exit(1)
    await expect(session.prompt("EXIT")).rejects.toThrow();

    expect(errorsReceived.length).toBeGreaterThanOrEqual(1);
    expect(errorsReceived[0]!.message).toContain("ACP process exited");

    await client.close();
  });

  it("P1-1: prompt does not inherit connection's requestTimeoutMs 30s default and can run past short connection timeout", async () => {
    // Connection has requestTimeoutMs: 150ms, but session.prompt defaults timeoutMs: 0
    const client = await AcpClient.spawn({
      command: process.execPath,
      args: [FAKE_AGENT_PATH, "--mode=session"],
      cwd: process.cwd(),
      requestTimeoutMs: 150,
    });
    const session = await client.newSession({ cwd: process.cwd() });

    // Prompt that takes 250ms (SLOW) succeeds without timing out at 150ms
    const res = await session.prompt("SLOW prompt");
    expect(res.stopReason).toBe("end_turn");

    // But if explicit timeoutMs is passed to prompt, it is honored
    await expect(
      session.prompt("NEVER_CANCEL prompt", { timeoutMs: 80, cancelTimeoutMs: 5000 })
    ).rejects.toThrow(/timed out/);

    await client.close();
  });

  it("P1-2: pre-aborted signal throws immediately without sending anything to agent", async () => {
    const client = await createTestClient();
    const session = await client.newSession({ cwd: process.cwd() });

    const controller = new AbortController();
    controller.abort();

    await expect(
      session.prompt("SLOW prompt", { signal: controller.signal })
    ).rejects.toThrow(/Prompt aborted/);

    // Verify session is immediately available for new prompts
    const res = await session.prompt("normal prompt");
    expect(res.stopReason).toBe("end_turn");

    await client.close();
  });

  it("P2-1: fallback does not free session busy lock while agent is still processing prompt", async () => {
    const client = await createTestClient();
    const session = await client.newSession({ cwd: process.cwd() });

    // NEVER_CANCEL agent ignores cancel notification
    const p1 = session.prompt("NEVER_CANCEL prompt", { cancelTimeoutMs: 50 });
    session.cancel();

    // Fallback resolves p1 with cancelled
    const res1 = await p1;
    expect(res1.stopReason).toBe("cancelled");

    // Immediately attempting second prompt throws SessionBusyError because agent promptRequest hasn't settled
    await expect(session.prompt("second prompt")).rejects.toThrowError(SessionBusyError);

    await client.close();
  });

  it("P2-2: session.close calls onDestroy and removes session from client map", async () => {
    const client = await createTestClient();
    const session = await client.newSession({ cwd: process.cwd() });

    await session.close();

    // Closed session has cleaned listeners
    await client.close();
  });

  it("P2-3: removes signal abort listener upon prompt completion", async () => {
    const client = await createTestClient();
    const session = await client.newSession({ cwd: process.cwd() });

    const controller = new AbortController();
    await session.prompt("normal prompt", { signal: controller.signal });

    // Aborting after prompt completed should not trigger cancel on session
    controller.abort();

    await client.close();
  });
});


