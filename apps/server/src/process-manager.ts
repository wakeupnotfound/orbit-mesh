import fs from "node:fs";
import path from "node:path";

export interface TrackedChild {
  pid: number;
  command: string;
  args?: string[];
  seatId?: string;
  startedAt: string;
}

export interface ServerInfo {
  pid: number;
  port: number;
  startedAt: string;
}

function getChildrenFilePath(orbitHome: string): string {
  return path.join(path.resolve(orbitHome), "children.json");
}

function getServerFilePath(orbitHome: string): string {
  return path.join(path.resolve(orbitHome), "server.json");
}

/**
 * C: Reclaim and terminate any stale server process using the same ORBIT_HOME.
 * Prevents multiple server instances from concurrently appending to the same events.jsonl ledger.
 */
export async function reclaimStaleServer(orbitHome: string, logger = true): Promise<boolean> {
  const filePath = getServerFilePath(orbitHome);
  if (!fs.existsSync(filePath)) {
    return false;
  }

  let info: ServerInfo | null = null;
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    info = JSON.parse(raw);
  } catch {
    try { fs.unlinkSync(filePath); } catch {}
    return false;
  }

  if (!info || !info.pid || typeof info.pid !== "number" || info.pid === process.pid) {
    return false;
  }

  // Check if stale server process is still alive
  let isAlive = false;
  try {
    process.kill(info.pid, 0);
    isAlive = true;
  } catch {
    isAlive = false;
  }

  if (isAlive) {
    if (logger) {
      console.warn(
        `[cleanup] Found stale server PID ${info.pid} (port ${info.port}) on home "${orbitHome}", terminating with SIGTERM...`
      );
    }

    try {
      process.kill(info.pid, "SIGTERM");
    } catch {}

    // Wait up to 1500ms for old server to terminate gracefully
    const start = Date.now();
    while (Date.now() - start < 1500) {
      await new Promise((r) => setTimeout(r, 100));
      try {
        process.kill(info.pid, 0);
      } catch {
        isAlive = false;
        break;
      }
    }

    // Force-kill if still alive
    if (isAlive) {
      try {
        process.kill(info.pid, "SIGKILL");
      } catch {}
    }
  }

  try {
    fs.unlinkSync(filePath);
  } catch {}

  return true;
}

export function registerServerPid(orbitHome: string, port: number): void {
  const filePath = getServerFilePath(orbitHome);
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    try { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch {}
  }

  const info: ServerInfo = {
    pid: process.pid,
    port,
    startedAt: new Date().toISOString(),
  };

  try {
    fs.writeFileSync(filePath, JSON.stringify(info, null, 2), { mode: 0o600 });
  } catch {}
}

export function unregisterServerPid(orbitHome: string): void {
  const filePath = getServerFilePath(orbitHome);
  if (!fs.existsSync(filePath)) return;

  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const info: ServerInfo = JSON.parse(raw);
    if (info.pid === process.pid) {
      fs.unlinkSync(filePath);
    }
  } catch {}
}

/**
 * Reclaim and kill any orphaned child processes from a previous crash/SIGKILL.
 */
export function reclaimOrphanChildren(orbitHome: string, logger = true): number {
  const filePath = getChildrenFilePath(orbitHome);
  if (!fs.existsSync(filePath)) {
    return 0;
  }

  let children: TrackedChild[] = [];
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    children = JSON.parse(raw);
  } catch {
    // If corrupt, remove and return
    try { fs.unlinkSync(filePath); } catch {}
    return 0;
  }

  let reclaimed = 0;
  const stillAlive: number[] = [];

  for (const child of children) {
    if (!child.pid || typeof child.pid !== "number") continue;

    let isAlive = false;
    try {
      process.kill(child.pid, 0);
      isAlive = true;
    } catch {
      isAlive = false;
    }

    if (isAlive) {
      reclaimed++;
      stillAlive.push(child.pid);
      if (logger) {
        console.warn(
          `[cleanup] Reclaimed orphan process group PID ${child.pid} (${child.command}) from previous session`
        );
      }

      // Try killing entire process group with negative PID
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        try {
          process.kill(child.pid, "SIGTERM");
        } catch {}
      }
    }
  }

  // Force-kill any stubborn processes after brief grace period
  if (stillAlive.length > 0) {
    setTimeout(() => {
      for (const pid of stillAlive) {
        try {
          process.kill(pid, 0);
          try { process.kill(-pid, "SIGKILL"); } catch {
            try { process.kill(pid, "SIGKILL"); } catch {}
          }
        } catch {}
      }
    }, 200).unref();
  }

  // Clear children.json
  try {
    fs.writeFileSync(filePath, JSON.stringify([], null, 2), { mode: 0o600 });
  } catch {}

  return reclaimed;
}

export function registerChild(orbitHome: string, info: TrackedChild): void {
  const filePath = getChildrenFilePath(orbitHome);
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    try { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch {}
  }

  let list: TrackedChild[] = [];
  if (fs.existsSync(filePath)) {
    try {
      list = JSON.parse(fs.readFileSync(filePath, "utf8"));
    } catch {
      list = [];
    }
  }

  list = list.filter((c) => c.pid !== info.pid);
  list.push(info);

  try {
    fs.writeFileSync(filePath, JSON.stringify(list, null, 2), { mode: 0o600 });
  } catch {}
}

export function unregisterChild(orbitHome: string, pid: number): void {
  const filePath = getChildrenFilePath(orbitHome);
  if (!fs.existsSync(filePath)) return;

  try {
    const list: TrackedChild[] = JSON.parse(fs.readFileSync(filePath, "utf8"));
    const filtered = list.filter((c) => c.pid !== pid);
    fs.writeFileSync(filePath, JSON.stringify(filtered, null, 2), { mode: 0o600 });
  } catch {}
}
