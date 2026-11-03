import { describe, it, expect } from "vitest";
import { execSync } from "node:child_process";
import { AcpClient } from "../src/acp/client.js";

import fs from "node:fs";
import path from "node:path";

function checkCodexCanRun(): boolean {
  const repoRoot = path.resolve(import.meta.dirname, "../../..");
  const home = process.env.CODEX_HOME || path.join(repoRoot, ".codex-home");
  return fs.existsSync(path.join(home, "auth.json"));
}

const hasCodex = checkCodexCanRun();

describe.skipIf(!hasCodex)("Codex ACP Real Smoke Test (A3-9)", () => {
  it("performs real handshake and newSession with codex-acp", async () => {
    const client = await AcpClient.spawn({
      command: "npx",
      args: ["--yes", "@zed-industries/codex-acp"],
      cwd: process.cwd(),
      env: { CODEX_HOME: process.env.CODEX_HOME || path.join(path.resolve(import.meta.dirname, "../../.."), ".codex-home") },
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
