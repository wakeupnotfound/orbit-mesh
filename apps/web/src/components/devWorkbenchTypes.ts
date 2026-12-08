export type GitFileStatus =
  | "modified"
  | "added"
  | "deleted"
  | "renamed"
  | "untracked"
  | "conflicted";

export interface GitChangedFile {
  path: string;
  oldPath?: string;
  status: GitFileStatus;
  staged: boolean;
  unstaged: boolean;
  additions: number;
  deletions: number;
}

export interface GitStatusResult {
  isGitRepo: boolean;
  workspace: string;
  repoRoot?: string;
  branch?: string;
  upstream?: string;
  ahead: number;
  behind: number;
  headSha?: string;
  headSubject?: string;
  files: GitChangedFile[];
  stats: {
    additions: number;
    deletions: number;
    stagedCount: number;
    unstagedCount: number;
    untrackedCount: number;
  };
}

export interface DiffLine {
  type: "context" | "add" | "del" | "meta";
  content: string;
  oldLine: number | null;
  newLine: number | null;
}

export interface DiffHunk {
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
}

export interface GitFileDiffResult {
  path: string;
  scope: "unstaged" | "staged" | "all";
  isBinary: boolean;
  truncated: boolean;
  rawDiff: string;
  hunks: DiffHunk[];
  additions: number;
  deletions: number;
  isUntracked?: boolean;
}

export interface GitCommitSummary {
  sha: string;
  shortSha: string;
  author: string;
  relativeDate: string;
  subject: string;
}

export interface WorkspaceFileEntry {
  name: string;
  path: string;
  kind: "dir" | "file";
  size?: number;
}

export interface WorkspaceFileReadResult {
  path: string;
  size: number;
  lineCount: number;
  language: string;
  content: string;
  truncated: boolean;
  isBinary: boolean;
}

export interface WorkspaceScriptPreset {
  id: string;
  label: string;
  command: string;
  source: "npm" | "cargo" | "python" | "make";
}

export interface WorkspaceExecResult {
  ok: boolean;
  command: string;
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  durationMs: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
}

export type DevWorkbenchTab = "diff" | "worktrees" | "files" | "terminal" | "run" | "logs";

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogEntry {
  id: number;
  ts: string;
  level: LogLevel;
  category: string;
  message: string;
  source?: string;
  sessionId?: string;
  meta?: Record<string, unknown>;
}

export interface LogStats {
  debug: number;
  info: number;
  warn: number;
  error: number;
  total: number;
}

export interface LogQueryResponse {
  entries: LogEntry[];
  total: number;
  nextId: number;
  stats: LogStats;
  filePath: string;
  fileSizeBytes: number;
  minLevel: LogLevel;
}

export interface GitWorktreeInfo {
  path: string;
  head: string;
  branch?: string;
  detached: boolean;
  isMain: boolean;
  isOrbitManaged: boolean;
  locked?: boolean;
  prunable?: boolean;
  seatId?: string;
  dirtyCount?: number;
}

export interface WorktreeMergeResult {
  ok: true;
  sourceBranch: string;
  targetBranch: string;
  strategy: "merge" | "squash";
  summary: string;
  commitSha?: string;
}

export interface PtySessionMeta {
  id: string;
  title: string;
  command: string;
  cwd: string;
  mode: "pty" | "pipe";
  alive: boolean;
  cols: number;
  rows: number;
  createdAt: string;
  kind: "shell" | "seat";
  seatId?: string;
  exitCode?: number | null;
}

export interface DiffReviewComment {
  id: string;
  path: string;
  line: number;
  side: "new" | "old";
  lineContent: string;
  comment: string;
  createdAt: number;
}

export interface SplitDiffRow {
  left: DiffLine | null;
  right: DiffLine | null;
}

/**
 * Pairs contiguous deletion/addition runs within a diff hunk for side-by-side rendering.
 */
export function buildSplitDiffRows(hunk: DiffHunk): SplitDiffRow[] {
  const rows: SplitDiffRow[] = [];
  const lines = hunk.lines;
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    if (line.type === "context" || line.type === "meta") {
      rows.push({ left: line, right: line });
      i += 1;
      continue;
    }

    const dels: DiffLine[] = [];
    while (i < lines.length && lines[i]!.type === "del") {
      dels.push(lines[i]!);
      i += 1;
    }

    const adds: DiffLine[] = [];
    while (i < lines.length && lines[i]!.type === "add") {
      adds.push(lines[i]!);
      i += 1;
    }

    const pairCount = Math.max(dels.length, adds.length);
    for (let k = 0; k < pairCount; k++) {
      rows.push({
        left: dels[k] ?? null,
        right: adds[k] ?? null,
      });
    }
  }

  return rows;
}

