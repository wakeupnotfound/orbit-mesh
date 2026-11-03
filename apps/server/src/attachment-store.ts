import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import type { Attachment } from "@orbit/protocol";

export interface AttachmentStoreOptions {
  orbitHome: string;
}

export class AttachmentStore {
  readonly orbitHome: string;
  readonly baseDir: string;
  private readonly metaMap = new Map<string, Attachment & { filePath: string; sessionId: string }>();

  constructor(opts: AttachmentStoreOptions) {
    this.orbitHome = path.resolve(opts.orbitHome);
    this.baseDir = path.join(this.orbitHome, "attachments");
  }

  init(): void {
    if (!fs.existsSync(this.baseDir)) {
      try {
        fs.mkdirSync(this.baseDir, { recursive: true, mode: 0o700 });
      } catch {}
    }
  }

  /**
   * S2-2.1: Save an attachment with strict limits (20MB single file, sanitized filename, sha256 deduplication).
   */
  async saveAttachment(
    sessionId: string,
    filename: string,
    data: Buffer,
    mimeType: string
  ): Promise<Attachment> {
    const MAX_SINGLE_FILE = 20 * 1024 * 1024; // 20 MB
    if (data.length > MAX_SINGLE_FILE) {
      throw new Error(`File "${filename}" exceeds maximum size limit of 20MB (${(data.length / 1024 / 1024).toFixed(1)}MB)`);
    }

    // Sanitize filename
    const cleanName = path.basename(filename).replace(/[^a-zA-Z0-9._-]/g, "_");
    const ext = path.extname(cleanName).toLowerCase() || (mimeType.includes("png") ? ".png" : mimeType.includes("jpeg") ? ".jpg" : ".bin");
    const sha256 = createHash("sha256").update(data).digest("hex");

    const sessionDir = path.join(this.baseDir, sessionId);
    if (!fs.existsSync(sessionDir)) {
      fs.mkdirSync(sessionDir, { recursive: true, mode: 0o700 });
    }

    const filePath = path.join(sessionDir, `${sha256}${ext}`);
    if (!fs.existsSync(filePath)) {
      fs.writeFileSync(filePath, data, { mode: 0o600 });
    }

    const isImage = mimeType.startsWith("image/");
    const id = `att_${Date.now()}_${randomBytes(4).toString("hex")}`;

    const attachment: Attachment = {
      id,
      name: cleanName || `file${ext}`,
      mime: mimeType,
      size: data.length,
      kind: isImage ? "image" : "file",
      sha256,
      filePath,
      url: `/api/attachments/${id}`,
    };

    this.metaMap.set(id, {
      ...attachment,
      filePath,
      sessionId,
    });

    return attachment;
  }

  getAttachment(id: string): { meta: Attachment; filePath: string } | null {
    const item = this.metaMap.get(id);
    if (!item || !fs.existsSync(item.filePath)) {
      return null;
    }
    return {
      meta: {
        id: item.id,
        name: item.name,
        mime: item.mime,
        size: item.size,
        kind: item.kind,
        sha256: item.sha256,
        url: item.url,
      },
      filePath: item.filePath,
    };
  }

  cleanupSession(sessionId: string): void {
    const sessionDir = path.join(this.baseDir, sessionId);
    if (fs.existsSync(sessionDir)) {
      try {
        fs.rmSync(sessionDir, { recursive: true, force: true });
      } catch {}
    }
    for (const [id, item] of this.metaMap.entries()) {
      if (item.sessionId === sessionId) {
        this.metaMap.delete(id);
      }
    }
  }

  /**
   * S2-9: GC orphaned attachments from non-active sessions
   */
  gcOrphans(activeSessionIds: Set<string>): number {
    if (!fs.existsSync(this.baseDir)) return 0;
    let removed = 0;
    try {
      const entries = fs.readdirSync(this.baseDir, { withFileTypes: true });
      for (const ent of entries) {
        if (ent.isDirectory() && !activeSessionIds.has(ent.name)) {
          fs.rmSync(path.join(this.baseDir, ent.name), { recursive: true, force: true });
          removed++;
        }
      }
    } catch {}
    return removed;
  }
}
