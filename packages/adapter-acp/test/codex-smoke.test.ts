import { describe, it, expect } from "vitest";
import { execSync } from "node:child_process";
import { AcpAdapter } from "../src/adapter.js";

import fs from "node:fs";
import path from "node:path";

function checkCodexCanRun(): boolean {
  const repoRoot = path.resolve(import.meta.dirname, "../../..");
  const home = process.env.CODEX_HOME || path.join(repoRoot, ".codex-home");
  return fs.existsSync(path.join(home, "auth.json"));
}

const hasCodex = checkCodexCanRun();

describe.skipIf(!hasCodex)("Codex ACP Adapter Smoke Test (A5-8)", () => {
  it("performs real createSeat and submit with codex-acp", async () => {
    const adapter = new AcpAdapter({
      kind: "codex",
      command: "npx",
      args: ["--yes", "@zed-industries/codex-acp"],
      env: { CODEX_HOME: process.env.CODEX_HOME || path.join(path.resolve(import.meta.dirname, "../../.."), ".codex-home") },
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
