import { describe, it, expect } from "vitest";
import { execSync } from "node:child_process";
import { AcpClient } from "../src/acp/client.js";

function checkCodexCanRun(): boolean {
  try {
    const probe = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: 1,
        clientCapabilities: { fs: false, terminal: false },
        clientInfo: { name: "probe", version: "1.0.0" },
      },
    });
    const output = execSync("npx --yes @zed-industries/codex-acp", {
      input: probe + "\n",
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
      timeout: 10000,
    });
    return output.includes('"protocolVersion"');
  } catch {
    return false;
  }
}

const hasCodex = checkCodexCanRun();

describe.skipIf(!hasCodex)("Codex ACP Real Smoke Test (A3-9)", () => {
  it("performs real handshake and newSession with codex-acp", async () => {
    const client = await AcpClient.spawn({
      command: "npx",
      args: ["--yes", "@zed-industries/codex-acp"],
      cwd: process.cwd(),
      requestTimeoutMs: 30000,
    });

    expect(client.info.protocolVersion).toBe(1);
    expect(client.info.agentInfo?.name).toBeDefined();

    const session = await client.newSession({
      cwd: process.cwd(),
    });

    expect(session.id).toBeDefined();

    await client.close();
  }, 45000);
});
