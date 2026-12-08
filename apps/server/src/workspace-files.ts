import fs from "node:fs";
import path from "node:path";
import { resolveSafeWorkspacePath, WorkspacePathError } from "./workspace-git.js";

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  ".orbit",
  "dist",
  "build",
  "target",
  ".next",
  ".nuxt",
  ".cache",
  ".npm-cache",
  ".cargo",
  ".rustup",
  ".claude-home",
  ".codex-home",
  ".dsh-home",
  "__pycache__",
  ".venv",
]);

const MAX_FILE_READ_BYTES = 512 * 1024;
const MAX_SEARCH_DEPTH = 6;
const MAX_SEARCH_VISITED = 4000;
const MAX_SEARCH_MATCHES = 80;

export interface WorkspaceFileEntry {
  name: string;
  path: string;
  kind: "dir" | "file";
  size?: number;
}

export interface WorkspaceFileTreeResult {
  workspace: string;
  dir: string;
  query?: string;
  entries: WorkspaceFileEntry[];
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

function inferLanguage(relPath: string): string {
  const base = path.basename(relPath).toLowerCase();
  if (base === "dockerfile") return "dockerfile";
  if (base === "makefile") return "makefile";
  const ext = path.extname(base);
  switch (ext) {
    case ".ts":
    case ".mts":
    case ".cts":
      return "typescript";
    case ".tsx":
      return "tsx";
    case ".js":
    case ".mjs":
    case ".cjs":
      return "javascript";
    case ".jsx":
      return "jsx";
    case ".json":
      return "json";
    case ".md":
    case ".mdx":
      return "markdown";
    case ".rs":
      return "rust";
    case ".py":
      return "python";
    case ".go":
      return "go";
    case ".css":
    case ".scss":
      return "css";
    case ".html":
    case ".htm":
      return "html";
    case ".yml":
    case ".yaml":
      return "yaml";
    case ".toml":
      return "toml";
    case ".sh":
    case ".zsh":
    case ".bash":
      return "shell";
    case ".sql":
      return "sql";
    default:
      return "text";
  }
}

function isSubpathInside(realRoot: string, targetPath: string): boolean {
  try {
    const realTarget = fs.realpathSync(targetPath);
    const rel = path.relative(realRoot, realTarget);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  } catch {
    return false;
  }
}

export function listWorkspaceFiles(
  workspaceDir: string,
  relDir = "",
  query = ""
): WorkspaceFileTreeResult {
  const realRoot = resolveSafeWorkspacePath(workspaceDir, relDir || "", {
    mustExist: true,
    allowRoot: true,
  });
  const rootCanonical = fs.realpathSync(path.resolve(workspaceDir));
  const cleanQuery = typeof query === "string" ? query.trim().toLowerCase() : "";

  if (!cleanQuery) {
    const st = fs.statSync(realRoot);
    if (!st.isDirectory()) {
      throw new WorkspacePathError("Target path is not a directory", 400);
    }

    const dirEntries = fs.readdirSync(realRoot, { withFileTypes: true });
    const entries: WorkspaceFileEntry[] = [];
    const relBase = path.relative(rootCanonical, realRoot).split(path.sep).join("/");

    for (const ent of dirEntries) {
      if (ent.name === ".DS_Store") continue;
      if (ent.isDirectory() && SKIP_DIRS.has(ent.name)) continue;

      const absChild = path.join(realRoot, ent.name);
      if (ent.isSymbolicLink() && !isSubpathInside(rootCanonical, absChild)) {
        continue;
      }

      let isDir = ent.isDirectory();
      let size: number | undefined;
      try {
        const childStat = fs.statSync(absChild);
        isDir = childStat.isDirectory();
        if (isDir && SKIP_DIRS.has(ent.name)) continue;
        if (!isDir) size = childStat.size;
      } catch {
        continue;
      }

      const childRel = relBase ? `${relBase}/${ent.name}` : ent.name;
      entries.push({
        name: ent.name,
        path: childRel,
        kind: isDir ? "dir" : "file",
        ...(size !== undefined ? { size } : {}),
      });
    }

    entries.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    return {
      workspace: rootCanonical,
      dir: relBase,
      entries,
    };
  }

  // Bounded BFS search across workspace
  const matches: WorkspaceFileEntry[] = [];
  const queue: Array<{ abs: string; rel: string; depth: number }> = [
    { abs: rootCanonical, rel: "", depth: 0 },
  ];
  let visited = 0;

  while (queue.length > 0 && matches.length < MAX_SEARCH_MATCHES && visited < MAX_SEARCH_VISITED) {
    const current = queue.shift()!;
    let children: fs.Dirent[];
    try {
      children = fs.readdirSync(current.abs, { withFileTypes: true });
    } catch {
      continue;
    }

    children.sort((a, b) => a.name.localeCompare(b.name));

    for (const ent of children) {
      if (visited >= MAX_SEARCH_VISITED || matches.length >= MAX_SEARCH_MATCHES) break;
      if (ent.name === ".DS_Store") continue;
      if (ent.isDirectory() && SKIP_DIRS.has(ent.name)) continue;

      const absChild = path.join(current.abs, ent.name);
      if (ent.isSymbolicLink() && !isSubpathInside(rootCanonical, absChild)) {
        continue;
      }

      let childStat: fs.Stats;
      try {
        childStat = fs.statSync(absChild);
      } catch {
        continue;
      }
      visited += 1;

      const isDir = childStat.isDirectory();
      if (isDir && SKIP_DIRS.has(ent.name)) continue;

      const childRel = current.rel ? `${current.rel}/${ent.name}` : ent.name;
      if (childRel.toLowerCase().includes(cleanQuery)) {
        matches.push({
          name: ent.name,
          path: childRel,
          kind: isDir ? "dir" : "file",
          ...(isDir ? {} : { size: childStat.size }),
        });
      }

      if (isDir && current.depth + 1 < MAX_SEARCH_DEPTH) {
        queue.push({ abs: absChild, rel: childRel, depth: current.depth + 1 });
      }
    }
  }

  matches.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1;
    return a.path.localeCompare(b.path);
  });

  return {
    workspace: rootCanonical,
    dir: "",
    query: query.trim(),
    entries: matches,
  };
}

