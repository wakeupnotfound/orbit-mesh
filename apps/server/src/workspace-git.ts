import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const GIT_MAX_BUFFER = 8 * 1024 * 1024;
const MAX_DIFF_BYTES = 300 * 1024;
const MAX_UNTRACKED_PREVIEW_BYTES = 200 * 1024;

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

export class WorkspacePathError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "WorkspacePathError";
    this.statusCode = statusCode;
  }
}

function isInsideRoot(realRoot: string, realTarget: string): boolean {
  const rel = path.relative(realRoot, realTarget);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function resolveNearestExistingRealPath(targetPath: string): string {
  const segments: string[] = [];
  let cursor = path.resolve(targetPath);
  while (!fs.existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      throw new WorkspacePathError("Path root does not exist", 400);
    }
    segments.unshift(path.basename(cursor));
    cursor = parent;
  }
  const realBase = fs.realpathSync(cursor);
  return segments.length > 0 ? path.join(realBase, ...segments) : realBase;
}

/**
 * Resolves a relative path strictly inside `rootDir`, canonicalizing via realpathSync
 * to prevent both `..` traversal and symlink escapes (and handling macOS /var -> /private/var).
 */
export function resolveSafeWorkspacePath(
  rootDir: string,
  relPath: string,
  opts?: { mustExist?: boolean; allowRoot?: boolean }
): string {
  if (typeof relPath !== "string") {
    throw new WorkspacePathError("Path must be a string", 400);
  }
  if (relPath.includes("\0")) {
    throw new WorkspacePathError("Invalid path: NUL byte", 400);
  }
  const trimmed = relPath.trim();
  if (!trimmed) {
    if (opts?.allowRoot) {
      return fs.realpathSync(path.resolve(rootDir));
    }
    throw new WorkspacePathError("Path is required", 400);
  }
  if (path.isAbsolute(trimmed)) {
    throw new WorkspacePathError("Absolute paths are not allowed", 400);
  }

  const resolvedRoot = path.resolve(rootDir);
  if (!fs.existsSync(resolvedRoot)) {
    throw new WorkspacePathError("Workspace directory does not exist", 404);
  }
  const realRoot = fs.realpathSync(resolvedRoot);
  const candidate = path.resolve(realRoot, trimmed);
  if (!isInsideRoot(realRoot, candidate)) {
    throw new WorkspacePathError("Path escapes workspace root", 403);
  }

  if (opts?.mustExist) {
    if (!fs.existsSync(candidate)) {
      throw new WorkspacePathError(`Path not found: ${trimmed}`, 404);
    }
    const realTarget = fs.realpathSync(candidate);
    if (!isInsideRoot(realRoot, realTarget)) {
      throw new WorkspacePathError("Symlink escapes workspace root", 403);
    }
    return realTarget;
  }

  const realTarget = resolveNearestExistingRealPath(candidate);
  if (!isInsideRoot(realRoot, realTarget)) {
    throw new WorkspacePathError("Symlink escapes workspace root", 403);
  }
  return realTarget;
}

function toPosixRelPath(realRoot: string, safeAbsPath: string): string {
  const rel = path.relative(realRoot, safeAbsPath);
  return rel.split(path.sep).join("/");
}

async function runGit(
  cwd: string,
  args: string[]
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  try {
    const res = await execFileAsync("git", args, {
      cwd,
      maxBuffer: GIT_MAX_BUFFER,
      env: {
        ...process.env,
        GIT_PAGER: "cat",
        GIT_TERMINAL_PROMPT: "0",
        LC_ALL: "C",
      },
    });
    return { stdout: res.stdout ?? "", stderr: res.stderr ?? "", exitCode: 0 };
  } catch (err: any) {
    if (typeof err?.code === "number") {
      return {
        stdout: typeof err.stdout === "string" ? err.stdout : "",
        stderr: typeof err.stderr === "string" ? err.stderr : err.message || "",
        exitCode: err.code,
      };
    }
    throw err;
  }
}

export interface ParsedPorcelainResult {
  branch?: string;
  upstream?: string;
  ahead: number;
  behind: number;
  files: Omit<GitChangedFile, "additions" | "deletions">[];
}

