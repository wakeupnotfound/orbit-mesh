import { describe, it, expect, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { FakeAdapter } from "@orbit/adapter-sdk";
import { bootServer } from "../src/boot.js";
import {
  parsePorcelainStatus,
  parseUnifiedDiff,
} from "../src/workspace-git.js";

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

describe("Developer Workbench Server APIs (Git Diff, File Explorer, Runner)", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("parses porcelain status (branch, unborn, ahead/behind, renames, UTF-8) and unified diffs accurately", () => {
    const statusOut = [
      "## feat/dev-workbench...origin/feat/dev-workbench [ahead 2, behind 1]",
      " M src/app.ts",
      "A  src/new-file.ts",
      "R  src/old-name.ts -> src/new-name.ts",
      "?? notes/中文测试.md",
    ].join("\n");

    const parsedStatus = parsePorcelainStatus(statusOut);
    expect(parsedStatus.branch).toBe("feat/dev-workbench");
    expect(parsedStatus.upstream).toBe("origin/feat/dev-workbench");
    expect(parsedStatus.ahead).toBe(2);
    expect(parsedStatus.behind).toBe(1);
    expect(parsedStatus.files).toEqual([
      { path: "src/app.ts", status: "modified", staged: false, unstaged: true },
      { path: "src/new-file.ts", status: "added", staged: true, unstaged: false },
      {
        path: "src/new-name.ts",
        oldPath: "src/old-name.ts",
        status: "renamed",
        staged: true,
        unstaged: false,
      },
      { path: "notes/中文测试.md", status: "untracked", staged: false, unstaged: true },
    ]);

    const unbornStatus = parsePorcelainStatus("## No commits yet on main\n?? README.md\n");
    expect(unbornStatus.branch).toBe("main");
    expect(unbornStatus.files).toHaveLength(1);

    const rawDiff = [
      "diff --git a/src/math.ts b/src/math.ts",
      "index 1111111..2222222 100644",
      "--- a/src/math.ts",
      "+++ b/src/math.ts",
      "@@ -10,4 +10,5 @@ export function add(a: number, b: number) {",
      "   const base = a;",
      "-  return base - b;",
      "+  // fix addition",
      "+  return base + b;",
      " }",
      "\\ No newline at end of file",
    ].join("\n");

    const parsedDiff = parseUnifiedDiff(rawDiff);
    expect(parsedDiff.additions).toBe(2);
    expect(parsedDiff.deletions).toBe(1);
    expect(parsedDiff.hunks).toHaveLength(1);
    expect(parsedDiff.hunks[0]!.lines).toEqual([
      { type: "context", content: "  const base = a;", oldLine: 10, newLine: 10 },
      { type: "del", content: "  return base - b;", oldLine: 11, newLine: null },
      { type: "add", content: "  // fix addition", oldLine: null, newLine: 11 },
      { type: "add", content: "  return base + b;", oldLine: null, newLine: 12 },
      { type: "context", content: "}", oldLine: 12, newLine: 13 },
      { type: "meta", content: "\\ No newline at end of file", oldLine: null, newLine: null },
    ]);
  });

  it("supports authenticated Git status/diff/stage/discard/commit/log, file tree/read with traversal protection, and script runner with secret redaction", async () => {
    const journalDir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-dev-journal-"));
    const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-dev-repo-"));
    const outsideFile = path.join(os.tmpdir(), `orbit-outside-${Date.now()}.txt`);
    fs.writeFileSync(outsideFile, "TOP_SECRET_OUTSIDE_CONTENT", "utf8");
    tempDirs.push(journalDir, repoDir, outsideFile);

    // Initialize real git repository
    git(repoDir, "init", "-b", "main");
    git(repoDir, "config", "user.name", "Orbit Tester");
    git(repoDir, "config", "user.email", "tester@orbit.local");

    fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(repoDir, "package.json"),
      JSON.stringify(
        {
          name: "sample-repo",
          scripts: {
            test: "node -e \"console.log('tests ok')\"",
            failcheck: "node -e \"console.error('boom'); process.exit(2)\"",
          },
        },
        null,
        2
      ),
      "utf8"
    );
    fs.writeFileSync(
      path.join(repoDir, "src", "index.ts"),
      "export const alpha = 1;\nexport const beta = 2;\n",
      "utf8"
    );
    git(repoDir, "add", "-A");
    git(repoDir, "commit", "-m", "chore: initial commit");

    // Mutate tracked file, add untracked text & binary files, plus escaping symlink
    fs.writeFileSync(
      path.join(repoDir, "src", "index.ts"),
      "export const alpha = 1;\nexport const beta = 42;\nexport const gamma = 3;\n",
      "utf8"
    );
    fs.writeFileSync(
      path.join(repoDir, "src", "notes.ts"),
      "export const note = 'hello';\n",
      "utf8"
    );
    fs.writeFileSync(
      path.join(repoDir, "blob.bin"),
      Buffer.from([0x00, 0x01, 0x02, 0xff])
    );
    fs.symlinkSync(outsideFile, path.join(repoDir, "escape-link.txt"));

    const secretValue = "sk-orbit-supersecret-9988776655";
    const instance = await bootServer({
      config: {
        server: { host: "127.0.0.1", port: 0, token: "dev-wb-token" },
        harnesses: {
          codex: {
            command: "codex",
            args: [],
            env: { OPENAI_API_KEY: secretValue },
          },
        },
        seats: [
          {
            seatId: "agent://codex/lead",
            harness: "codex",
            cwd: repoDir,
            role: "lead",
          },
        ],
        dispatcher: { globalConcurrency: 4, maxQueuePerSeat: 8 },
      },
      adaptersOverride: new Map([["codex", new FakeAdapter("codex")]]),
      journalDir,
      logger: false,
    });
    const devSession = instance.sessionStore.create({
      title: "Dev Workbench Repo",
      workspace: repoDir,
    });

    const address = await instance.server.listen({ host: "127.0.0.1", port: 0 });
    const baseUrl = address;
    const authHeaders = {
      Authorization: "Bearer dev-wb-token",
      "Content-Type": "application/json",
    };

    try {
      // 1. Auth required
      const unauthRes = await fetch(`${baseUrl}/api/workspace/git/status`);
      expect(unauthRes.status).toBe(401);

      // 2. Git status (session-scoped, and also active session fallback)
      const statusRes = await fetch(
        `${baseUrl}/api/workspace/git/status?session=${encodeURIComponent(devSession.id)}`,
        { headers: authHeaders }
      );
      expect(statusRes.status).toBe(200);
      const statusData: any = await statusRes.json();
      expect(statusData.isGitRepo).toBe(true);
      expect(statusData.branch).toBe("main");
      expect(statusData.files.some((f: any) => f.path === "src/index.ts" && f.status === "modified")).toBe(true);
      expect(statusData.files.some((f: any) => f.path === "src/notes.ts" && f.status === "untracked")).toBe(true);

      // 3. Tracked & untracked file diffs
      const trackedDiffRes = await fetch(
        `${baseUrl}/api/workspace/git/diff?path=${encodeURIComponent("src/index.ts")}&scope=all`,
        { headers: authHeaders }
      );
      expect(trackedDiffRes.status).toBe(200);
      const trackedDiff: any = await trackedDiffRes.json();
      expect(trackedDiff.additions).toBe(2);
      expect(trackedDiff.deletions).toBe(1);
      expect(trackedDiff.hunks.length).toBeGreaterThan(0);

      const untrackedDiffRes = await fetch(
        `${baseUrl}/api/workspace/git/diff?path=${encodeURIComponent("src/notes.ts")}&scope=all`,
        { headers: authHeaders }
      );
      expect(untrackedDiffRes.status).toBe(200);
      const untrackedDiff: any = await untrackedDiffRes.json();
      expect(untrackedDiff.isUntracked).toBe(true);
      expect(untrackedDiff.hunks[0].lines[0].type).toBe("add");
      expect(untrackedDiff.hunks[0].lines[0].newLine).toBe(1);

      // 4. Stage + Unstage + Commit + Log
      const stageRes = await fetch(`${baseUrl}/api/workspace/git/stage`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ paths: ["src/index.ts"], action: "stage" }),
      });
      expect(stageRes.status).toBe(200);

      const stagedDiffRes = await fetch(
        `${baseUrl}/api/workspace/git/diff?path=${encodeURIComponent("src/index.ts")}&scope=staged`,
        { headers: authHeaders }
      );
      const stagedDiff: any = await stagedDiffRes.json();
      expect(stagedDiff.additions).toBe(2);

      const unstageRes = await fetch(`${baseUrl}/api/workspace/git/stage`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ paths: ["src/index.ts"], action: "unstage" }),
      });
      expect(unstageRes.status).toBe(200);

      // Discard untracked notes.ts (keep src/index.ts to commit)
      const discardRes = await fetch(`${baseUrl}/api/workspace/git/discard`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ paths: ["src/notes.ts"], includeUntracked: true }),
      });
      expect(discardRes.status).toBe(200);
      expect(fs.existsSync(path.join(repoDir, "src", "notes.ts"))).toBe(false);

      // Commit src/index.ts
      const commitRes = await fetch(`${baseUrl}/api/workspace/git/commit`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ message: "fix: update beta to 42", stageAll: true }),
      });
      expect(commitRes.status).toBe(200);
      const commitData: any = await commitRes.json();
      expect(commitData.ok).toBe(true);
      expect(commitData.commitSha.length).toBeGreaterThanOrEqual(7);

      const logRes = await fetch(`${baseUrl}/api/workspace/git/log?limit=5`, {
        headers: authHeaders,
      });
      const logData: any = await logRes.json();
      expect(logData.commits[0].subject).toBe("fix: update beta to 42");

      // 5. File explorer tree, search, read & security guards
      const treeRes = await fetch(`${baseUrl}/api/workspace/files/tree`, {
        headers: authHeaders,
      });
      const treeData: any = await treeRes.json();
      expect(treeData.entries.some((e: any) => e.name === "src" && e.kind === "dir")).toBe(true);
      expect(treeData.entries.some((e: any) => e.name === "escape-link.txt")).toBe(false);

      const searchRes = await fetch(`${baseUrl}/api/workspace/files/tree?q=index.ts`, {
        headers: authHeaders,
      });
      const searchData: any = await searchRes.json();
      expect(searchData.entries.some((e: any) => e.path === "src/index.ts")).toBe(true);

      const readRes = await fetch(
        `${baseUrl}/api/workspace/files/read?path=${encodeURIComponent("src/index.ts")}`,
        { headers: authHeaders }
      );
      expect(readRes.status).toBe(200);
      const readData: any = await readRes.json();
      expect(readData.language).toBe("typescript");
      expect(readData.content).toContain("beta = 42");

      const binRes = await fetch(
        `${baseUrl}/api/workspace/files/read?path=blob.bin`,
        { headers: authHeaders }
      );
      const binData: any = await binRes.json();
      expect(binData.isBinary).toBe(true);

      const traversalRes = await fetch(
        `${baseUrl}/api/workspace/files/read?path=${encodeURIComponent("../outside.txt")}`,
        { headers: authHeaders }
      );
      expect(traversalRes.status).toBe(403);

      const symlinkRes = await fetch(
        `${baseUrl}/api/workspace/files/read?path=escape-link.txt`,
        { headers: authHeaders }
      );
      expect(symlinkRes.status).toBe(403);

      // 6. Script detection & command execution with secret redaction
      const scriptsRes = await fetch(`${baseUrl}/api/workspace/scripts`, {
        headers: authHeaders,
      });
      const scriptsData: any = await scriptsRes.json();
      expect(scriptsData.scripts.some((s: any) => s.command === "npm run test")).toBe(true);

      const execOkRes = await fetch(`${baseUrl}/api/workspace/exec`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          command: `node -e "console.log('leak:' + '${secretValue}')"`,
        }),
      });
      expect(execOkRes.status).toBe(200);
      const execOkData: any = await execOkRes.json();
      expect(execOkData.ok).toBe(true);
      expect(execOkData.stdout).not.toContain(secretValue);
      expect(execOkData.stdout).toContain("[REDACTED]");

      const execFailRes = await fetch(`${baseUrl}/api/workspace/exec`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ command: "npm run failcheck" }),
      });
      expect(execFailRes.status).toBe(200);
      const execFailData: any = await execFailRes.json();
      expect(execFailData.ok).toBe(false);
      expect(execFailData.exitCode).toBe(2);
      expect(execFailData.stderr).toContain("boom");
    } finally {
      await instance.shutdown();
    }
  });
});
