import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  HARNESS_CATALOG,
  HarnessKindSchema,
  getHarnessMeta,
} from "@orbit/protocol";
import { AcpAdapter } from "@orbit/adapter-acp";
import { DshAdapter } from "@orbit/adapter-dsh";
import { PtyAdapter } from "@orbit/adapter-pty";
import {
  createAdapterForHarness,
  resolveDefaultHarnessConfig,
} from "../src/harness-factory.js";
import { bootServer } from "../src/boot.js";

describe("Multi-Harness Catalog, Adapter Factory & Runtime Hot-Registration", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const d of tempDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it("defines 23+ unique, valid harnesses covering flagship, domestic, open-source, IDE, and custom categories", () => {
    expect(HARNESS_CATALOG.length).toBeGreaterThanOrEqual(23);
    const ids = new Set<string>();
    const categories = new Set<string>();

    for (const entry of HARNESS_CATALOG) {
      expect(ids.has(entry.id)).toBe(false);
      ids.add(entry.id);
      categories.add(entry.category);

      expect(HarnessKindSchema.safeParse(entry.id).success).toBe(true);
      expect(entry.name.trim().length).toBeGreaterThan(0);
      expect(entry.defaultCommand.trim().length).toBeGreaterThan(0);
      expect(entry.defaultModel.trim().length).toBeGreaterThan(0);
      expect(entry.envKeys.apiKey.trim().length).toBeGreaterThan(0);
      expect(entry.envKeys.baseUrl.trim().length).toBeGreaterThan(0);
    }

    for (const expectedId of [
      "claude-code",
      "codex",
      "gemini",
      "grok",
      "dsh",
      "qwen-code",
      "kimi",
      "qoder",
      "opencode",
      "aider",
      "cline",
      "goose",
      "kilo",
      "openclaw",
      "hermes",
      "pi",
      "cursor",
      "copilot",
      "kiro",
      "amp",
      "droid",
      "auggie",
      "pty",
    ]) {
      expect(getHarnessMeta(expectedId)).toBeDefined();
    }

    expect(categories).toEqual(
      new Set(["flagship", "domestic", "open-source", "ide", "custom"])
    );
  });

  it("routes each catalog harness to the right adapter transport and supports explicit overrides", () => {
    const claudeAd = createAdapterForHarness(
      "claude-code",
      resolveDefaultHarnessConfig("claude-code")
    );
    expect(claudeAd).toBeInstanceOf(AcpAdapter);

    const dshAd = createAdapterForHarness("dsh", resolveDefaultHarnessConfig("dsh"));
    expect(dshAd).toBeInstanceOf(DshAdapter);

    for (const ptyId of [
      "gemini",
      "grok",
      "qwen-code",
      "kimi",
      "qoder",
      "opencode",
      "aider",
      "cline",
      "goose",
      "kilo",
      "cursor",
      "copilot",
      "kiro",
      "amp",
      "droid",
      "auggie",
      "pi",
      "pty",
    ]) {
      const ad = createAdapterForHarness(ptyId, resolveDefaultHarnessConfig(ptyId));
      expect(ad).toBeInstanceOf(PtyAdapter);
    }

    // Explicit transport override from ACP to PTY
    const overridden = createAdapterForHarness("codex", {
      command: "codex",
      args: ["exec", "{prompt}"],
      transport: "pty",
    });
    expect(overridden).toBeInstanceOf(PtyAdapter);
  });

  it("exposes category/transport metadata in /api/config/harnesses and hot-registers a popular PTY harness seat at runtime", async () => {
    const journalDir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-hc-j-"));
    const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-hc-w-"));
    tempDirs.push(journalDir, wsDir);

    const instance = await bootServer({
      config: {
        server: { host: "127.0.0.1", port: 0, token: "hc-token" },
        harnesses: {
          gemini: {
            command: process.execPath,
            args: [
              "-e",
              "console.log('GEMINI_HOT_OK:' + (process.argv[1] || '').slice(0, 30));",
              "{prompt}",
            ],
            versionCommand: [process.execPath, "-e", "console.log('1.2.3')"],
            transport: "pty",
            ptyMode: "one-shot",
          },
        },
        seats: [],
        dispatcher: { globalConcurrency: 4, maxQueuePerSeat: 8 },
      },
      // Bypass auto-discovery with adaptersOverride initially empty to prove POST /api/seats hot-registers
      adaptersOverride: new Map(),
      journalDir,
      logger: false,
    });

    const baseUrl = await instance.server.listen({ host: "127.0.0.1", port: 0 });
    const headers = {
      Authorization: "Bearer hc-token",
      "Content-Type": "application/json",
    };

    try {
      const cfgRes = await fetch(`${baseUrl}/api/config/harnesses`, { headers });
      expect(cfgRes.status).toBe(200);
      const cfgData: any = await cfgRes.json();
      expect(cfgData.harnesses.length).toBe(HARNESS_CATALOG.length);

      const geminiItem = cfgData.harnesses.find((h: any) => h.id === "gemini");
      expect(geminiItem.category).toBe("flagship");
      expect(geminiItem.transport).toBe("pty");
      expect(geminiItem.installed).toBe(true);
      expect(geminiItem.cliVersion).toBe("1.2.3");

      // Hot-register & add seat without restarting server
      const addSeatRes = await fetch(`${baseUrl}/api/seats`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          seatId: "agent://gemini/worker-1",
          harness: "gemini",
          cwd: wsDir,
          role: "worker",
          label: "gemini-worker",
        }),
      });
      expect(addSeatRes.status).toBe(201);
      const seatData: any = await addSeatRes.json();
      expect(seatData.seatId).toBe("agent://gemini/worker-1");
      expect(instance.registry.getAdapter("gemini")).toBeInstanceOf(PtyAdapter);
    } finally {
      await instance.shutdown();
    }
  });
});