function mapPorcelainStatus(x: string, y: string): {
  status: GitFileStatus;
  staged: boolean;
  unstaged: boolean;
} {
  if (x === "?" && y === "?") {
    return { status: "untracked", staged: false, unstaged: true };
  }
  if (
    x === "U" ||
    y === "U" ||
    (x === "A" && y === "A") ||
    (x === "D" && y === "D")
  ) {
    return { status: "conflicted", staged: false, unstaged: true };
  }

  const staged = x !== " " && x !== "?";
  const unstaged = y !== " " && y !== "?";

  let status: GitFileStatus = "modified";
  if (x === "R" || y === "R") {
    status = "renamed";
  } else if (x === "A" || y === "A") {
    status = "added";
  } else if (x === "D" || y === "D") {
    status = "deleted";
  }

  return { status, staged, unstaged };
}

function parseBranchHeader(headerLine: string): {
  branch?: string;
  upstream?: string;
  ahead: number;
  behind: number;
} {
  const body = headerLine.replace(/^##\s*/, "").trim();
  let branch: string | undefined;
  let upstream: string | undefined;
  let ahead = 0;
  let behind = 0;

  if (body.startsWith("No commits yet on ")) {
    branch = body.slice("No commits yet on ".length).trim();
    return { branch, upstream, ahead, behind };
  }
  if (body.startsWith("HEAD (no branch)")) {
    return { branch: "HEAD (detached)", upstream, ahead, behind };
  }

  const bracketMatch = body.match(/\s+\[([^\]]+)\]$/);
  const branchPart = bracketMatch ? body.slice(0, bracketMatch.index) : body;
  if (bracketMatch?.[1]) {
    const aheadMatch = bracketMatch[1].match(/ahead\s+(\d+)/);
    const behindMatch = bracketMatch[1].match(/behind\s+(\d+)/);
    if (aheadMatch?.[1]) ahead = Number.parseInt(aheadMatch[1], 10) || 0;
    if (behindMatch?.[1]) behind = Number.parseInt(behindMatch[1], 10) || 0;
  }

  const dotsIdx = branchPart.indexOf("...");
  if (dotsIdx >= 0) {
    branch = branchPart.slice(0, dotsIdx).trim();
    upstream = branchPart.slice(dotsIdx + 3).trim();
  } else {
    branch = branchPart.trim();
  }

  return { branch, upstream, ahead, behind };
}

/**
 * Parses `git -c core.quotepath=false status --porcelain=v1 -b -uall` output
 * (supports both newline-delimited and NUL-delimited `-z` style records).
 */
export function parsePorcelainStatus(stdout: string): ParsedPorcelainResult {
  if (!stdout) {
    return { ahead: 0, behind: 0, files: [] };
  }

  let branch: string | undefined;
  let upstream: string | undefined;
  let ahead = 0;
  let behind = 0;
  const files: Omit<GitChangedFile, "additions" | "deletions">[] = [];

  if (stdout.includes("\0")) {
    const records = stdout.split("\0");
    let i = 0;
    while (i < records.length) {
      const rec = records[i];
      i += 1;
      if (!rec) continue;
      if (rec.startsWith("## ")) {
        const parsed = parseBranchHeader(rec);
        branch = parsed.branch;
        upstream = parsed.upstream;
        ahead = parsed.ahead;
        behind = parsed.behind;
        continue;
      }
      if (rec.length < 3) continue;
      const x = rec[0]!;
      const y = rec[1]!;
      const p1 = rec.slice(3);
      const { status, staged, unstaged } = mapPorcelainStatus(x, y);
      if (x === "R" || y === "R" || x === "C" || y === "C") {
        // In -z mode, `R  new_path\0old_path\0`
        const p2 = records[i] ?? "";
        i += 1;
        files.push({
          path: p1,
          oldPath: p2 || undefined,
          status: "renamed",
          staged,
          unstaged,
        });
      } else {
        files.push({ path: p1, status, staged, unstaged });
      }
    }
    return { branch, upstream, ahead, behind, files };
  }

  const lines = stdout.split(/\r?\n/);
  for (const line of lines) {
    if (!line) continue;
    if (line.startsWith("## ")) {
      const parsed = parseBranchHeader(line);
      branch = parsed.branch;
      upstream = parsed.upstream;
      ahead = parsed.ahead;
      behind = parsed.behind;
      continue;
    }
    if (line.length < 4) continue;
    const x = line[0]!;
    const y = line[1]!;
    const rawPath = line.slice(3);
    const { status, staged, unstaged } = mapPorcelainStatus(x, y);

    if ((x === "R" || y === "R" || x === "C" || y === "C") && rawPath.includes(" -> ")) {
      const arrowIdx = rawPath.indexOf(" -> ");
      const oldPath = rawPath.slice(0, arrowIdx);
      const newPath = rawPath.slice(arrowIdx + 4);
      files.push({
        path: newPath,
        oldPath,
        status: "renamed",
        staged,
        unstaged,
      });
    } else {
      files.push({ path: rawPath, status, staged, unstaged });
    }
  }

  return { branch, upstream, ahead, behind, files };
}

