import fs from "node:fs";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import type { WebSocket } from "ws";
import { redactSensitiveText, redactSensitiveValue } from "@orbit/protocol";

export type LogLevel = "debug" | "info" | "warn" | "error";

export const LOG_LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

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

export interface LogQueryOptions {
  level?: LogLevel;
  minLevel?: LogLevel;
  category?: string;
  search?: string;
  sinceId?: number;
  limit?: number;
  sessionId?: string;
}

export interface LogStats {
  debug: number;
  info: number;
  warn: number;
  error: number;
  total: number;
}

export interface LogQueryResult {
  entries: LogEntry[];
  total: number;
  nextId: number;
  stats: LogStats;
  filePath: string;
  fileSizeBytes: number;
  minLevel: LogLevel;
}

export interface OrbitLoggerOptions {
  dir: string;
  filename?: string;
  minLevel?: LogLevel;
  maxMemoryEntries?: number;
  maxFileBytes?: number;
  maxRotatedFiles?: number;
  mirrorToStderr?: boolean;
  getSecrets?: () => string[];
}

export type LogStreamEvent =
  | { type: "entry"; entry: LogEntry; stats: LogStats }
  | { type: "cleared"; stats: LogStats };

const DEFAULT_MAX_MEMORY_ENTRIES = 2000;
const DEFAULT_MAX_FILE_BYTES = 5 * 1024 * 1024;
const DEFAULT_MAX_ROTATED_FILES = 3;

function isValidLogLevel(v: unknown): v is LogLevel {
  return v === "debug" || v === "info" || v === "warn" || v === "error";
}

function emptyStats(): LogStats {
  return { debug: 0, info: 0, warn: 0, error: 0, total: 0 };
}

/**
 * Persistent rotating JSONL structured logger with secret redaction and real-time subscriptions.
 * Never writes to process.stdout so Tauri sidecar --ready-json stdout remains strictly pure.
 */
export class OrbitLogger {
  readonly dir: string;
  readonly logsDir: string;
  readonly filePath: string;
  private readonly maxMemoryEntries: number;
  private readonly maxFileBytes: number;
  private readonly maxRotatedFiles: number;
  private readonly mirrorToStderr: boolean;
  private readonly getSecrets?: () => string[];

  private minLevel: LogLevel;
  private fd: number | null = null;
  private currentFileBytes = 0;
  private nextId = 1;
  private entries: LogEntry[] = [];
  private stats: LogStats = emptyStats();
  private readonly subscribers = new Set<(event: LogStreamEvent) => void>();

  constructor(opts: OrbitLoggerOptions) {
    this.dir = path.resolve(opts.dir);
    this.logsDir = path.join(this.dir, "logs");
    const filename = opts.filename?.trim() || "orbit.log.jsonl";
    this.filePath = path.join(this.logsDir, filename);
    this.minLevel = opts.minLevel ?? "info";
    this.maxMemoryEntries = Math.max(50, opts.maxMemoryEntries ?? DEFAULT_MAX_MEMORY_ENTRIES);
    this.maxFileBytes = Math.max(256, opts.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES);
    this.maxRotatedFiles = Math.max(0, opts.maxRotatedFiles ?? DEFAULT_MAX_ROTATED_FILES);
    this.mirrorToStderr = Boolean(opts.mirrorToStderr);
    this.getSecrets = opts.getSecrets;
  }

  init(): void {
    if (!fs.existsSync(this.logsDir)) {
      fs.mkdirSync(this.logsDir, { recursive: true, mode: 0o700 });
    }

    this.hydrateFromFile();
    this.openActiveFile();
  }

  private openActiveFile(): void {
    this.closeFd();
    this.fd = fs.openSync(
      this.filePath,
      fs.constants.O_CREAT | fs.constants.O_WRONLY | fs.constants.O_APPEND,
      0o600
    );
    try {
      this.currentFileBytes = fs.statSync(this.filePath).size;
    } catch {
      this.currentFileBytes = 0;
    }
  }

  private hydrateFromFile(): void {
    if (!fs.existsSync(this.filePath)) return;
    try {
      const content = fs.readFileSync(this.filePath, "utf8");
      if (!content.trim()) return;
      const lines = content.split("\n");
      const parsed: LogEntry[] = [];
      let maxSeenId = 0;

      for (const raw of lines) {
        const trimmed = raw.trim();
        if (!trimmed) continue;
        try {
          const obj = JSON.parse(trimmed) as Partial<LogEntry>;
          if (
            typeof obj.id === "number" &&
            typeof obj.ts === "string" &&
            isValidLogLevel(obj.level) &&
            typeof obj.category === "string" &&
            typeof obj.message === "string"
          ) {
            const entry: LogEntry = {
              id: obj.id,
              ts: obj.ts,
              level: obj.level,
              category: obj.category,
              message: obj.message,
              ...(typeof obj.source === "string" && obj.source ? { source: obj.source } : {}),
              ...(typeof obj.sessionId === "string" && obj.sessionId ? { sessionId: obj.sessionId } : {}),
              ...(obj.meta && typeof obj.meta === "object" && !Array.isArray(obj.meta)
                ? { meta: obj.meta as Record<string, unknown> }
                : {}),
            };
            parsed.push(entry);
            if (entry.id > maxSeenId) maxSeenId = entry.id;
          }
        } catch {
          // Tolerate malformed or truncated trailing line
        }
      }

      const tail = parsed.slice(-this.maxMemoryEntries);
      this.entries = tail;
      this.stats = emptyStats();
      for (const e of tail) {
        this.stats[e.level] += 1;
        this.stats.total += 1;
      }
      this.nextId = maxSeenId + 1;
    } catch {
      // Ignore read errors on startup hydration
    }
  }

