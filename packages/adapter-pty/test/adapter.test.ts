import { describe, expect, it, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AgentEvent, TaskEnvelope } from "@orbit/protocol";
import {
  PtyAdapter,
  PtyProcess,
  resolveExecutableInPath,
  resolveLoginShellPath,
  resolvePython3Binary,
  stripAnsi,
} from "../src/index.js";

function makeTask(goal: string, cwd?: string): TaskEnvelope {
  return {
    taskId: `tsk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    from: "agent://claude-code/lead",
    to: "agent://pty/worker-1",
    intent: "delegate",
    goal,
    context: {},
    constraints: {
      ...(cwd ? { cwd } : {}),
      deadlineMs: 60_000,
      maxHops: 2,
    },
    createdAt: new Date().toISOString(),
  };
}

describe("@orbit/adapter-pty", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const d of tempDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it("strips ANSI CSI, OSC, and spinner carriage-return sequences cleanly", () => {
    const raw =
      "\x1b]0;Title\x07\x1b[32mPASS\x1b[0m \x1b[1mbold\x1b[0m\r\nloading...\rready!\n";
    expect(stripAnsi(raw)).toBe("PASS bold\nready!\n");
  });

  it("spawns a real kernel PTY via Python3 bridge (isatty=True), handles stdin/resize/scrollback", async () => {
    const py = resolvePython3Binary();
    if (!py) return; // Skip only if host lacks python3

    const proc = new PtyProcess({
      command: process.execPath,
      args: [
        "-e",
        "process.stdout.write('TTY=' + Boolean(process.stdout.isTTY) + ':' + process.stdout.columns + '\\n'); process.stdin.on('data', d => { const s = d.toString().trim(); if (s === 'quit') process.exit(0); process.stdout.write('ECHO:' + s + '\\n'); });",
      ],
      cwd: process.cwd(),
      cols: 92,
      rows: 24,
    });

    expect(proc.mode).toBe("pty");
    let collected = "";
    proc.onData((chunk) => {
      collected += chunk;
    });

    await new Promise<void>((resolve, reject) => {
      const deadline = setTimeout(() => reject(new Error("Timed out waiting for PTY output")), 4000);
      const timer = setInterval(() => {
        if (collected.includes("TTY=true:92")) {
          clearInterval(timer);
          clearTimeout(deadline);
          resolve();
        }
      }, 30);
    });

    proc.resize(115, 35);
    proc.write("hello_pty\r");

    await new Promise<void>((resolve, reject) => {
      const deadline = setTimeout(() => reject(new Error("Timed out waiting for echo")), 4000);
      const timer = setInterval(() => {
        if (collected.includes("ECHO:hello_pty")) {
          clearInterval(timer);
          clearTimeout(deadline);
          resolve();
        }
      }, 30);
    });

    expect(proc.getScrollback()).toContain("ECHO:hello_pty");
    proc.write("quit\r");

    const exitCode = await new Promise<number | null>((resolve) => {
      proc.onExit((code) => resolve(code));
    });
    expect(exitCode).toBe(0);
  });

  it("supports one-shot CLI passthrough, cwd override, secrets redaction, and persistent REPL + human takeover", async () => {
    const ws1 = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-pty-ws1-"));
    const ws2 = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-pty-ws2-"));
    tempDirs.push(ws1, ws2);

    // 1. One-shot mode
    const oneShotScript = [
      "const arg = process.argv[1] || '';",
      "console.log('\\x1b[36mCWD=' + process.cwd() + '\\x1b[0m');",
      "console.log('SECRET=sk-pty-leak-1234567890');",
      "console.log('GOAL_LEN=' + arg.length);",
    ].join(" ");

    const oneShotAdapter = new PtyAdapter({
      kind: "pty",
      command: process.execPath,
      args: ["-e", oneShotScript, "{prompt}"],
      ptyMode: "one-shot",
      secrets: ["sk-pty-leak-1234567890"],
    });

    const events: AgentEvent[] = [];
    oneShotAdapter.onEvent((e) => events.push(e));

    const caps = await oneShotAdapter.probe();
    expect(caps.transport).toBe("pty");
    expect(caps.streaming).toBe("delta");

    const seat = await oneShotAdapter.createSeat({
      seatId: "agent://pty/worker-1",
      harness: "pty",
      cwd: ws1,
      role: "worker",
    });

    const run = await oneShotAdapter.submit(seat, makeTask("check pty cwd", ws2));
    const outcome = await run.done;
    expect(outcome.status).toBe("ok");

    const deltas = events
      .filter((e): e is Extract<AgentEvent, { type: "text.delta" }> => e.type === "text.delta")
      .map((e) => e.text)
      .join("");
    expect(deltas).toContain(`CWD=${fs.realpathSync(ws2)}`);
    expect(deltas).not.toContain("sk-pty-leak-1234567890");
    expect(deltas).toContain("[REDACTED]");

    await oneShotAdapter.dispose(seat);

    // 2. Persistent REPL + live attachSeatPty + writeSeatPty
    const replScript = [
      "process.stdin.on('data', d => {",
      "  const line = d.toString().trim();",
      "  if (line) process.stdout.write('REPL_OK:' + line.slice(0, 64) + '\\n');",
      "});",
    ].join(" ");

    const persistentAdapter = new PtyAdapter({
      kind: "pty",
      command: process.execPath,
      args: ["-e", replScript],
      ptyMode: "persistent",
      idleSettleMs: 250,
    });

    const pEvents: AgentEvent[] = [];
    persistentAdapter.onEvent((e) => pEvents.push(e));
    const pSeat = await persistentAdapter.createSeat({
      seatId: "agent://pty/repl-1",
      harness: "pty",
      cwd: ws1,
      role: "worker",
    });

    let liveCaptured = "";
    const detach = persistentAdapter.attachSeatPty(pSeat.spec.seatId, (chunk) => {
      liveCaptured += chunk;
    });

    const pRun = await persistentAdapter.submit(pSeat, makeTask("run persistent check"));
    const pOutcome = await pRun.done;
    expect(pOutcome.status).toBe("ok");
    expect(liveCaptured).toContain("REPL_OK:");

    // Human takeover writeSeatPty
    const wrote = persistentAdapter.writeSeatPty(pSeat.spec.seatId, "human_ping\r");
    expect(wrote).toBe(true);
    await new Promise<void>((resolve, reject) => {
      const deadline = setTimeout(() => reject(new Error("Timed out waiting for human_ping")), 3000);
      const timer = setInterval(() => {
        if (liveCaptured.includes("REPL_OK:human_ping")) {
          clearInterval(timer);
          clearTimeout(deadline);
          resolve();
        }
      }, 25);
    });

    detach();
    await persistentAdapter.dispose(pSeat);
  });

  it("handles missing executables gracefully without Python traceback and resolves PATH binaries", async () => {
    const loginPath = resolveLoginShellPath();
    expect(loginPath.length).toBeGreaterThan(0);
    expect(resolveExecutableInPath(process.execPath)).toBe(path.resolve(process.execPath));
    expect(resolveExecutableInPath("nonexistent_orbit_cli_bin_99999")).toBeNull();

    const proc = new PtyProcess({
      command: "nonexistent_orbit_cli_bin_99999",
      cwd: os.tmpdir(),
    });

    let collected = "";
    proc.onData((chunk) => {
      collected += chunk;
    });

    const exitCode = await new Promise<number | null>((resolve) => {
      proc.onExit((code) => resolve(code));
    });

    if (proc.mode === "pty") {
      expect(exitCode).toBe(127);
      expect(collected).toContain("command not found");
      expect(collected).not.toContain("Traceback");
    } else {
      expect(exitCode).not.toBe(0);
      expect(collected).not.toContain("Traceback");
    }
  });
});