/**
 * Formats queued line-level diff review comments grouped by file into an actionable prompt for an Agent.
 */
export function formatReviewCommentsForAgent(
  comments: DiffReviewComment[],
  targetMention?: string
): string {
  if (comments.length === 0) return "";

  const byFile = new Map<string, DiffReviewComment[]>();
  for (const item of comments) {
    const list = byFile.get(item.path) ?? [];
    list.push(item);
    byFile.set(item.path, list);
  }

  const lines: string[] = [];
  const prefix = targetMention?.trim() ? `${targetMention.trim()} ` : "";
  lines.push(
    `${prefix}请根据以下基于 Git Diff 的代码审查批注进行修改与核对（共 ${comments.length} 条）：`
  );

  for (const [filePath, items] of byFile.entries()) {
    const sorted = [...items].sort((a, b) => a.line - b.line);
    lines.push("");
    lines.push(`### ${filePath}`);
    for (const c of sorted) {
      const sideLabel = c.side === "old" ? "旧行" : "新行";
      const preview = c.lineContent.trim().slice(0, 140);
      lines.push(`- **${filePath}:L${c.line}** (${sideLabel})`);
      if (preview) {
        lines.push(`  \`${preview.replace(/`/g, "'")}\``);
      }
      lines.push(`  意见：${c.comment.trim()}`);
    }
  }

  return lines.join("\n");
}

/**
 * Formats a workspace file path (and optional line range + code snippet) for injecting into chat.
 */
export function formatFileReferenceForAgent(
  relPath: string,
  startLine?: number,
  endLine?: number,
  snippet?: string
): string {
  const loc =
    startLine !== undefined
      ? endLine !== undefined && endLine !== startLine
        ? `${relPath}:L${Math.min(startLine, endLine)}-L${Math.max(startLine, endLine)}`
        : `${relPath}:L${startLine}`
      : relPath;

  if (!snippet || !snippet.trim()) {
    return `\`${loc}\``;
  }

  const trimmedSnippet = snippet.length > 2400 ? `${snippet.slice(0, 2400)}\n...` : snippet;
  return `\`${loc}\`\n\`\`\`\n${trimmedSnippet}\n\`\`\``;
}

/**
 * Formats a workspace command execution result into a concise debugging prompt for an Agent.
 */
export function formatCommandFailureForAgent(
  result: WorkspaceExecResult,
  targetMention?: string
): string {
  const prefix = targetMention?.trim() ? `${targetMention.trim()} ` : "";
  const statusDesc = result.timedOut
    ? "执行超时"
    : `退出码 ${result.exitCode ?? "unknown"}`;

  const rawCombined = [result.stderr.trim(), result.stdout.trim()]
    .filter(Boolean)
    .join("\n--- stdout ---\n");
  const cappedOutput =
    rawCombined.length > 3500
      ? `...(已截断前部输出)\n${rawCombined.slice(-3500)}`
      : rawCombined || "(无标准输出)";

  return [
    `${prefix}我在工作区运行命令 \`${result.command}\` 失败（${statusDesc}，耗时 ${result.durationMs}ms），请帮我定位原因并修复：`,
    "```text",
    cappedOutput,
    "```",
  ].join("\n");
}

// Standalone / Qoder Sites interactive demo fixtures
export const STANDALONE_DEMO_GIT_STATUS: GitStatusResult = {
  isGitRepo: true,
  workspace: "~/studyhack-baseline",
  repoRoot: "~/studyhack-baseline",
  branch: "feat/rag-citation-guard",
  upstream: "origin/feat/rag-citation-guard",
  ahead: 1,
  behind: 0,
  headSha: "8a4f21c",
  headSubject: "feat: add citation verifier pipeline",
  files: [
    {
      path: "src/rag/verifier.ts",
      status: "modified",
      staged: true,
      unstaged: true,
      additions: 14,
      deletions: 4,
    },
    {
      path: "tests/verifier.test.ts",
      status: "untracked",
      staged: false,
      unstaged: true,
      additions: 18,
      deletions: 0,
    },
  ],
  stats: {
    additions: 32,
    deletions: 4,
    stagedCount: 1,
    unstagedCount: 1,
    untrackedCount: 1,
  },
};