/**
 * Parses a unified diff string into structured hunks with accurate old/new line numbers.
 */
export function parseUnifiedDiff(rawDiff: string): {
  hunks: DiffHunk[];
  additions: number;
  deletions: number;
} {
  const hunks: DiffHunk[] = [];
  let additions = 0;
  let deletions = 0;
  if (!rawDiff) return { hunks, additions, deletions };

  const lines = rawDiff.split(/\r?\n/);
  let currentHunk: DiffHunk | null = null;
  let oldLine = 0;
  let newLine = 0;

  const hunkHeaderRe = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx]!;
    // Skip trailing empty element after final newline
    if (idx === lines.length - 1 && line === "") {
      continue;
    }

    const headerMatch = line.match(hunkHeaderRe);
    if (headerMatch) {
      const oldStart = Number.parseInt(headerMatch[1]!, 10);
      const oldLines = headerMatch[2] !== undefined ? Number.parseInt(headerMatch[2], 10) : 1;
      const newStart = Number.parseInt(headerMatch[3]!, 10);
      const newLines = headerMatch[4] !== undefined ? Number.parseInt(headerMatch[4], 10) : 1;
      currentHunk = {
        header: line,
        oldStart,
        oldLines,
        newStart,
        newLines,
        lines: [],
      };
      hunks.push(currentHunk);
      oldLine = oldStart;
      newLine = newStart;
      continue;
    }

    if (!currentHunk) {
      continue;
    }

    if (line.startsWith("+")) {
      additions += 1;
      currentHunk.lines.push({
        type: "add",
        content: line.slice(1),
        oldLine: null,
        newLine,
      });
      newLine += 1;
    } else if (line.startsWith("-")) {
      deletions += 1;
      currentHunk.lines.push({
        type: "del",
        content: line.slice(1),
        oldLine,
        newLine: null,
      });
      oldLine += 1;
    } else if (line.startsWith("\\")) {
      currentHunk.lines.push({
        type: "meta",
        content: line,
        oldLine: null,
        newLine: null,
      });
    } else if (line.startsWith(" ")) {
      currentHunk.lines.push({
        type: "context",
        content: line.slice(1),
        oldLine,
        newLine,
      });
      oldLine += 1;
      newLine += 1;
    }
  }

  return { hunks, additions, deletions };
}

function parseNumstat(stdout: string): Map<string, { additions: number; deletions: number }> {
  const map = new Map<string, { additions: number; deletions: number }>();
  if (!stdout) return map;
  for (const line of stdout.split(/\r?\n/)) {
    if (!line) continue;
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    const add = parts[0] === "-" ? 0 : Number.parseInt(parts[0]!, 10) || 0;
    const del = parts[1] === "-" ? 0 : Number.parseInt(parts[1]!, 10) || 0;
    let filePath = parts.slice(2).join("\t");
    // Handle rename format `{old => new}` or `old => new`
    if (filePath.includes(" => ")) {
      const braceMatch = filePath.match(/^(.*)\{[^}]*\s=>\s([^}]*)\}(.*)$/);
      if (braceMatch) {
        filePath = `${braceMatch[1]}${braceMatch[2]}${braceMatch[3]}`.replace(/\/+/g, "/");
      } else {
        filePath = filePath.split(" => ").pop() || filePath;
      }
    }
    const existing = map.get(filePath);
    if (existing) {
      existing.additions += add;
      existing.deletions += del;
    } else {
      map.set(filePath, { additions: add, deletions: del });
    }
  }
  return map;
}

