import fs from "node:fs";
import path from "node:path";
import { randomBytes, createHash } from "node:crypto";
import type { ServerFrame } from "@orbit/protocol";

export type JournalFrame = Exclude<
  ServerFrame,
  { type: "snapshot" } | { type: "hello" } | { type: "history" }
>;

export interface JournalRecord {
  seq: number;
  ts: string;
  bootId: string;
  sessionId: string;
  frame: JournalFrame;
}

export interface JournalOptions {
  dir?: string;
  filename?: string;
  storeMode?: "full" | "metadata";
  logger?: boolean;
}

export class JournalStore {
  readonly dir: string;
  readonly filePath: string;
  readonly bootId: string;
  readonly storeMode: "full" | "metadata";
  private fd: number | null = null;
  private uncommittedCount = 0;
  private syncTimer: NodeJS.Timeout | null = null;
  isReplaying = false; // S4 guard: do not write during replay

  constructor(opts: JournalOptions = {}) {
    this.dir = opts.dir ? path.resolve(opts.dir) : path.resolve(".orbit");
    const filename = opts.filename || "events.jsonl";
    this.filePath = path.join(this.dir, filename);
    this.bootId = `boot-${Date.now()}-${randomBytes(4).toString("hex")}`;
    this.storeMode = opts.storeMode || "full";
  }

  /**
   * Initialize journal directory and file with 0600 permissions (S5).
   */
  init(): void {
    if (!fs.existsSync(this.dir)) {
      try {
        fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      } catch (err: any) {
        // Fallback to local .orbit if system dir has permission constraint
        const fallback = path.resolve(".orbit");
        if (this.dir !== fallback) {
          (this as any).dir = fallback;
          (this as any).filePath = path.join(fallback, path.basename(this.filePath));
          fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
        } else {
          throw err;
        }
      }
    }

    // Open append-only with 0o600 mode
    this.fd = fs.openSync(
      this.filePath,
      fs.constants.O_CREAT | fs.constants.O_WRONLY | fs.constants.O_APPEND,
      0o600
    );

    // Periodic fsync every 1000ms (S3)
    this.syncTimer = setInterval(() => {
      this.flushSync();
    }, 1000);
    this.syncTimer.unref();
  }

  /**
   * S3: Crash-consistent recovery.
   * Reads valid records, tolerating and discarding an incomplete trailing line from process kill.
   */
  readValidRecords(): { records: JournalRecord[]; maxSeq: number } {
    if (!fs.existsSync(this.filePath)) {
      return { records: [], maxSeq: 0 };
    }

    const content = fs.readFileSync(this.filePath, "utf8");
    if (!content.trim()) {
      return { records: [], maxSeq: 0 };
    }

    const lines = content.split("\n");
    const records: JournalRecord[] = [];
    let lastSeq = 0;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!.trim();
      if (!line) continue;

      try {
        const parsed = JSON.parse(line) as JournalRecord;
        if (typeof parsed.seq !== "number" || !parsed.frame) {
          continue;
        }

        // Validate strictly increasing sequence
        if (parsed.seq <= lastSeq) {
          console.warn(
            `[journal] Sequence rollback detected at line ${i + 1} (seq ${parsed.seq} <= ${lastSeq}); truncating corrupted history`
          );
          break;
        }

        // S2-1: Migration fallback for legacy journals missing sessionId
        if (!parsed.sessionId) {
          parsed.sessionId = "sess_legacy";
        }

        lastSeq = parsed.seq;
        records.push(parsed);
      } catch (err: any) {
        // Tolerates incomplete trailing line (crash consistency)
        if (i === lines.length - 1 || i === lines.length - 2) {
          console.warn(
            `[journal] Discarded incomplete trailing line from crash: ${line.slice(0, 80)}...`
          );
        } else {
          console.warn(
            `[journal] Corrupted line ${i + 1} encountered in journal: ${line.slice(0, 60)}...`
          );
        }
      }
    }

    return { records, maxSeq: lastSeq };
  }

  /**
   * B2: Append frame to journal.
   * Rejects snapshot / hello / history frames (only journals facts).
   */
  appendFrame(seq: number, frame: ServerFrame, sessionId?: string): void {
    if (this.isReplaying) {
      return; // S4: Never write back during replay
    }

    if (
      frame.type === "snapshot" ||
      frame.type === "hello" ||
      frame.type === "history"
    ) {
      return;
    }

    if (this.fd === null) {
      this.init();
    }

    let frameToRecord = frame;
    // S5: Support metadata-only mode for sensitive deployments
    if (this.storeMode === "metadata" && frame.type === "event") {
      frameToRecord = this.sanitizeFrameForMetadata(frame);
    }

    const resolvedSession = sessionId || (frame as any).sessionId || "sess_legacy";
    const record: JournalRecord = {
      seq,
      ts: new Date().toISOString(),
      bootId: this.bootId,
      sessionId: resolvedSession,
      frame: frameToRecord,
    };

    const line = JSON.stringify(record) + "\n";
    fs.writeSync(this.fd!, line);
    this.uncommittedCount++;

    // S3: Sync every 20 writes or periodically
    if (this.uncommittedCount >= 20) {
      this.flushSync();
    }
  }

  private sanitizeFrameForMetadata(
    frame: JournalFrame & { type: "event" }
  ): JournalFrame {
    const ev = frame.payload;
    if (ev.type === "text.delta") {
      const hash = createHash("sha1").update(ev.text).digest("hex").slice(0, 8);
      return {
        v: 1,
        seq: frame.seq,
        type: "event",
        payload: {
          ...ev,
          text: `[metadata_only: ${ev.text.length} chars, sha1=${hash}]`,
        },
      };
    }
    return frame;
  }

  flushSync(): void {
    if (this.fd !== null && this.uncommittedCount > 0) {
      try {
        fs.fdatasyncSync(this.fd);
        this.uncommittedCount = 0;
      } catch {
        // Ignore sync errors
      }
    }
  }

  close(): void {
    if (this.syncTimer) {
      clearInterval(this.syncTimer);
      this.syncTimer = null;
    }
    this.flushSync();
    if (this.fd !== null) {
      try {
        fs.closeSync(this.fd);
      } catch {}
      this.fd = null;
    }
  }
}