export const STANDALONE_DEMO_DIFFS: Record<string, GitFileDiffResult> = {
  "src/rag/verifier.ts": {
    path: "src/rag/verifier.ts",
    scope: "all",
    isBinary: false,
    truncated: false,
    rawDiff: "",
    additions: 14,
    deletions: 4,
    hunks: [
      {
        header: "@@ -12,10 +12,20 @@ export function verifyCitations(",
        oldStart: 12,
        oldLines: 10,
        newStart: 12,
        newLines: 20,
        lines: [
          { type: "context", content: "export function verifyCitations(claims: Claim[], sources: SourceDoc[]): VerifyReport {", oldLine: 12, newLine: 12 },
          { type: "del", content: "  const missing = claims.filter((c) => !c.citationId);", oldLine: 13, newLine: null },
          { type: "del", content: "  return { passed: missing.length === 0, missing };", oldLine: 14, newLine: null },
          { type: "add", content: "  const sourceMap = new Map(sources.map((s) => [s.id, s]));", oldLine: null, newLine: 13 },
          { type: "add", content: "  const invalid = claims.filter((c) => {", oldLine: null, newLine: 14 },
          { type: "add", content: "    if (!c.citationId) return true;", oldLine: null, newLine: 15 },
          { type: "add", content: "    const doc = sourceMap.get(c.citationId);", oldLine: null, newLine: 16 },
          { type: "add", content: "    return !doc || doc.retracted;", oldLine: null, newLine: 17 },
          { type: "add", content: "  });", oldLine: null, newLine: 18 },
          { type: "add", content: "  return { passed: invalid.length === 0, missing: invalid, checkedAt: Date.now() };", oldLine: null, newLine: 19 },
          { type: "context", content: "}", oldLine: 15, newLine: 20 },
        ],
      },
    ],
  },
  "tests/verifier.test.ts": {
    path: "tests/verifier.test.ts",
    scope: "all",
    isBinary: false,
    truncated: false,
    rawDiff: "",
    additions: 18,
    deletions: 0,
    isUntracked: true,
    hunks: [
      {
        header: "@@ -0,0 +1,9 @@ (new file)",
        oldStart: 0,
        oldLines: 0,
        newStart: 1,
        newLines: 9,
        lines: [
          { type: "add", content: 'import { describe, expect, it } from "vitest";', oldLine: null, newLine: 1 },
          { type: "add", content: 'import { verifyCitations } from "../src/rag/verifier.js";', oldLine: null, newLine: 2 },
          { type: "add", content: "", oldLine: null, newLine: 3 },
          { type: "add", content: 'describe("verifyCitations", () => {', oldLine: null, newLine: 4 },
          { type: "add", content: '  it("rejects retracted citations", () => {', oldLine: null, newLine: 5 },
          { type: "add", content: '    const res = verifyCitations([{ id: "c1", citationId: "s1" }], [{ id: "s1", retracted: true }]);', oldLine: null, newLine: 6 },
          { type: "add", content: "    expect(res.passed).toBe(false);", oldLine: null, newLine: 7 },
          { type: "add", content: "  });", oldLine: null, newLine: 8 },
          { type: "add", content: "});", oldLine: null, newLine: 9 },
        ],
      },
    ],
  },
};

export const STANDALONE_DEMO_FILES: Record<string, WorkspaceFileEntry[]> = {
  "": [
    { name: "src", path: "src", kind: "dir" },
    { name: "tests", path: "tests", kind: "dir" },
    { name: "package.json", path: "package.json", kind: "file", size: 412 },
  ],
  src: [{ name: "rag", path: "src/rag", kind: "dir" }],
  "src/rag": [{ name: "verifier.ts", path: "src/rag/verifier.ts", kind: "file", size: 580 }],
  tests: [{ name: "verifier.test.ts", path: "tests/verifier.test.ts", kind: "file", size: 320 }],
};

