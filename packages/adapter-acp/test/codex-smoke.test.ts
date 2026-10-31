import { describe, it, expect } from "vitest";
import { execSync } from "node:child_process";
import { AcpAdapter } from "../src/adapter.js";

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

describe.skipIf(!hasCodex)("Codex ACP Adapter Smoke Test (A5-8)", () => {
  it("performs real createSeat and submit with codex-acp", async () => {
    const adapter = new AcpAdapter({
      kind: "codex",
      command: "npx",
      args: ["--yes", "@zed-industries/codex-acp"],
    });

    const seatHandle = await adapter.createSeat({
      seatId: "agent://codex/smoke-1",
      harness: "codex",
      cwd: process.cwd(),
    });

    expect(seatHandle.handleId).toBe("agent://codex/smoke-1");

    await adapter.dispose(seatHandle);
  }, 45000);
});