function inspectTextBuffer(buf: Buffer): { isBinary: boolean; lines: string[] } {
  const probeLen = Math.min(buf.length, 8192);
  for (let i = 0; i < probeLen; i++) {
    if (buf[i] === 0) {
      return { isBinary: true, lines: [] };
    }
  }
  const text = buf.toString("utf8");
  const rawLines = text.split(/\r?\n/);
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === "") {
    rawLines.pop();
  }
  return { isBinary: false, lines: rawLines };
}

function countUntrackedFileLines(repoRoot: string, relPath: string): number {
  try {
    const safePath = resolveSafeWorkspacePath(repoRoot, relPath, { mustExist: true });
    const st = fs.statSync(safePath);
    if (!st.isFile() || st.size === 0) return 0;
    const readLen = Math.min(st.size, MAX_UNTRACKED_PREVIEW_BYTES);
    const fd = fs.openSync(safePath, "r");
    try {
      const buf = Buffer.allocUnsafe(readLen);
      const bytesRead = fs.readSync(fd, buf, 0, readLen, 0);
      const sliced = buf.subarray(0, bytesRead);
      const { isBinary, lines } = inspectTextBuffer(sliced);
      return isBinary ? 0 : lines.length;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return 0;
  }
}

async function resolveGitRoot(workspaceDir: string): Promise<string | null> {
  const resolved = path.resolve(workspaceDir);
  if (!fs.existsSync(resolved)) return null;
  const res = await runGit(resolved, ["rev-parse", "--show-toplevel"]);
  if (res.exitCode !== 0) return null;
  const root = res.stdout.trim();
  if (!root || !fs.existsSync(root)) return null;
  return fs.realpathSync(root);
}

export async function getGitStatus(workspaceDir: string): Promise<GitStatusResult> {
  const resolvedWorkspace = path.resolve(workspaceDir);
  const repoRoot = await resolveGitRoot(resolvedWorkspace);
  if (!repoRoot) {
    return {
      isGitRepo: false,
      workspace: resolvedWorkspace,
      ahead: 0,
      behind: 0,
      files: [],
      stats: {
        additions: 0,
        deletions: 0,
        stagedCount: 0,
        unstagedCount: 0,
        untrackedCount: 0,
      },
    };
  }

  const [statusRes, unstagedNumRes, stagedNumRes, headLogRes] = await Promise.all([
    runGit(repoRoot, ["-c", "core.quotepath=false", "status", "--porcelain=v1", "-b", "-uall"]),
    runGit(repoRoot, ["-c", "core.quotepath=false", "diff", "--numstat"]),
    runGit(repoRoot, ["-c", "core.quotepath=false", "diff", "--cached", "--numstat"]),
    runGit(repoRoot, ["log", "-1", "--format=%H%n%s"]),
  ]);

  const parsed = parsePorcelainStatus(statusRes.stdout);
  const unstagedNums = parseNumstat(unstagedNumRes.stdout);
  const stagedNums = parseNumstat(stagedNumRes.stdout);

  let headSha: string | undefined;
  let headSubject: string | undefined;
  if (headLogRes.exitCode === 0 && headLogRes.stdout.trim()) {
    const logLines = headLogRes.stdout.trim().split(/\r?\n/);
    headSha = logLines[0] || undefined;
    headSubject = logLines[1] || undefined;
  }

  let totalAdditions = 0;
  let totalDeletions = 0;
  let stagedCount = 0;
  let unstagedCount = 0;
  let untrackedCount = 0;

  const files: GitChangedFile[] = parsed.files.map((f) => {
    let additions = 0;
    let deletions = 0;
    if (f.status === "untracked") {
      additions = countUntrackedFileLines(repoRoot, f.path);
    } else {
      const u = unstagedNums.get(f.path);
      const s = stagedNums.get(f.path);
      additions = (u?.additions ?? 0) + (s?.additions ?? 0);
      deletions = (u?.deletions ?? 0) + (s?.deletions ?? 0);
    }

    totalAdditions += additions;
    totalDeletions += deletions;
    if (f.staged) stagedCount += 1;
    if (f.unstaged && f.status !== "untracked") unstagedCount += 1;
    if (f.status === "untracked") untrackedCount += 1;

    return {
      ...f,
      additions,
      deletions,
    };
  });

  return {
    isGitRepo: true,
    workspace: resolvedWorkspace,
    repoRoot,
    branch: parsed.branch,
    upstream: parsed.upstream,
    ahead: parsed.ahead,
    behind: parsed.behind,
    headSha,
    headSubject,
    files,
    stats: {
      additions: totalAdditions,
      deletions: totalDeletions,
      stagedCount,
      unstagedCount,
      untrackedCount,
    },
  };
}

export async function getGitFileDiff(
  workspaceDir: string,
  relPath: string,
  scope: "unstaged" | "staged" | "all" = "all"
): Promise<GitFileDiffResult> {
  const repoRoot = await resolveGitRoot(workspaceDir);
  if (!repoRoot) {
    throw new WorkspacePathError("Workspace is not a Git repository", 400);
  }

  const safeTarget = resolveSafeWorkspacePath(repoRoot, relPath, { mustExist: false });
  const normalizedRel = toPosixRelPath(repoRoot, safeTarget);

  // Check if file is tracked or untracked
  const lsFilesRes = await runGit(repoRoot, ["ls-files", "--error-unmatch", "--", normalizedRel]);
  const isTracked = lsFilesRes.exitCode === 0;

  if (!isTracked && fs.existsSync(safeTarget)) {
    const st = fs.statSync(safeTarget);
    if (st.isFile()) {
      const truncated = st.size > MAX_UNTRACKED_PREVIEW_BYTES;
      const readLen = Math.min(st.size, MAX_UNTRACKED_PREVIEW_BYTES);
      const fd = fs.openSync(safeTarget, "r");
      let buf: Buffer;
      try {
        buf = Buffer.allocUnsafe(readLen);
        const bytesRead = fs.readSync(fd, buf, 0, readLen, 0);
        buf = buf.subarray(0, bytesRead);
      } finally {
        fs.closeSync(fd);
      }
      const { isBinary, lines } = inspectTextBuffer(buf);
      if (isBinary) {
        return {
          path: normalizedRel,
          scope,
          isBinary: true,
          truncated: false,
          rawDiff: `Binary file ${normalizedRel} (untracked)`,
          hunks: [],
          additions: 0,
          deletions: 0,
          isUntracked: true,
        };
      }
      const hunkLines: DiffLine[] = lines.map((content, idx) => ({
        type: "add",
        content,
        oldLine: null,
        newLine: idx + 1,
      }));
      const header = `@@ -0,0 +1,${lines.length} @@ (new file)`;
      const rawDiff = [
        `--- /dev/null`,
        `+++ b/${normalizedRel}`,
        header,
        ...lines.map((l) => `+${l}`),
      ].join("\n");
      return {
        path: normalizedRel,
        scope,
        isBinary: false,
        truncated,
        rawDiff,
        hunks: lines.length > 0
          ? [{ header, oldStart: 0, oldLines: 0, newStart: 1, newLines: lines.length, lines: hunkLines }]
          : [],
        additions: lines.length,
        deletions: 0,
        isUntracked: true,
      };
    }
  }

  let args: string[];
  if (scope === "staged") {
    args = ["-c", "core.quotepath=false", "diff", "--no-color", "--unified=3", "--cached", "--", normalizedRel];
  } else if (scope === "unstaged") {
    args = ["-c", "core.quotepath=false", "diff", "--no-color", "--unified=3", "--", normalizedRel];
  } else {
    // Verify HEAD exists (unborn repo fallback)
    const headCheck = await runGit(repoRoot, ["rev-parse", "--verify", "HEAD"]);
    if (headCheck.exitCode === 0) {
      args = ["-c", "core.quotepath=false", "diff", "--no-color", "--unified=3", "HEAD", "--", normalizedRel];
    } else {
      args = ["-c", "core.quotepath=false", "diff", "--no-color", "--unified=3", "--cached", "--", normalizedRel];
    }
  }

  const diffRes = await runGit(repoRoot, args);
  let rawDiff = diffRes.stdout;
  let truncated = false;
  if (Buffer.byteLength(rawDiff, "utf8") > MAX_DIFF_BYTES) {
    rawDiff = Buffer.from(rawDiff, "utf8").subarray(0, MAX_DIFF_BYTES).toString("utf8");
    const lastNl = rawDiff.lastIndexOf("\n");
    if (lastNl > 0) rawDiff = rawDiff.slice(0, lastNl);
    truncated = true;
  }

  const isBinary =
    /Binary files .* differ/.test(rawDiff) || /^GIT binary patch$/m.test(rawDiff);
  if (isBinary) {
    return {
      path: normalizedRel,
      scope,
      isBinary: true,
      truncated: false,
      rawDiff,
      hunks: [],
      additions: 0,
      deletions: 0,
    };
  }

  const parsed = parseUnifiedDiff(rawDiff);
  return {
    path: normalizedRel,
    scope,
    isBinary: false,
    truncated,
    rawDiff,
    hunks: parsed.hunks,
    additions: parsed.additions,
    deletions: parsed.deletions,
  };
}

export async function stageGitPaths(
  workspaceDir: string,
  paths: string[],
  action: "stage" | "unstage"
): Promise<{ ok: true; count: number }> {
  const repoRoot = await resolveGitRoot(workspaceDir);
  if (!repoRoot) {
    throw new WorkspacePathError("Workspace is not a Git repository", 400);
  }
  if (!Array.isArray(paths) || paths.length === 0) {
    throw new WorkspacePathError("paths must be a non-empty array", 400);
  }

  const safeRelPaths = paths.map((p) => {
    const safeAbs = resolveSafeWorkspacePath(repoRoot, p, { mustExist: false });
    return toPosixRelPath(repoRoot, safeAbs);
  });

  if (action === "stage") {
    const res = await runGit(repoRoot, ["add", "-A", "--", ...safeRelPaths]);
    if (res.exitCode !== 0) {
      throw new Error(res.stderr || "git add failed");
    }
  } else {
    const headCheck = await runGit(repoRoot, ["rev-parse", "--verify", "HEAD"]);
    if (headCheck.exitCode === 0) {
      const res = await runGit(repoRoot, ["restore", "--staged", "--", ...safeRelPaths]);
      if (res.exitCode !== 0) {
        // Fallback for older git versions without `git restore`
        const resetRes = await runGit(repoRoot, ["reset", "HEAD", "--", ...safeRelPaths]);
        if (resetRes.exitCode !== 0) {
          throw new Error(res.stderr || resetRes.stderr || "git unstage failed");
        }
      }
    } else {
      const res = await runGit(repoRoot, ["rm", "--cached", "-r", "--ignore-unmatch", "--", ...safeRelPaths]);
      if (res.exitCode !== 0) {
        throw new Error(res.stderr || "git rm --cached failed");
      }
    }
  }

  return { ok: true, count: safeRelPaths.length };
}

export async function discardGitPaths(
  workspaceDir: string,
  paths: string[],
  includeUntracked = false
): Promise<{ ok: true; discarded: string[] }> {
  const repoRoot = await resolveGitRoot(workspaceDir);
  if (!repoRoot) {
    throw new WorkspacePathError("Workspace is not a Git repository", 400);
  }
  if (!Array.isArray(paths) || paths.length === 0) {
    throw new WorkspacePathError("paths must be a non-empty array", 400);
  }

  const safeRelPaths = paths.map((p) => {
    const safeAbs = resolveSafeWorkspacePath(repoRoot, p, { mustExist: false });
    return toPosixRelPath(repoRoot, safeAbs);
  });

  const status = await getGitStatus(repoRoot);
  const statusMap = new Map(status.files.map((f) => [f.path, f]));

  const trackedToCheckout: string[] = [];
  const untrackedToUnlink: string[] = [];

  for (const rel of safeRelPaths) {
    const entry = statusMap.get(rel);
    if (entry?.status === "untracked") {
      if (includeUntracked) {
        untrackedToUnlink.push(rel);
      }
    } else {
      trackedToCheckout.push(rel);
    }
  }

  if (trackedToCheckout.length > 0) {
    // Check which tracked files exist in HEAD vs newly staged-only
    const headCheck = await runGit(repoRoot, ["rev-parse", "--verify", "HEAD"]);
    if (headCheck.exitCode === 0) {
      const res = await runGit(repoRoot, ["checkout", "HEAD", "--", ...trackedToCheckout]);
      if (res.exitCode !== 0) {
        // Fallback to working tree checkout if file isn't in HEAD
        const wtRes = await runGit(repoRoot, ["checkout", "--", ...trackedToCheckout]);
        if (wtRes.exitCode !== 0) {
          throw new Error(res.stderr || wtRes.stderr || "git checkout failed");
        }
      }
    } else {
      const wtRes = await runGit(repoRoot, ["checkout", "--", ...trackedToCheckout]);
      if (wtRes.exitCode !== 0) {
        throw new Error(wtRes.stderr || "git checkout failed");
      }
    }
  }

  for (const rel of untrackedToUnlink) {
    const safeAbs = resolveSafeWorkspacePath(repoRoot, rel, { mustExist: true });
    const st = fs.lstatSync(safeAbs);
    if (st.isFile() && !st.isSymbolicLink()) {
      fs.unlinkSync(safeAbs);
    }
  }

  return { ok: true, discarded: [...trackedToCheckout, ...untrackedToUnlink] };
}

export async function commitGitChanges(
  workspaceDir: string,
  message: string,
  stageAll = false
): Promise<{ ok: true; commitSha: string; summary: string }> {
  const repoRoot = await resolveGitRoot(workspaceDir);
  if (!repoRoot) {
    throw new WorkspacePathError("Workspace is not a Git repository", 400);
  }
  const cleanMsg = typeof message === "string" ? message.trim() : "";
  if (!cleanMsg) {
    throw new WorkspacePathError("Commit message is required", 400);
  }

  if (stageAll) {
    const addRes = await runGit(repoRoot, ["add", "-A"]);
    if (addRes.exitCode !== 0) {
      throw new Error(addRes.stderr || "git add -A failed");
    }
  }

  const commitRes = await runGit(repoRoot, ["commit", "-m", cleanMsg]);
  if (commitRes.exitCode !== 0) {
    throw new Error(commitRes.stderr || commitRes.stdout || "git commit failed");
  }

  const headRes = await runGit(repoRoot, ["log", "-1", "--format=%H%n%s"]);
  const lines = headRes.stdout.trim().split(/\r?\n/);
  return {
    ok: true,
    commitSha: lines[0] || "",
    summary: lines[1] || cleanMsg,
  };
}

export async function getGitLog(
  workspaceDir: string,
  limit = 20
): Promise<GitCommitSummary[]> {
  const repoRoot = await resolveGitRoot(workspaceDir);
  if (!repoRoot) return [];

  const clamped = Math.max(1, Math.min(100, Math.floor(limit) || 20));
  const res = await runGit(repoRoot, [
    "log",
    `-n`,
    String(clamped),
    "--format=%H%x1f%h%x1f%an%x1f%cr%x1f%s",
  ]);
  if (res.exitCode !== 0 || !res.stdout.trim()) return [];

  const commits: GitCommitSummary[] = [];
  for (const line of res.stdout.trim().split(/\r?\n/)) {
    const parts = line.split("\x1f");
    if (parts.length < 5) continue;
    commits.push({
      sha: parts[0]!,
      shortSha: parts[1]!,
      author: parts[2]!,
      relativeDate: parts[3]!,
      subject: parts[4]!,
    });
  }
  return commits;
}
