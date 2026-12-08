import { describe, it, expect, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { WebSocket } from "ws";
import { FakeAdapter } from "@orbit/adapter-sdk";
import { bootServer } from "../src/boot.js";
import {
  parseWorktreeListPorcelain,
  sanitizeBranchName,
} from "../src/workspace-worktree.js";

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_PAGER: "cat",
      GIT_TERMINAL_PROMPT: "0",
    },
  });
}

describe("Git Worktree Isolation & Interactive PTY Passthrough", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const d of tempDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it("parses git worktree porcelain output and validates branch names safely", () => {
    const mainDir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-wt-parse-"));
    tempDirs.push(mainDir);
    const realMain = fs.realpathSync(mainDir);
    const wtDir = path.join(realMain, ".orbit-worktrees", "feat-a");

    const sample = [
      `worktree ${realMain}`,
      "HEAD 1111111111111111111111111111111111111111",
      "branch refs/heads/main",
      "",
      `worktree ${wtDir}`,
      "HEAD 2222222222222222222222222222222222222222",
      "branch refs/heads/feat/a",
      "",
    ].join("\n");

    const parsed = parseWorktreeListPorcelain(sample, realMain);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]!.isMain).toBe(true);
    expect(parsed[0]!.branch).toBe("main");
    expect(parsed[1]!.isMain).toBe(false);
    expect(parsed[1]!.isOrbitManaged).toBe(true);
    expect(parsed[1]!.branch).toBe("feat/a");

    expect(sanitizeBranchName("feat/worker-1")).toBe("feat/worker-1");
    expect(() => sanitizeBranchName("feat..bad")).toThrow();
    expect(() => sanitizeBranchName("-bad")).toThrow();
  });

  it("creates, binds seats to, inspects diff inside, merges (including conflict 409 abort), and removes Git worktrees", async () => {
    const journalDir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-wt-journal-"));
    const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-wt-repo-"));
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-wt-outside-"));
    tempDirs.push(journalDir, repoDir, outsideDir);

    git(repoDir, "init", "-b", "main");
    git(repoDir, "config", "user.name", "Orbit Tester");
    git(repoDir, "config", "user.email", "tester@orbit.local");
    fs.writeFileSync(path.join(repoDir, "app.ts"), "export const v = 1;\n", "utf8");
    git(repoDir, "add", "-A");
    git(repoDir, "commit", "-m", "init");

    const instance = await bootServer({
      config: {
        server: { host: "127.0.0.1", port: 0, token: "wt-token" },
        harnesses: {},
        seats: [
          {
            seatId: "agent://codex/worker-1",
            harness: "codex",
            cwd: repoDir,
            role: "worker",
          },
        ],
        dispatcher: { globalConcurrency: 4, maxQueuePerSeat: 8 },
      },
      adaptersOverride: new Map([["codex", new FakeAdapter("codex")]]),
      journalDir,
      logger: false,
    });

    const devSession = instance.sessionStore.create({
      title: "Worktree Isolation Repo",
      workspace: repoDir,
    });
    const baseUrl = await instance.server.listen({ host: "127.0.0.1", port: 0 });
    const headers = {
      Authorization: "Bearer wt-token",
      "Content-Type": "application/json",
    };

    try {
      // 1. Create worktree & bind to worker-1
      const createRes = await fetch(`${baseUrl}/api/workspace/worktrees`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          sessionId: devSession.id,
          branch: "feat/worker-isolated",
          bindSeatId: "agent://codex/worker-1",
        }),
      });
      expect(createRes.status).toBe(201);
      const created: any = await createRes.json();
      const wtPath = created.worktree.path as string;
      expect(fs.existsSync(wtPath)).toBe(true);
      expect(created.worktree.seatId).toBe("agent://codex/worker-1");
      expect(instance.registry.get("agent://codex/worker-1")?.cwd).toBe(wtPath);

      // Main repo stays clean because .orbit-worktrees/ is added to .git/info/exclude
      const mainStatusRes = await fetch(
        `${baseUrl}/api/workspace/git/status?session=${encodeURIComponent(devSession.id)}`,
        { headers }
      );
      const mainStatus: any = await mainStatusRes.json();
      expect(mainStatus.files).toHaveLength(0);

      // 2. Edit inside worktree -> inspect git status & diff scoped to ?worktree=...
      fs.writeFileSync(path.join(wtPath, "app.ts"), "export const v = 2;\n", "utf8");

      const wtStatusRes = await fetch(
        `${baseUrl}/api/workspace/git/status?session=${encodeURIComponent(devSession.id)}&worktree=${encodeURIComponent(wtPath)}`,
        { headers }
      );
      const wtStatus: any = await wtStatusRes.json();
      expect(wtStatus.branch).toBe("feat/worker-isolated");
      expect(wtStatus.files.some((f: any) => f.path === "app.ts")).toBe(true);

      // Arbitrary worktree path outside repo must be rejected
      const badWtRes = await fetch(
        `${baseUrl}/api/workspace/git/status?session=${encodeURIComponent(devSession.id)}&worktree=${encodeURIComponent(outsideDir)}`,
        { headers }
      );
      expect(badWtRes.status).toBe(403);

      // List worktrees shows dirtyCount & seatId
      const listRes = await fetch(
        `${baseUrl}/api/workspace/worktrees?session=${encodeURIComponent(devSession.id)}`,
        { headers }
      );
      const listData: any = await listRes.json();
      const wtEntry = listData.worktrees.find((w: any) => w.path === wtPath);
      expect(wtEntry.dirtyCount).toBe(1);
      expect(wtEntry.seatId).toBe("agent://codex/worker-1");

      // Commit inside worktree via HTTP route with worktree param
      const commitRes = await fetch(`${baseUrl}/api/workspace/git/commit`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          sessionId: devSession.id,
          worktree: wtPath,
          message: "feat: bump v to 2",
          stageAll: true,
        }),
      });
      expect(commitRes.status).toBe(200);

      // 3. Merge worktree back to main with cleanup: true
      const mergeRes = await fetch(`${baseUrl}/api/workspace/worktrees/merge`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          sessionId: devSession.id,
          worktreePath: wtPath,
          strategy: "merge",
          cleanup: true,
        }),
      });
      expect(mergeRes.status).toBe(200);
      const mergeData: any = await mergeRes.json();
      expect(mergeData.sourceBranch).toBe("feat/worker-isolated");
      expect(fs.readFileSync(path.join(repoDir, "app.ts"), "utf8")).toContain("v = 2");
      expect(fs.existsSync(wtPath)).toBe(false);

      // 4. Conflict scenario returns 409 and aborts cleanly
      const conflictWtRes = await fetch(`${baseUrl}/api/workspace/worktrees`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          sessionId: devSession.id,
          branch: "feat/conflict-branch",
        }),
      });
      const conflictWt: any = await conflictWtRes.json();
      const cPath = conflictWt.worktree.path as string;
      fs.writeFileSync(path.join(cPath, "app.ts"), "export const v = 999;\n", "utf8");
      git(cPath, "add", "-A");
      git(cPath, "commit", "-m", "wt change");

      fs.writeFileSync(path.join(repoDir, "app.ts"), "export const v = 333;\n", "utf8");
      git(repoDir, "add", "-A");
      git(repoDir, "commit", "-m", "main divergent change");

      const conflictMergeRes = await fetch(`${baseUrl}/api/workspace/worktrees/merge`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          sessionId: devSession.id,
          worktreePath: cPath,
          strategy: "merge",
          cleanup: false,
        }),
      });
      expect(conflictMergeRes.status).toBe(409);
      const conflictBody: any = await conflictMergeRes.json();
      expect(conflictBody.conflicts).toContain("app.ts");
      // Main repo remains clean after merge --abort
      expect(git(repoDir, "status", "--porcelain=v1").trim()).toBe("");
    } finally {
      await instance.shutdown();
    }
  });

  it("streams interactive PTY sessions over WebSocket (/ws/pty) and executes PtyAdapter seats end-to-end", async () => {
    const journalDir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-pty-srv-j-"));
    const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-pty-srv-w-"));
    tempDirs.push(journalDir, wsDir);

    const ptyCliScript = [
      "const prompt = process.argv[1] || '';",
      "console.log('PTY_AGENT_REPLY:' + prompt.slice(0, 40));",
    ].join(" ");

    const instance = await bootServer({
      config: {
        server: { host: "127.0.0.1", port: 0, token: "pty-srv-token" },
        harnesses: {
          pty: {
            command: process.execPath,
            args: ["-e", ptyCliScript, "{prompt}"],
            transport: "pty",
            ptyMode: "one-shot",
          },
        },
        seats: [
          {
            seatId: "agent://pty/lead",
            harness: "pty",
            cwd: wsDir,
            role: "lead",
            label: "pty-lead",
          },
        ],
        dispatcher: { globalConcurrency: 4, maxQueuePerSeat: 8 },
      },
      journalDir,
      logger: false,
    });

    const devSession = instance.sessionStore.create({
      title: "PTY Session",
      workspace: wsDir,
    });
    const baseUrl = await instance.server.listen({ host: "127.0.0.1", port: 0 });
    const wsBase = baseUrl.replace(/^http/, "ws");
    const headers = {
      Authorization: "Bearer pty-srv-token",
      "Content-Type": "application/json",
    };

    try {
      // 1. Standalone interactive PTY session + /ws/pty WebSocket passthrough
      const createPtyRes = await fetch(`${baseUrl}/api/workspace/pty/sessions`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          sessionId: devSession.id,
          command: process.execPath,
          args: [
            "-e",
            "process.stdin.on('data', d => { const t = d.toString().trim(); if (t === 'exit') process.exit(0); console.log('WS_ECHO:' + t); }); console.log('PTY_BOOT_READY');",
          ],
          title: "node-repl",
        }),
      });
      expect(createPtyRes.status).toBe(201);
      const ptyBody: any = await createPtyRes.json();
      const ptyId = ptyBody.session.id as string;

      const listPtyRes = await fetch(`${baseUrl}/api/workspace/pty/sessions`, { headers });
      const listPtyData: any = await listPtyRes.json();
      expect(listPtyData.sessions.some((s: any) => s.id === ptyId)).toBe(true);
      expect(listPtyData.sessions.some((s: any) => s.id === "seat:agent://pty/lead")).toBe(true);
      expect(Array.isArray(listPtyData.cliPresets)).toBe(true);
      expect(listPtyData.cliPresets.some((p: any) => p.command === "gemini")).toBe(true);

      // Missing command is rejected cleanly with 400 COMMAND_NOT_FOUND without spawning dead tab
      const badPtyRes = await fetch(`${baseUrl}/api/workspace/pty/sessions`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          sessionId: devSession.id,
          command: "nonexistent_orbit_cli_xyz",
        }),
      });
      expect(badPtyRes.status).toBe(400);
      const badPtyData: any = await badPtyRes.json();
      expect(badPtyData.code).toBe("COMMAND_NOT_FOUND");
      expect(badPtyData.command).toBe("nonexistent_orbit_cli_xyz");

      const geminiPreset = listPtyData.cliPresets.find((p: any) => p.command === "gemini");
      if (geminiPreset && !geminiPreset.installed) {
        const missingGeminiRes = await fetch(`${baseUrl}/api/workspace/pty/sessions`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            sessionId: devSession.id,
            command: "gemini",
          }),
        });
        expect(missingGeminiRes.status).toBe(400);
        const missingGeminiData: any = await missingGeminiRes.json();
        expect(missingGeminiData.code).toBe("COMMAND_NOT_FOUND");
        expect(missingGeminiData.installCommand).toContain("@google/gemini-cli");
      }

      const ws = new WebSocket(`${wsBase}/ws/pty?t=pty-srv-token&id=${encodeURIComponent(ptyId)}`);
      const received: string[] = [];
      let readySeen = false;

      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("PTY WS timed out")), 5000);
        ws.on("message", (buf) => {
          const msg = JSON.parse(buf.toString("utf8"));
          if (msg.type === "ready") {
            readySeen = true;
            ws.send(JSON.stringify({ type: "resize", cols: 110, rows: 32 }));
            ws.send(JSON.stringify({ type: "input", data: "ORBIT_PTY_OK\r" }));
          } else if (msg.type === "scrollback" || msg.type === "output") {
            received.push(msg.data);
            if (received.join("").includes("WS_ECHO:ORBIT_PTY_OK")) {
              clearTimeout(timer);
              resolve();
            }
          }
        });
        ws.on("error", (err) => {
          clearTimeout(timer);
          reject(err);
        });
      });

      expect(readySeen).toBe(true);
      expect(received.join("")).toContain("WS_ECHO:ORBIT_PTY_OK");
      ws.close();

      const delPtyRes = await fetch(
        `${baseUrl}/api/workspace/pty/sessions/${encodeURIComponent(ptyId)}`,
        { method: "DELETE", headers: { Authorization: "Bearer pty-srv-token" } }
      );
      expect(delPtyRes.status).toBe(200);

      // 2. End-to-end PtyAdapter seat execution via /api/send
      const sendRes = await fetch(`${baseUrl}/api/send?t=pty-srv-token`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          text: "hello from pty test",
          sessionId: devSession.id,
        }),
      });
      expect(sendRes.status).toBe(202);

      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Timed out waiting for PtyAdapter reply")), 6000);
        const poll = setInterval(() => {
          const proj = instance.getProjection(devSession.id);
          const hasReply = proj.messages.some(
            (m) => m.channel === "assistant" && m.text.includes("PTY_AGENT_REPLY:")
          );
          if (hasReply) {
            clearInterval(poll);
            clearTimeout(timer);
            resolve();
          }
        }, 50);
      });
    } finally {
      await instance.shutdown();
    }
  });
});
