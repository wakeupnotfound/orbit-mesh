import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import type { SessionMeta } from "@orbit/protocol";

export interface SessionStoreOptions {
  orbitHome: string;
  defaultWorkspace?: string;
  logger?: boolean;
}

export class SessionStore {
  readonly orbitHome: string;
  readonly filePath: string;
  /** F7: last-used workspace, falling back to the user's home dir (never the process cwd). */
  defaultWorkspace: string;
  private explicitDefaultWorkspace?: string;
  private sessions = new Map<string, SessionMeta>();

  constructor(opts: SessionStoreOptions) {
    this.orbitHome = path.resolve(opts.orbitHome);
    this.filePath = path.join(this.orbitHome, "sessions.json");
    this.explicitDefaultWorkspace = opts.defaultWorkspace ? path.resolve(opts.defaultWorkspace) : undefined;
    this.defaultWorkspace = this.explicitDefaultWorkspace ?? os.homedir();
  }

  init(): void {
    if (!fs.existsSync(this.orbitHome)) {
      try {
        fs.mkdirSync(this.orbitHome, { recursive: true, mode: 0o700 });
      } catch {}
    }

    if (fs.existsSync(this.filePath)) {
      try {
        const raw = fs.readFileSync(this.filePath, "utf8");
        const list: SessionMeta[] = JSON.parse(raw);
        for (const s of list) {
          this.sessions.set(s.id, s);
        }
      } catch (err: any) {
        console.warn(`[sessions] Failed to parse sessions.json: ${err.message}; starting fresh`);
      }
    }

    // F7: a workspace is only trustworthy if it still exists and is not the app's own
    // install/dev directory (desktop sidecar used to default to process.cwd(), which is
    // ".../src-tauri" in dev and ".../Orbit Mesh.app/..." when launched from Finder).
    const cwd = process.cwd();
    const looksLikeAppDir = cwd.endsWith("src-tauri") || cwd.includes(".app/Contents");
    const isBogusWorkspace = (ws?: string): boolean => {
      if (!ws || !ws.startsWith("/")) return true;
      if (!fs.existsSync(ws)) return true;
      return looksLikeAppDir && path.resolve(ws) === path.resolve(cwd);
    };

    // pick the most recent *trustworthy* workspace as the default
    if (!this.explicitDefaultWorkspace) {
      const mostRecent = Array.from(this.sessions.values())
        .filter((s) => !s.archived && !isBogusWorkspace(s.workspace))
        .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))[0];
      if (mostRecent?.workspace) this.defaultWorkspace = mostRecent.workspace;
    }

    // F7: migrate sessions recorded with the bogus default (one-time, persisted)
    let migrated = false;
    for (const s of this.sessions.values()) {
      if (isBogusWorkspace(s.workspace)) {
        s.workspace = this.defaultWorkspace;
        migrated = true;
      }
    }
    if (migrated) this.save();

    // S2-1: Ensure at least default legacy session exists
    if (!this.sessions.has("sess_legacy")) {
      const legacy: SessionMeta = {
        id: "sess_legacy",
        title: "历史会话",
        workspace: this.defaultWorkspace,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        lastSeq: 0,
        archived: false,
        messageCount: 0,
        runningTasks: 0,
      };
      this.sessions.set("sess_legacy", legacy);
      this.save();
    }
  }

  list(includeArchived = false): SessionMeta[] {
    const all = Array.from(this.sessions.values());
    const filtered = includeArchived ? all : all.filter((s) => !s.archived);
    return filtered.sort((a, b) => (b.updatedAt > a.updatedAt ? 1 : -1));
  }

  get(id: string): SessionMeta | undefined {
    return this.sessions.get(id);
  }

  getActive(): SessionMeta {
    const list = this.list(false);
    if (list.length > 0) {
      return list[0]!;
    }
    // Create new default session
    return this.create({
      title: "新会话",
      workspace: this.defaultWorkspace,
    });
  }

  create(opts: {
    title?: string;
    workspace?: string;
    inheritedSessionId?: string;
  }): SessionMeta {
    const now = new Date().toISOString();
    const id = `sess_${Date.now()}_${randomBytes(3).toString("hex")}`;
    const resolvedWorkspace = opts.workspace ? path.resolve(opts.workspace) : this.defaultWorkspace;

    const session: SessionMeta = {
      id,
      title: opts.title || "新会话",
      workspace: resolvedWorkspace,
      createdAt: now,
      updatedAt: now,
      lastSeq: 0,
      archived: false,
      inheritedSessionId: opts.inheritedSessionId,
      messageCount: 0,
      runningTasks: 0,
    };

    this.sessions.set(id, session);
    this.save();
    return session;
  }

  update(id: string, patch: Partial<SessionMeta>): SessionMeta | undefined {
    const existing = this.sessions.get(id);
    if (!existing) return undefined;

    const updated: SessionMeta = {
      ...existing,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    this.sessions.set(id, updated);
    this.save();
    return updated;
  }

  archive(id: string): boolean {
    const existing = this.sessions.get(id);
    if (!existing) return false;
    existing.archived = true;
    existing.updatedAt = new Date().toISOString();
    this.save();
    return true;
  }

  resetMessageCounts(): void {
    for (const s of this.sessions.values()) {
      s.messageCount = 0;
    }
  }

  touch(id: string, lastSeq?: number, incMessage = false): void {
    const existing = this.sessions.get(id);
    if (!existing) return;
    existing.updatedAt = new Date().toISOString();
    if (lastSeq !== undefined && lastSeq > existing.lastSeq) {
      existing.lastSeq = lastSeq;
    }
    if (incMessage) {
      existing.messageCount = (existing.messageCount || 0) + 1;
    }
    this.save();
  }

  save(): void {
    const list = Array.from(this.sessions.values());
    try {
      fs.writeFileSync(this.filePath, JSON.stringify(list, null, 2), {
        mode: 0o600,
      });
    } catch (err: any) {
      console.warn(`[sessions] Failed to save sessions.json: ${err.message}`);
    }
  }
}