  getMinLevel(): LogLevel {
    return this.minLevel;
  }

  setMinLevel(level: LogLevel): void {
    this.minLevel = level;
  }

  private sanitizeText(raw: string): string {
    const extraSecrets = this.getSecrets?.();
    return redactSensitiveText(raw, {
      extraSecrets,
      redactPaths: false,
    });
  }

  private sanitizeMeta(meta?: Record<string, unknown>): Record<string, unknown> | undefined {
    if (!meta || Object.keys(meta).length === 0) return undefined;
    const extraSecrets = this.getSecrets?.();
    const cleaned = redactSensitiveValue(meta, {
      extraSecrets,
      redactPaths: false,
    });
    return cleaned && typeof cleaned === "object" && !Array.isArray(cleaned)
      ? (cleaned as Record<string, unknown>)
      : undefined;
  }

  private rotateFiles(nextLineBytes: number): void {
    if (this.maxRotatedFiles <= 0) return;
    if (this.currentFileBytes + nextLineBytes <= this.maxFileBytes) return;

    this.closeFd();

    const ext = path.extname(this.filePath) || ".jsonl";
    const stem = this.filePath.slice(0, this.filePath.length - ext.length);
    const rotatedPath = (idx: number) => `${stem}.${idx}${ext}`;

    for (let idx = this.maxRotatedFiles; idx >= 1; idx -= 1) {
      const target = rotatedPath(idx);
      const source = idx === 1 ? this.filePath : rotatedPath(idx - 1);
      if (idx === this.maxRotatedFiles && fs.existsSync(target)) {
        try {
          fs.unlinkSync(target);
        } catch {}
      }
      if (fs.existsSync(source)) {
        try {
          fs.renameSync(source, target);
        } catch {}
      }
    }

    this.openActiveFile();
  }

  log(
    level: LogLevel,
    category: string,
    message: string,
    opts?: {
      source?: string;
      sessionId?: string;
      meta?: Record<string, unknown>;
    }
  ): LogEntry | null {
    if (LOG_LEVEL_WEIGHT[level] < LOG_LEVEL_WEIGHT[this.minLevel]) {
      return null;
    }

    const cleanCategory = category.trim() || "general";
    const cleanMessage = this.sanitizeText(message);
    const cleanSource = opts?.source ? this.sanitizeText(opts.source) : undefined;
    const cleanMeta = this.sanitizeMeta(opts?.meta);

    const entry: LogEntry = {
      id: this.nextId++,
      ts: new Date().toISOString(),
      level,
      category: cleanCategory,
      message: cleanMessage,
      ...(cleanSource ? { source: cleanSource } : {}),
      ...(opts?.sessionId ? { sessionId: opts.sessionId } : {}),
      ...(cleanMeta ? { meta: cleanMeta } : {}),
    };

    if (this.entries.length >= this.maxMemoryEntries) {
      const removed = this.entries.shift();
      if (removed) {
        this.stats[removed.level] = Math.max(0, this.stats[removed.level] - 1);
        this.stats.total = Math.max(0, this.stats.total - 1);
      }
    }

    this.entries.push(entry);
    this.stats[entry.level] += 1;
    this.stats.total += 1;

    const line = JSON.stringify(entry) + "\n";
    const lineBuf = Buffer.from(line, "utf8");
    if (this.fd !== null) {
      try {
        this.rotateFiles(lineBuf.byteLength);
        if (this.fd !== null) {
          fs.writeSync(this.fd, lineBuf);
          this.currentFileBytes += lineBuf.byteLength;
        }
      } catch {
        // Disk logging must never crash server operation
      }
    }

    if (this.mirrorToStderr) {
      try {
        process.stderr.write(`[${entry.level.toUpperCase()}][${entry.category}] ${entry.message}\n`);
      } catch {}
    }

    const snapshotStats = this.getStats();
    for (const sub of this.subscribers) {
      try {
        sub({ type: "entry", entry, stats: snapshotStats });
      } catch {}
    }

    return entry;
  }

  debug(
    category: string,
    message: string,
    opts?: { source?: string; sessionId?: string; meta?: Record<string, unknown> }
  ): LogEntry | null {
    return this.log("debug", category, message, opts);
  }

  info(
    category: string,
    message: string,
    opts?: { source?: string; sessionId?: string; meta?: Record<string, unknown> }
  ): LogEntry | null {
    return this.log("info", category, message, opts);
  }

