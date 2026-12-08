import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { WorkspacePathError } from "./workspace-git.js";

const execFileAsync = promisify(execFile);

const GIT_MAX_BUFFER = 8 * 1024 * 1024;
const ORBIT_WORKTREE_DIR = ".orbit-worktrees";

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

export class WorktreeConflictError extends WorkspacePathError {
  conflicts: string[];

  constructor(message: string, conflicts: string[] = []) {
    super(message, 409);
    this.name = "WorktreeConflictError";
    this.conflicts = conflicts;
  }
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

export function sanitizeBranchName(raw: string): string {
  const branch = typeof raw === "string" ? raw.trim() : "";
  if (!branch) {
    throw new WorkspacePathError("Branch name is required", 400);
  }
  if (
    branch.startsWith("-") ||
    branch.startsWith("/") ||
    branch.endsWith("/") ||
    branch.endsWith(".") ||
    branch.endsWith(".lock") ||
    branch.includes("..") ||
    branch.includes("@{") ||
    branch.includes("\\") ||
    /[\s~^:?*\[\]\x00-\x1f\x7f]/.test(branch)
  ) {
    throw new WorkspacePathError(`Invalid Git branch name: ${branch}`, 400);
  }
  return branch;
}

function tryRealpath(p: string): string {
  try {
    return fs.realpathSync(path.resolve(p));
  } catch {
    return path.resolve(p);
  }
}

/**
 * Parses `git worktree list --porcelain` output into structured entries.
 */
export function parseWorktreeListPorcelain(
  stdout: string,
  mainRepoRoot: string
): GitWorktreeInfo[] {
  if (!stdout.trim()) return [];
  const canonicalMain = tryRealpath(mainRepoRoot);
  const managedPrefix = path.join(canonicalMain, ORBIT_WORKTREE_DIR) + path.sep;

  const blocks = stdout.trim().split(/\r?\n\r?\n/);
  const list: GitWorktreeInfo[] = [];

  for (let idx = 0; idx < blocks.length; idx++) {
    const lines = blocks[idx]!.split(/\r?\n/);
    let wtPath = "";
    let head = "";
    let branch: string | undefined;
    let detached = false;
    let locked = false;
    let prunable = false;

    for (const line of lines) {
      if (line.startsWith("worktree ")) {
        wtPath = tryRealpath(line.slice("worktree ".length).trim());
      } else if (line.startsWith("HEAD ")) {
        head = line.slice("HEAD ".length).trim();
      } else if (line.startsWith("branch ")) {
        const ref = line.slice("branch ".length).trim();
        branch = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
      } else if (line === "detached") {
        detached = true;
      } else if (line === "locked" || line.startsWith("locked ")) {
        locked = true;
      } else if (line === "prunable" || line.startsWith("prunable ")) {
        prunable = true;
      }
    }

    if (!wtPath) continue;
    list.push({
      path: wtPath,
      head,
      branch,
      detached,
      isMain: idx === 0 || wtPath === canonicalMain,
      isOrbitManaged: wtPath.startsWith(managedPrefix),
      ...(locked ? { locked: true } : {}),
      ...(prunable ? { prunable: true } : {}),
    });
  }

  return list;
}

async function resolveMainRepoAndCommonDir(
  workspaceDir: string
): Promise<{ mainRepoRoot: string; gitCommonDir: string }> {
  const resolved = path.resolve(workspaceDir);
  if (!fs.existsSync(resolved)) {
    throw new WorkspacePathError("Workspace directory does not exist", 404);
  }
  const commonRes = await runGit(resolved, ["rev-parse", "--git-common-dir"]);
  if (commonRes.exitCode !== 0 || !commonRes.stdout.trim()) {
    throw new WorkspacePathError("Workspace is not a Git repository", 400);
  }
  const rawCommon = commonRes.stdout.trim();
  const absCommon = path.isAbsolute(rawCommon)
    ? tryRealpath(rawCommon)
    : tryRealpath(path.resolve(resolved, rawCommon));

  const topRes = await runGit(resolved, ["rev-parse", "--show-toplevel"]);
  const topRoot = topRes.exitCode === 0 && topRes.stdout.trim()
    ? tryRealpath(topRes.stdout.trim())
    : resolved;

  // If invoked inside a linked worktree, parent of `.git` common dir is the main worktree root
  const listRes = await runGit(resolved, ["worktree", "list", "--porcelain"]);
  const parsed = parseWorktreeListPorcelain(listRes.stdout, topRoot);
  const mainRepoRoot = parsed[0]?.path ?? topRoot;

  return { mainRepoRoot, gitCommonDir: absCommon };
}

function ensureOrbitWorktreeExclude(gitCommonDir: string): void {
  try {
    const infoDir = path.join(gitCommonDir, "info");
    if (!fs.existsSync(infoDir)) {
      fs.mkdirSync(infoDir, { recursive: true });
    }
    const excludePath = path.join(infoDir, "exclude");
    const existing = fs.existsSync(excludePath) ? fs.readFileSync(excludePath, "utf8") : "";
    const pattern = `${ORBIT_WORKTREE_DIR}/`;
    const lines = existing.split(/\r?\n/).map((l) => l.trim());
    if (!lines.includes(pattern) && !lines.includes(ORBIT_WORKTREE_DIR)) {
      const prefix = existing && !existing.endsWith("\n") ? "\n" : "";
      fs.writeFileSync(excludePath, `${existing}${prefix}${pattern}\n`, "utf8");
    }
  } catch {
    // Best-effort only
  }
}

export async function listGitWorktrees(
  workspaceDir: string,
  seatBindings?: Map<string, string>
): Promise<{ isGitRepo: boolean; mainRepoRoot?: string; worktrees: GitWorktreeInfo[] }> {
  const resolved = path.resolve(workspaceDir);
  if (!fs.existsSync(resolved)) {
    return { isGitRepo: false, worktrees: [] };
  }
  const topRes = await runGit(resolved, ["rev-parse", "--show-toplevel"]);
  if (topRes.exitCode !== 0 || !topRes.stdout.trim()) {
    return { isGitRepo: false, worktrees: [] };
  }

  const { mainRepoRoot } = await resolveMainRepoAndCommonDir(resolved);
  const listRes = await runGit(mainRepoRoot, ["worktree", "list", "--porcelain"]);
  if (listRes.exitCode !== 0) {
    return { isGitRepo: false, worktrees: [] };
  }

  const worktrees = parseWorktreeListPorcelain(listRes.stdout, mainRepoRoot);

  // Reverse lookup seatId by canonicalized worktree path
  const pathToSeat = new Map<string, string>();
  if (seatBindings) {
    for (const [seatId, boundPath] of seatBindings.entries()) {
      pathToSeat.set(tryRealpath(boundPath), seatId);
    }
  }

  await Promise.all(
    worktrees.map(async (wt) => {
      const boundSeat = pathToSeat.get(tryRealpath(wt.path));
      if (boundSeat) {
        wt.seatId = boundSeat;
      }
      if (fs.existsSync(wt.path)) {
        const stRes = await runGit(wt.path, ["-c", "core.quotepath=false", "status", "--porcelain=v1"]);
        if (stRes.exitCode === 0) {
          const dirtyLines = stRes.stdout
            .split(/\r?\n/)
            .filter((l) => l.trim().length > 0);
          wt.dirtyCount = dirtyLines.length;
        }
      }
    })
  );

  return { isGitRepo: true, mainRepoRoot, worktrees };
}

/**
 * Validates that a caller-supplied `worktree` path belongs to the current session's Git repository.
 */
export async function resolveValidatedWorktreePath(
  workspaceDir: string,
  requestedWorktree?: string
): Promise<string> {
  const base = path.resolve(workspaceDir);
  if (!requestedWorktree || !requestedWorktree.trim()) {
    return base;
  }
  const canonicalRequested = tryRealpath(requestedWorktree);
  const { isGitRepo, worktrees } = await listGitWorktrees(base);
  if (!isGitRepo) {
    throw new WorkspacePathError("Workspace is not a Git repository", 400);
  }
  const match = worktrees.find((wt) => tryRealpath(wt.path) === canonicalRequested);
  if (!match) {
    throw new WorkspacePathError("Invalid or unknown worktree path", 403);
  }
  if (!fs.existsSync(match.path)) {
    throw new WorkspacePathError("Worktree directory does not exist on disk", 404);
  }
  return match.path;
}

export async function createGitWorktree(
  workspaceDir: string,
  opts: { branch: string; baseRef?: string; name?: string }
): Promise<GitWorktreeInfo> {
  const branch = sanitizeBranchName(opts.branch);
  const { mainRepoRoot, gitCommonDir } = await resolveMainRepoAndCommonDir(workspaceDir);

  const headCheck = await runGit(mainRepoRoot, ["rev-parse", "--verify", "HEAD"]);
  if (headCheck.exitCode !== 0) {
    throw new WorkspacePathError(
      "Cannot create a Git worktree on an empty repository with no commits yet",
      400
    );
  }

  ensureOrbitWorktreeExclude(gitCommonDir);

  const rawSlug = (opts.name?.trim() || branch).replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  const slug = rawSlug || `wt-${Date.now()}`;
  const containerDir = path.join(mainRepoRoot, ORBIT_WORKTREE_DIR);
  if (!fs.existsSync(containerDir)) {
    fs.mkdirSync(containerDir, { recursive: true });
  }

  let targetDir = path.join(containerDir, slug);
  if (fs.existsSync(targetDir)) {
    targetDir = path.join(containerDir, `${slug}-${Date.now().toString(36).slice(-4)}`);
  }

  const branchExistsRes = await runGit(mainRepoRoot, [
    "show-ref",
    "--verify",
    "--quiet",
    `refs/heads/${branch}`,
  ]);
  const branchExists = branchExistsRes.exitCode === 0;

  let addArgs: string[];
  if (branchExists) {
    addArgs = ["worktree", "add", targetDir, branch];
  } else {
    const base = opts.baseRef?.trim() ? sanitizeBranchName(opts.baseRef) : "HEAD";
    addArgs = ["worktree", "add", "-b", branch, targetDir, base];
  }

  const addRes = await runGit(mainRepoRoot, addArgs);
  if (addRes.exitCode !== 0) {
    throw new WorkspacePathError(
      addRes.stderr.trim() || addRes.stdout.trim() || "Failed to create git worktree",
      400
    );
  }

  const canonicalTarget = tryRealpath(targetDir);
  const listed = await listGitWorktrees(mainRepoRoot);
  const created = listed.worktrees.find((w) => tryRealpath(w.path) === canonicalTarget);
  if (!created) {
    throw new Error("Worktree created but could not be found in git worktree list");
  }
  return created;
}

export async function removeGitWorktree(
  workspaceDir: string,
  worktreePath: string,
  opts?: { force?: boolean; deleteBranch?: boolean }
): Promise<{ ok: true; removed: string; deletedBranch?: string }> {
  const { mainRepoRoot } = await resolveMainRepoAndCommonDir(workspaceDir);
  const { worktrees } = await listGitWorktrees(mainRepoRoot);
  const canonicalTarget = tryRealpath(worktreePath);
  const target = worktrees.find((w) => tryRealpath(w.path) === canonicalTarget);

  if (!target) {
    throw new WorkspacePathError("Worktree not found", 404);
  }
  if (target.isMain) {
    throw new WorkspacePathError("Cannot remove main repository worktree", 400);
  }

  const args = ["worktree", "remove"];
  if (opts?.force) args.push("--force");
  args.push(target.path);

  const remRes = await runGit(mainRepoRoot, args);
  if (remRes.exitCode !== 0) {
    throw new WorkspacePathError(
      remRes.stderr.trim() || "Failed to remove worktree (it may have uncommitted changes)",
      409
    );
  }

  let deletedBranch: string | undefined;
  if (opts?.deleteBranch && target.branch) {
    const delFlag = opts.force ? "-D" : "-d";
    const brRes = await runGit(mainRepoRoot, ["branch", delFlag, target.branch]);
    if (brRes.exitCode === 0) {
      deletedBranch = target.branch;
    }
  }

  return { ok: true, removed: target.path, deletedBranch };
}

export async function mergeGitWorktree(
  workspaceDir: string,
  worktreePath: string,
  opts?: { strategy?: "merge" | "squash"; commitMessage?: string; cleanup?: boolean }
): Promise<WorktreeMergeResult> {
  const { mainRepoRoot } = await resolveMainRepoAndCommonDir(workspaceDir);
  const { worktrees } = await listGitWorktrees(mainRepoRoot);
  const canonicalTarget = tryRealpath(worktreePath);
  const target = worktrees.find((w) => tryRealpath(w.path) === canonicalTarget);

  if (!target) {
    throw new WorkspacePathError("Worktree not found", 404);
  }
  if (target.isMain) {
    throw new WorkspacePathError("Cannot merge main worktree into itself", 400);
  }
  if (!target.branch) {
    throw new WorkspacePathError("Cannot merge detached worktree without a branch", 400);
  }

  // Ensure target worktree has no uncommitted changes (or fail cleanly before merging)
  const wtStatus = await runGit(target.path, ["status", "--porcelain=v1"]);
  if (wtStatus.exitCode === 0 && wtStatus.stdout.trim()) {
    throw new WorkspacePathError(
      `Worktree branch "${target.branch}" has uncommitted changes; please commit or discard them before merging`,
      409
    );
  }

  // Ensure main repo working tree has no uncommitted tracked modifications
  const mainStatus = await runGit(mainRepoRoot, ["status", "--porcelain=v1", "--untracked-files=no"]);
  if (mainStatus.exitCode === 0 && mainStatus.stdout.trim()) {
    throw new WorkspacePathError(
      "Main worktree has uncommitted tracked changes; commit or stash them before merging",
      409
    );
  }

  const mainWt = worktrees.find((w) => w.isMain);
  const targetBranch = mainWt?.branch || "HEAD";
  const strategy = opts?.strategy === "squash" ? "squash" : "merge";
  const commitMessage =
    opts?.commitMessage?.trim() ||
    (strategy === "squash"
      ? `feat: squash merge ${target.branch}`
      : `Merge branch '${target.branch}' into ${targetBranch}`);

  if (strategy === "squash") {
    const sqRes = await runGit(mainRepoRoot, ["merge", "--squash", target.branch]);
    if (sqRes.exitCode !== 0) {
      const conflictsRes = await runGit(mainRepoRoot, ["diff", "--name-only", "--diff-filter=U"]);
      const conflicts = conflictsRes.stdout.split(/\r?\n/).filter(Boolean);
      await runGit(mainRepoRoot, ["reset", "--merge"]);
      throw new WorktreeConflictError(
        `Squash merge conflicted (${conflicts.join(", ") || sqRes.stderr.trim()})`,
        conflicts
      );
    }
    const stagedCheck = await runGit(mainRepoRoot, ["diff", "--cached", "--quiet"]);
    if (stagedCheck.exitCode !== 0) {
      const commitRes = await runGit(mainRepoRoot, ["commit", "-m", commitMessage]);
      if (commitRes.exitCode !== 0) {
        throw new WorkspacePathError(commitRes.stderr.trim() || "Failed to commit squash merge", 400);
      }
    }
  } else {
    const mergeRes = await runGit(mainRepoRoot, [
      "merge",
      "--no-ff",
      target.branch,
      "-m",
      commitMessage,
    ]);
    if (mergeRes.exitCode !== 0) {
      const conflictsRes = await runGit(mainRepoRoot, ["diff", "--name-only", "--diff-filter=U"]);
      const conflicts = conflictsRes.stdout.split(/\r?\n/).filter(Boolean);
      await runGit(mainRepoRoot, ["merge", "--abort"]);
      throw new WorktreeConflictError(
        `Merge conflicted (${conflicts.join(", ") || mergeRes.stderr.trim()})`,
        conflicts
      );
    }
  }

  const headRes = await runGit(mainRepoRoot, ["log", "-1", "--format=%H"]);
  const commitSha = headRes.stdout.trim() || undefined;

  if (opts?.cleanup) {
    await removeGitWorktree(mainRepoRoot, target.path, {
      force: true,
      deleteBranch: strategy === "merge",
    });
    if (strategy === "squash") {
      await runGit(mainRepoRoot, ["branch", "-D", target.branch]);
    }
  }

  return {
    ok: true,
    sourceBranch: target.branch,
    targetBranch,
    strategy,
    summary: commitMessage,
    commitSha,
  };
}