export function readWorkspaceFile(
  workspaceDir: string,
  relPath: string
): WorkspaceFileReadResult {
  const realRoot = fs.realpathSync(path.resolve(workspaceDir));
  const safeAbs = resolveSafeWorkspacePath(realRoot, relPath, { mustExist: true });
  const normalizedRel = path.relative(realRoot, safeAbs).split(path.sep).join("/");

  const st = fs.statSync(safeAbs);
  if (!st.isFile()) {
    throw new WorkspacePathError("Target path is not a regular file", 400);
  }

  const truncated = st.size > MAX_FILE_READ_BYTES;
  const readLen = Math.min(st.size, MAX_FILE_READ_BYTES);
  let buf = Buffer.alloc(0);

  if (readLen > 0) {
    const fd = fs.openSync(safeAbs, "r");
    try {
      const tmp = Buffer.allocUnsafe(readLen);
      const bytesRead = fs.readSync(fd, tmp, 0, readLen, 0);
      buf = tmp.subarray(0, bytesRead);
    } finally {
      fs.closeSync(fd);
    }
  }

  const probeLen = Math.min(buf.length, 8192);
  for (let i = 0; i < probeLen; i++) {
    if (buf[i] === 0) {
      return {
        path: normalizedRel,
        size: st.size,
        lineCount: 0,
        language: inferLanguage(normalizedRel),
        content: "",
        truncated: false,
        isBinary: true,
      };
    }
  }

  const content = buf.toString("utf8");
  const lines = content.split(/\r?\n/);
  const lineCount =
    content.length === 0 ? 0 : lines[lines.length - 1] === "" ? lines.length - 1 : lines.length;

  return {
    path: normalizedRel,
    size: st.size,
    lineCount,
    language: inferLanguage(normalizedRel),
    content,
    truncated,
    isBinary: false,
  };
}
