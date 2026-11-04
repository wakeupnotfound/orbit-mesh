import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";

/**
 * F6-P3-2 regression guard (review 2026-11-04):
 * Sidecar mode (--ready-json) must keep stdout at EXACTLY one line (the ready JSON).
 * Probe-success diagnostics go through the diagnostics gate, which is ON in sidecar
 * mode — so their exit channel must be stderr (console.warn), never console.log.
 *
 * Uses a minimal fake ACP agent over stdio so the harness probe succeeds without any
 * real CLI installed — the exact blind spot that let the console.log regression through.
 */

const FAKE_ACP_AGENT = `
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0", id: msg.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true },
        agentInfo: { name: "Fake Harness", version: "0.0.1" },
      },
    }) + "\\n");
  } else if (msg.method === "session/new") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0", id: msg.id,
      result: { sessionId: "sess-fake-1" },
    }) + "\\n");
  }
});
`;

function writeFakeAgent(dir: string): string {
  const p = path.join(dir, "fake-acp-agent.cjs");
  fs.writeFileSync(p, FAKE_ACP_AGENT, { mode: 0o755 });
  return p;
}

describe("F6-P3-2 sidecar stdout purity with a successful probe", () => {
  it("keeps stdout at exactly one ready-json line and reports probe success on stderr", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-sidecar-purity-"));
    const agentPath = writeFakeAgent(tmpHome);
    const serverBin = path.resolve(import.meta.dirname, "../dist/index.js");

    const configPath = path.join(tmpHome, "orbit.config.json");
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        harnesses: {
          "fake-harness": { command: process.execPath, args: [agentPath] },
        },
      })
    );

    const child = spawn(
      process.execPath,
      [serverBin, "--sidecar", "--port", "0", "--home", tmpHome, "--config", configPath, "--ready-json"],
      { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, NODE_ENV: "test" } }
    );

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c) => (stdout += c));
    child.stderr.on("data", (c) => (stderr += c));

    // Wait for ready line (up to 10s)
    const readyLine = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("no ready-json within 10s")), 10_000);
      const check = () => {
        const lines = stdout.split("\n").filter((l) => l.trim().length > 0);
        const ready = lines.find((l) => l.includes('"orbitReady"'));
        if (ready) {
          JSON.parse(ready); // throws if not valid JSON
          clearTimeout(timer);
          resolve(ready);
        }
      };
      child.stdout.on("data", check);
    });

    child.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 500));
    fs.rmSync(tmpHome, { recursive: true, force: true });

    // T1-1 contract: stdout is EXACTLY one line — the ready JSON, nothing else.
    const stdoutLines = stdout.split("\n").filter((l) => l.trim().length > 0);
    expect(stdoutLines).toHaveLength(1);
    expect(stdoutLines[0]).toBe(readyLine);

    // P3-2: probe success must be visible on stderr (diagnostics), not stdout.
    expect(stderr).toContain("[fake-harness] Harness probed successfully");
  }, 20000);
});