export const STANDALONE_DEMO_FILE_CONTENTS: Record<string, WorkspaceFileReadResult> = {
  "package.json": {
    path: "package.json",
    size: 412,
    lineCount: 11,
    language: "json",
    truncated: false,
    isBinary: false,
    content: `{
  "name": "studyhack-baseline",
  "version": "0.1.0",
  "type": "module",
  "scripts": {
    "test": "vitest run",
    "typecheck": "tsc --noEmit",
    "build": "tsc"
  }
}`,
  },
  "src/rag/verifier.ts": {
    path: "src/rag/verifier.ts",
    size: 580,
    lineCount: 20,
    language: "typescript",
    truncated: false,
    isBinary: false,
    content: `export interface Claim {
  id: string;
  citationId?: string;
}

export interface SourceDoc {
  id: string;
  retracted?: boolean;
}

export function verifyCitations(claims: Claim[], sources: SourceDoc[]) {
  const sourceMap = new Map(sources.map((s) => [s.id, s]));
  const invalid = claims.filter((c) => {
    if (!c.citationId) return true;
    const doc = sourceMap.get(c.citationId);
    return !doc || doc.retracted;
  });
  return { passed: invalid.length === 0, missing: invalid, checkedAt: Date.now() };
}`,
  },
  "tests/verifier.test.ts": {
    path: "tests/verifier.test.ts",
    size: 320,
    lineCount: 9,
    language: "typescript",
    truncated: false,
    isBinary: false,
    content: `import { describe, expect, it } from "vitest";
import { verifyCitations } from "../src/rag/verifier.js";

describe("verifyCitations", () => {
  it("rejects retracted citations", () => {
    const res = verifyCitations([{ id: "c1", citationId: "s1" }], [{ id: "s1", retracted: true }]);
    expect(res.passed).toBe(false);
  });
});`,
  },
};

export const STANDALONE_DEMO_SCRIPTS: WorkspaceScriptPreset[] = [
  { id: "npm:test", label: "npm run test", command: "npm run test", source: "npm" },
  { id: "npm:typecheck", label: "npm run typecheck", command: "npm run typecheck", source: "npm" },
  { id: "npm:build", label: "npm run build", command: "npm run build", source: "npm" },
];

export const STANDALONE_DEMO_WORKTREES: GitWorktreeInfo[] = [
  {
    path: "~/studyhack-baseline",
    head: "8a4f21c",
    branch: "main",
    detached: false,
    isMain: true,
    isOrbitManaged: false,
    dirtyCount: 0,
  },
  {
    path: "~/studyhack-baseline/.orbit-worktrees/feat-rag-citation-guard",
    head: "9b12e04",
    branch: "feat/rag-citation-guard",
    detached: false,
    isMain: false,
    isOrbitManaged: true,
    seatId: "agent://codex/worker-1",
    dirtyCount: 2,
  },
];

export const STANDALONE_DEMO_LOGS: LogEntry[] = [
  {
    id: 1,
    ts: "2026-12-08T07:20:01.102Z",
    level: "info",
    category: "server",
    source: "boot",
    message: "Orbit Mesh ready on 127.0.0.1:53292",
    meta: { port: 53292, availableHarnesses: ["claude-code", "codex"] },
  },
  {
    id: 2,
    ts: "2026-12-08T07:20:02.410Z",
    level: "info",
    category: "harness",
    source: "claude-code",
    message: "Seat created and registered: agent://claude-code/lead",
    meta: { role: "lead", model: "claude-sonnet-5-5" },
  },
  {
    id: 3,
    ts: "2026-12-08T07:20:05.840Z",
    level: "debug",
    category: "http",
    source: "fastify",
    message: "GET /api/workspace/git/status -> 200 (14ms)",
    meta: { method: "GET", statusCode: 200, durationMs: 14 },
  },
  {
    id: 4,
    ts: "2026-12-08T07:20:10.015Z",
    level: "info",
    category: "agent",
    source: "tsk_demo_1",
    message: "Run started (run_demo_1)",
    meta: { seatId: "agent://claude-code/lead" },
  },
  {
    id: 5,
    ts: "2026-12-08T07:20:14.290Z",
    level: "warn",
    category: "pty",
    source: "gemini",
    message: '未在本机 PATH 中找到命令 "gemini"（安装命令：npm install -g @google/gemini-cli）',
    meta: { harnessId: "gemini" },
  },
  {
    id: 6,
    ts: "2026-12-08T07:20:18.900Z",
    level: "error",
    category: "workspace",
    source: "verifier.test.ts",
    message: "AssertionError: citation s2 must not be marked retracted",
    meta: { exitCode: 1, durationMs: 412 },
  },
];