  warn(
    category: string,
    message: string,
    opts?: { source?: string; sessionId?: string; meta?: Record<string, unknown> }
  ): LogEntry | null {
    return this.log("warn", category, message, opts);
  }

  error(
    category: string,
    message: string,
    opts?: { source?: string; sessionId?: string; meta?: Record<string, unknown> }
  ): LogEntry | null {
    return this.log("error", category, message, opts);
  }

  private filterEntries(opts: LogQueryOptions = {}): LogEntry[] {
    const searchLower = opts.search?.trim().toLowerCase() || "";
    const minWeight = opts.minLevel ? LOG_LEVEL_WEIGHT[opts.minLevel] : 0;

    return this.entries.filter((entry) => {
      if (opts.level && entry.level !== opts.level) return false;
      if (minWeight > 0 && LOG_LEVEL_WEIGHT[entry.level] < minWeight) return false;
      if (opts.category && opts.category !== "all" && entry.category !== opts.category) {
        return false;
      }
      if (opts.sessionId && entry.sessionId !== opts.sessionId) return false;
      if (typeof opts.sinceId === "number" && entry.id <= opts.sinceId) return false;
      if (searchLower) {
        const hay = [
          entry.message,
          entry.category,
          entry.source || "",
          entry.meta ? JSON.stringify(entry.meta) : "",
        ]
          .join("\n")
          .toLowerCase();
        if (!hay.includes(searchLower)) return false;
      }
      return true;
    });
  }

  query(opts: LogQueryOptions = {}): LogQueryResult {
    const filtered = this.filterEntries(opts);
    const limit = Math.max(1, Math.min(2000, opts.limit ?? 200));
    const sliced = filtered.slice(-limit);
    return {
      entries: sliced,
      total: filtered.length,
      nextId: this.nextId,
      stats: this.getStats(),
      filePath: this.filePath,
      fileSizeBytes: this.getFileSizeBytes(),
      minLevel: this.minLevel,
    };
  }

  exportJsonl(opts: LogQueryOptions = {}): string {
    const entries = this.filterEntries(opts);
    return entries.map((e) => JSON.stringify(e)).join("\n") + (entries.length > 0 ? "\n" : "");
  }

  exportText(opts: LogQueryOptions = {}): string {
    const entries = this.filterEntries(opts);
    return (
      entries
        .map((e) => {
          const src = e.source ? ` (${e.source})` : "";
          const meta = e.meta ? ` ${JSON.stringify(e.meta)}` : "";
          return `${e.ts} [${e.level.toUpperCase()}] [${e.category}]${src} ${e.message}${meta}`;
        })
        .join("\n") + (entries.length > 0 ? "\n" : "")
    );
  }

  getStats(): LogStats {
    return { ...this.stats };
  }

  getFileSizeBytes(): number {
    return this.currentFileBytes;
  }

  subscribe(listener: (event: LogStreamEvent) => void): () => void {
    this.subscribers.add(listener);
    return () => {
      this.subscribers.delete(listener);
    };
  }

  clear(): void {
    this.entries = [];
    this.stats = emptyStats();

    if (fs.existsSync(this.logsDir)) {
      this.closeFd();
      try {
        fs.writeFileSync(this.filePath, "", { mode: 0o600 });
      } catch {}
      this.openActiveFile();
    }

    const clearedStats = this.getStats();
    for (const sub of this.subscribers) {
      try {
        sub({ type: "cleared", stats: clearedStats });
      } catch {}
    }

    this.info("system", "Log buffer and active log file cleared");
  }

  private closeFd(): void {
    if (this.fd !== null) {
      try {
        fs.closeSync(this.fd);
      } catch {}
      this.fd = null;
    }
  }

  close(): void {
    this.closeFd();
    this.subscribers.clear();
  }
}

export function setupLogsWebSocket(
  server: FastifyInstance,
  ctx: {
    token: string;
    orbitLogger: OrbitLogger;
  }
): void {
  server.get("/ws/logs", { websocket: true }, (socket: WebSocket, req) => {
    const query = (req.query || {}) as { t?: string };
    const authHeader = req.headers["x-orbit-token"] || req.headers.authorization;
    const providedToken =
      query.t ||
      (typeof authHeader === "string"
        ? authHeader.replace(/^Bearer\s+/i, "")
        : undefined);

    if (providedToken !== ctx.token) {
      socket.close(4001, "Unauthorized");
      return;
    }

    const sendJson = (payload: Record<string, unknown>) => {
      if (socket.readyState !== socket.OPEN) return;
      try {
        socket.send(JSON.stringify(payload));
      } catch {}
    };

    const snap = ctx.orbitLogger.query({ limit: 300 });
    sendJson({ type: "snapshot", ...snap });

    const off = ctx.orbitLogger.subscribe((ev) => {
      if (ev.type === "entry") {
        sendJson({ type: "entry", entry: ev.entry, stats: ev.stats });
      } else if (ev.type === "cleared") {
        sendJson({ type: "cleared", stats: ev.stats });
      }
    });

    socket.on("close", () => {
      off();
    });
  });
}
