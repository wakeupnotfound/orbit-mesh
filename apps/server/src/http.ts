import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import path from "node:path";
import os from "node:os";
import fs, { existsSync, readFileSync, writeFileSync } from "node:fs";
import type {
  Dispatcher,
  EventBus,
  SeatEntry,
  SeatRegistry,
  TaskRecord,
  TaskRouter,
} from "@orbit/orchestrator";
import {
  getHarnessMeta,
  HARNESS_CATALOG,
  redactSensitiveText,
  type ServerFrame,
} from "@orbit/protocol";
import type { StoreState } from "@orbit/projection";
import type { OrbitConfig } from "./config.js";
import type { SessionStore } from "./session-store.js";
import type { AttachmentStore } from "./attachment-store.js";
import { toSeatView } from "./views.js";
import { HarnessVersionService, KNOWN_HARNESSES } from "./version.js";
import {
  createAdapterForHarness,
  resolveDefaultHarnessConfig,
} from "./harness-factory.js";
import type { GroupContextTracker } from "./group-chat.js";
import {
  commitGitChanges,
  discardGitPaths,
  getGitFileDiff,
  getGitLog,
  getGitStatus,
  stageGitPaths,
  WorkspacePathError,
} from "./workspace-git.js";
import { listWorkspaceFiles, readWorkspaceFile } from "./workspace-files.js";
import { detectWorkspaceScripts, execWorkspaceCommand } from "./workspace-runner.js";
import {
  createGitWorktree,
  listGitWorktrees,
  mergeGitWorktree,
  removeGitWorktree,
  resolveValidatedWorktreePath,
  WorktreeConflictError,
} from "./workspace-worktree.js";
import {
  getCliPresetStatuses,
  PtyCommandNotFoundError,
  type PtySessionManager,
} from "./workspace-pty.js";
import type { LogLevel, OrbitLogger } from "./logger.js";

export interface HttpContext {
  registry: SeatRegistry;
  router: TaskRouter;
  dispatcher: Dispatcher;
  bus: EventBus;
  token: string;
  webDistPath: string;
  config: OrbitConfig;
  sessionStore: SessionStore;
  attachmentStore: AttachmentStore;
  availableHarnesses?: Set<string>;
  configPath?: string;
  getProjection?: (sessionId?: string) => StoreState;
  emitAuthoritativeFrame?: (frame: ServerFrame, sessionId?: string) => void;
  compactSessionNotes?: Map<string, string>;
  groupContext?: GroupContextTracker;
  ptyManager?: PtySessionManager;
  seatWorktrees?: Map<string, string>;
  orbitLogger?: OrbitLogger;
  getSecrets?: () => string[];
}

function maskApiKeyPreview(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.length <= 6) return "••••••••";
  return `${trimmed.slice(0, 3)}••••••••`;
}

const HARNESS_ENV_KEYS: Record<
  string,
  {
    apiKey: string;
    baseUrl: string;
    modelKeys?: string[];
  }
> = Object.fromEntries(
  HARNESS_CATALOG.map((entry) => [
    entry.id,
    {
      apiKey: entry.envKeys.apiKey,
      baseUrl: entry.envKeys.baseUrl,
      ...(entry.envKeys.modelKeys ? { modelKeys: entry.envKeys.modelKeys } : {}),
    },
  ])
);

function patchHarnessEnv(
  env: Record<string, string | undefined>,
  harness: string,
  patch: { cleanKey?: string; cleanBase?: string; cleanModel?: string },
  options: { allowEmpty?: boolean } = {}
): void {
  const keys = HARNESS_ENV_KEYS[harness] ?? { apiKey: "API_KEY", baseUrl: "BASE_URL" };
  if (patch.cleanKey !== undefined && (options.allowEmpty || patch.cleanKey.length > 0)) {
    env[keys.apiKey] = patch.cleanKey;
    if (harness === "codex" && (patch.cleanKey.startsWith("AIza") || (options.allowEmpty && patch.cleanKey === ""))) {
      env.GEMINI_API_KEY = patch.cleanKey;
    }
  }
  if (patch.cleanBase !== undefined && (options.allowEmpty || patch.cleanBase.length > 0)) {
    env[keys.baseUrl] = patch.cleanBase;
  }
  if (patch.cleanModel && keys.modelKeys) {
    for (const modelKey of keys.modelKeys) {
      env[modelKey] = patch.cleanModel;
    }
  }
}

function unpackEnvTemplate(value: unknown): string {
  if (typeof value !== "string") return "";
  if (value.startsWith("${") && value.includes(":-")) {
    return value.split(":-")[1]?.replace(/\}$/, "") || "";
  }
  return value.startsWith("${") ? "" : value;
}

function normalizeEndpointUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    const pathname = parsed.pathname.replace(/\/+$/, "");
    return `${parsed.origin.toLowerCase()}${pathname}${parsed.search}`;
  } catch {
    return trimmed.replace(/\/+$/, "");
  }
}

function readConfiguredHarnessCredentials(
  harness: string,
  ctx: HttpContext
): { apiKey: string; baseUrl: string; model: string } {
  const hConfig = ctx.config.harnesses[harness];
  const env = hConfig?.env || {};
  const meta = getHarnessMeta(harness);
  const keys = HARNESS_ENV_KEYS[harness] ?? { apiKey: "API_KEY", baseUrl: "BASE_URL" };

  let rawKey = env[keys.apiKey] || process.env[keys.apiKey] || "";
  if (!rawKey && meta?.envKeys.extraApiKeys) {
    for (const extraKey of meta.envKeys.extraApiKeys) {
      rawKey = env[extraKey] || process.env[extraKey] || "";
      if (rawKey) break;
    }
  }
  const rawBase = env[keys.baseUrl] || process.env[keys.baseUrl] || "";
  let model = hConfig?.model || "";
  if (!model && keys.modelKeys) {
    for (const mk of keys.modelKeys) {
      if (env[mk]) {
        model = env[mk]!;
        break;
      }
    }
  }

  return {
    apiKey: unpackEnvTemplate(rawKey),
    baseUrl: unpackEnvTemplate(rawBase),
    model,
  };
}

function resolveModelEndpointAuth(
  body: { harness: string; model?: string; apiKey?: string; baseUrl?: string },
  ctx: HttpContext
): {
  testUrl: string;
  headers: Record<string, string>;
  resolvedKey: string;
  resolvedBaseUrl: string;
  resolvedModel: string;
} {
  const configured = readConfiguredHarnessCredentials(body.harness, ctx);
  const explicitKey = body.apiKey?.trim() || "";
  const callerBaseUrl = body.baseUrl?.trim() || "";
  const configuredBaseUrl = configured.baseUrl.trim();

  // Never forward stored API keys to a caller-supplied baseUrl that differs from configured hConfig baseUrl
  const baseMatchesConfigured =
    callerBaseUrl.length > 0 &&
    configuredBaseUrl.length > 0 &&
    normalizeEndpointUrl(callerBaseUrl) === normalizeEndpointUrl(configuredBaseUrl);

  const resolvedKey = explicitKey
    ? explicitKey
    : !callerBaseUrl || baseMatchesConfigured
    ? configured.apiKey
    : "";

  const resolvedBaseUrl = callerBaseUrl || configuredBaseUrl;
  const resolvedModel = body.model?.trim() || configured.model || "";

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  let testUrl = "";
  const apiStyle = getHarnessMeta(body.harness)?.apiStyle ?? "openai";

  if (apiStyle === "anthropic") {
    const cleanBase = (resolvedBaseUrl || "https://api.anthropic.com").replace(/\/+$/, "");
    testUrl = cleanBase.includes("/v1") ? `${cleanBase}/models` : `${cleanBase}/v1/models`;
    if (resolvedKey) {
      headers["x-api-key"] = resolvedKey;
      headers["Authorization"] = `Bearer ${resolvedKey}`;
    }
    headers["anthropic-version"] = "2023-06-01";
  } else if (apiStyle === "gemini") {
    const cleanBase = (resolvedBaseUrl || "https://generativelanguage.googleapis.com/v1beta").replace(/\/+$/, "");
    testUrl = cleanBase.includes("/models") ? cleanBase : `${cleanBase}/models`;
    if (resolvedKey) {
      headers["x-goog-api-key"] = resolvedKey;
    }
  } else if (apiStyle === "deepseek") {
    const cleanBase = (resolvedBaseUrl || "https://api.deepseek.com").replace(/\/+$/, "");
    testUrl = cleanBase.includes("/models") ? cleanBase : `${cleanBase}/models`;
    if (resolvedKey) {
      headers["Authorization"] = `Bearer ${resolvedKey}`;
    }
  } else {
    const cleanBase = (resolvedBaseUrl || "https://api.openai.com/v1").replace(/\/+$/, "");
    testUrl = cleanBase.includes("/models") ? cleanBase : `${cleanBase}/models`;
    if (resolvedKey) {
      headers["Authorization"] = `Bearer ${resolvedKey}`;
    }
  }

  return { testUrl, headers, resolvedKey, resolvedBaseUrl, resolvedModel };
}

async function cancelSeatTasks(
  ctx: HttpContext,
  seatId: string,
  reason: string
): Promise<void> {
  const pending = ctx.dispatcher
    .listTasks()
    .filter((t) => (t.state === "running" || t.state === "queued") && t.envelope.to === seatId);
  for (const task of pending) {
    await ctx.dispatcher.cancel(task.envelope.taskId, reason).catch(() => {});
  }
}

function syncHarnessDisabledInJson(
  json: Record<string, any>,
  harnessId: string,
  disabled: boolean,
  fallbackCfg?: { command: string; args?: string[]; model?: string; env?: Record<string, string> }
): void {
  if (!json.harnesses || typeof json.harnesses !== "object") {
    json.harnesses = {};
  }
  if (!json.harnesses[harnessId] || typeof json.harnesses[harnessId] !== "object") {
    json.harnesses[harnessId] = {
      command: fallbackCfg?.command || harnessId,
      args: fallbackCfg?.args ?? [],
      ...(fallbackCfg?.model ? { model: fallbackCfg.model } : {}),
      ...(fallbackCfg?.env ? { env: fallbackCfg.env } : {}),
    };
  }
  json.harnesses[harnessId].disabled = disabled;
  if (!disabled && Array.isArray(json.seats)) {
    for (const s of json.seats) {
      if (s && s.harness === harnessId && s.disabled) {
        s.disabled = false;
      }
    }
  }
}

async function applyHarnessDisabledState(
  ctx: HttpContext,
  versionService: HarnessVersionService,
  harnessId: string,
  disabled: boolean
): Promise<string[]> {
  const harnessCfg = ctx.config.harnesses[harnessId];
  if (harnessCfg) {
    harnessCfg.disabled = disabled;
  }
  if (!disabled) {
    for (const s of ctx.config.seats) {
      if (s.harness === harnessId && s.disabled) {
        s.disabled = false;
      }
    }
  }
  versionService.syncConfigState(ctx.config);

  const matchingSeats = ctx.registry.list().filter((s) => s.harness === harnessId);
  const updatedSeats: string[] = [];
  for (const seat of matchingSeats) {
    if (disabled) {
      await cancelSeatTasks(ctx, seat.seatId, `Harness ${harnessId} was disabled`);
    }
    ctx.registry.setDisabled(seat.seatId, disabled);
    updatedSeats.push(seat.seatId);
  }
  return updatedSeats;
}

function syncClaudeConfigDirSettings(
  claudeConfigDir: string | undefined,
  patch: { model?: string; baseUrl?: string; apiKey?: string; allowEmptyKey?: boolean }
): void {
  if (!claudeConfigDir) return;
  const resolved = path.resolve(claudeConfigDir);
  const globalClaudeDir = path.join(os.homedir(), ".claude");
  // Never mutate user's personal ~/.claude/settings.json; only sync isolated Orbit sandboxes
  if (resolved === globalClaudeDir || !existsSync(resolved)) {
    return;
  }
  const settingsPath = path.join(resolved, "settings.json");
  try {
    const existing = existsSync(settingsPath)
      ? JSON.parse(readFileSync(settingsPath, "utf8"))
      : {};
    if (existing && typeof existing === "object") {
      if (patch.model) {
        existing.model = patch.model;
      }
      if (!existing.env || typeof existing.env !== "object") {
        existing.env = {};
      }
      if (patch.baseUrl !== undefined && patch.baseUrl.length > 0) {
        existing.env.ANTHROPIC_BASE_URL = patch.baseUrl;
      }
      if (patch.apiKey !== undefined && (patch.allowEmptyKey || patch.apiKey.length > 0)) {
        existing.env.ANTHROPIC_API_KEY = patch.apiKey;
      }
      if (patch.model) {
        existing.env.ANTHROPIC_MODEL = patch.model;
        existing.env.ANTHROPIC_DEFAULT_MODEL = patch.model;
        existing.env.ANTHROPIC_SMALL_FAST_MODEL = patch.model;
        existing.env.ANTHROPIC_DEFAULT_HAIKU_MODEL = patch.model;
      }
      writeFileSync(settingsPath, JSON.stringify(existing, null, 2), "utf8");
    }
  } catch (err: any) {
    console.warn(`[config] Failed syncing settings to ${settingsPath}: ${err.message}`);
  }
}

function resolveWritableConfigPaths(configPath?: string): string[] {
  if (configPath) {
    return [configPath];
  }
  if (process.env.VITEST) {
    return [];
  }
  const candidates = [
    path.resolve("./orbit.config.json"),
    path.resolve("../../orbit.config.json"),
  ].filter((p) => existsSync(p));
  if (candidates.length === 0) {
    return [path.resolve("./orbit.config.json")];
  }
  return Array.from(new Set(candidates));
}

function mutateConfigFiles(
  paths: string[],
  mutator: (json: Record<string, any>) => void,
  options: { onlyIfExists?: boolean } = {}
): void {
  for (const confPath of paths) {
    if (options.onlyIfExists && !existsSync(confPath)) {
      continue;
    }
    try {
      const json: Record<string, any> = existsSync(confPath)
        ? JSON.parse(readFileSync(confPath, "utf8"))
        : {};
      mutator(json);
      writeFileSync(confPath, JSON.stringify(json, null, 2), "utf8");
    } catch (err: any) {
      console.warn(`[config] Failed writing to ${confPath}: ${err.message}`);
    }
  }
}

export function setupHttpRoutes(
  server: FastifyInstance,
  ctx: HttpContext
): void {
  const versionService = new HarnessVersionService();

  // Authentication check helper
  const verifyToken = (req: FastifyRequest, reply: FastifyReply): boolean => {
    const query = req.query as { t?: string };
    const authHeader = req.headers["x-orbit-token"] || req.headers.authorization;
    const provided =
      query?.t ||
      (typeof authHeader === "string"
        ? authHeader.replace(/^Bearer\s+/i, "")
        : undefined);

    if (provided !== ctx.token) {
      reply.status(401).send({ error: "Unauthorized: invalid token" });
      return false;
    }
    return true;
  };

  // 0. GET /api/bootstrap (F3-6: strictly requires same-origin browser request)
  server.get("/api/bootstrap", async (req, reply) => {
    const origin = req.headers.origin || req.headers.referer;
    if (!origin) {
      reply.status(403).send({ error: "Forbidden: Origin or Referer header required for bootstrap" });
      return;
    }

    try {
      const url = new URL(origin);
      const host = url.hostname;
      const allowedHosts = new Set(["localhost", "127.0.0.1", "::1", ctx.config.server.host]);
      if (!allowedHosts.has(host)) {
        reply.status(403).send({ error: "Forbidden: cross-origin access disallowed" });
        return;
      }
    } catch {
      reply.status(403).send({ error: "Forbidden: invalid origin or referer header" });
      return;
    }

    return {
      token: ctx.token,
      wsPath: `/ws?t=${ctx.token}`,
      seats: ctx.registry.list().map(toSeatView),
      harnesses: Array.from(ctx.availableHarnesses || []),
      sessions: ctx.sessionStore.list(false),
      activeSession: ctx.sessionStore.getActive(),
    };
  });

  // 1. GET /healthz (unauthenticated)
  server.get("/healthz", async () => {
    const seats = ctx.registry.list();
    return {
      status: "ok",
      uptime: process.uptime(),
      seats: seats.map((s) => ({
        seatId: s.seatId,
        harness: s.harness,
        status: s.status,
      })),
      stats: ctx.dispatcher.stats(),
    };
  });

  // 2. GET /api/state (authenticated)
  server.get("/api/state", async (req, reply) => {
    if (!verifyToken(req, reply)) return;

    return {
      serverId: "orbit-mesh-server",
      seats: ctx.registry.list().map(toSeatView),
      lastSeq: ctx.bus.lastSeq,
      stats: ctx.dispatcher.stats(),
    };
  });

  // 3. POST /api/send (authenticated)
  server.post("/api/send", async (req, reply) => {
    if (!verifyToken(req, reply)) return;

    const body = req.body as { text?: string; sessionId?: string; attachments?: string[] };
    if (!body?.text || typeof body.text !== "string") {
      reply.status(400).send({ error: "Missing text in body" });
      return;
    }

    const leadSeat = ctx.registry.list().find((s) => s.role === "lead");
    if (!leadSeat) {
      reply.status(503).send({ error: "No lead seat available" });
      return;
    }
    if (leadSeat.disabled) {
      reply.status(403).send({ error: `主 Agent (${leadSeat.seatId}) 当前已被禁用，请先启用` });
      return;
    }

    const sessionId = body.sessionId || ctx.sessionStore.getActive().id;
    const attIds = body.attachments || [];
    const attachments = attIds.map((id) => ctx.attachmentStore.getAttachment(id)?.meta).filter(Boolean);

    try {
      const envelope = ctx.router.createTask({
        from: "agent://user/console",
        to: leadSeat.seatId,
        intent: "ask",
        goal: body.text,
        parentTaskId: null,
        sessionId,
        attachments: attachments.length > 0 ? (attachments as any) : undefined,
      });

      const record: TaskRecord = {
        envelope,
        parentTaskId: null,
        state: "queued",
        createdAt: envelope.createdAt,
      };
      ctx.router.registerTaskRecord(record);

      await ctx.dispatcher.submit(record);

      reply.status(202).send({
        taskId: envelope.taskId,
        state: "queued",
      });
    } catch (err: any) {
      reply.status(500).send({ error: err.message });
    }
  });

  // 4. GET /api/harnesses (unauthenticated, lazy version inspection)
  server.get("/api/harnesses", async () => {
    const views = await versionService.getHarnessViews(ctx.config, ctx.registry, false);
    return {
      harnesses: views,
    };
  });

  // 4.1 POST /api/harnesses/refresh (authenticated, forces fresh version probe & hot-registers newly installed CLIs)
  server.post("/api/harnesses/refresh", async (req, reply) => {
    if (!verifyToken(req, reply)) return;
    const views = await versionService.getHarnessViews(ctx.config, ctx.registry, true);
    for (const v of views) {
      if (v.status === "ok" && !ctx.config.harnesses[v.id]?.disabled && !ctx.registry.getAdapter(v.id)) {
        const cfg = ctx.config.harnesses[v.id] ?? resolveDefaultHarnessConfig(v.id);
        const adapter = createAdapterForHarness(v.id, cfg, { secrets: ctx.getSecrets?.() });
        ctx.registry.registerAdapter(v.id, adapter);
        adapter.onEvent((event) => ctx.bus.emit(event));
        ctx.availableHarnesses?.add(v.id);
      }
    }
    return {
      harnesses: views,
    };
  });

  // 4.1.1 PATCH /api/harnesses/:id (authenticated, enable or disable a harness and sync matching seats)
  server.patch("/api/harnesses/:id", async (req, reply) => {
    if (!verifyToken(req, reply)) return;

    const { id } = req.params as { id: string };
    const harnessId = decodeURIComponent(id);
    const body = (req.body ?? {}) as { disabled?: unknown };

    if (typeof body.disabled !== "boolean") {
      reply.status(400).send({ error: "disabled must be a boolean" });
      return;
    }
    const nextDisabled = body.disabled;

    const knownMeta = KNOWN_HARNESSES.find((h) => h.id === harnessId);
    const matchingSeats = ctx.registry.list().filter((s) => s.harness === harnessId);
    const registeredAdapter = ctx.registry.getAdapter(harnessId);
    let harnessCfg = ctx.config.harnesses[harnessId];

    if (!harnessCfg) {
      if (!knownMeta && matchingSeats.length === 0 && !registeredAdapter) {
        reply.status(404).send({ error: `Unknown harness: ${harnessId}` });
        return;
      }

      const views = await versionService.getHarnessViews(ctx.config, ctx.registry, false);
      const view = views.find((v) => v.id === harnessId);
      const isInstalled = Boolean(
        view?.status === "ok" ||
        view?.cliVersion ||
        view?.adapterVersion ||
        matchingSeats.length > 0 ||
        registeredAdapter
      );

      if (!isInstalled) {
        reply.status(400).send({
          error: `Harness "${harnessId}" 未在当前设备安装，只能操作已安装的 Harness`,
        });
        return;
      }

      harnessCfg = resolveDefaultHarnessConfig(harnessId);
      ctx.config.harnesses[harnessId] = harnessCfg;
    }

    if (!nextDisabled && !ctx.registry.getAdapter(harnessId)) {
      const hotAdapter = createAdapterForHarness(harnessId, harnessCfg, {
        resolvedEnv: harnessCfg.env,
        secrets: ctx.getSecrets?.(),
      });
      ctx.registry.registerAdapter(harnessId, hotAdapter);
      hotAdapter.onEvent((event) => ctx.bus.emit(event));
      ctx.availableHarnesses?.add(harnessId);
    }

    mutateConfigFiles(resolveWritableConfigPaths(ctx.configPath), (json) => {
      syncHarnessDisabledInJson(json, harnessId, nextDisabled, harnessCfg);
    });

    const updatedSeats = await applyHarnessDisabledState(ctx, versionService, harnessId, nextDisabled);

    reply.send({
      ok: true,
      harness: harnessId,
      disabled: nextDisabled,
      updatedSeats,
    });
  });

  // 4.2 GET /api/config/harnesses (inspect harness models, keys, baseUrls, and install status)
  server.get("/api/config/harnesses", async (req) => {
    const query = (req.query || {}) as { installed?: string };
    const views = await versionService.getHarnessViews(ctx.config, ctx.registry, false);
    const seats = ctx.registry.list();

    const results = KNOWN_HARNESSES.map((meta) => {
      const hConfig = ctx.config.harnesses[meta.id];
      const creds = readConfiguredHarnessCredentials(meta.id, ctx);
      const model = creds.model || meta.defaultModel;
      const apiKey = creds.apiKey;
      const baseUrl = creds.baseUrl;

      const view = views.find((v) => v.id === meta.id);
      const matchingSeat = seats.find((s) => s.harness === meta.id);
      const isInstalled = Boolean(
        view?.status === "ok" ||
        view?.cliVersion ||
        view?.adapterVersion ||
        matchingSeat
      );

      const hasApiKey = Boolean(apiKey && apiKey.trim().length > 0);
      return {
        id: meta.id,
        name: meta.name,
        category: meta.category,
        transport: view?.transport ?? meta.transport,
        model,
        // Never leak raw secret keys to browser state; pass safe masked preview only.
        apiKey: "",
        maskedApiKey: hasApiKey ? maskApiKeyPreview(apiKey) : "",
        baseUrl,
        hasApiKey,
        configured: Boolean(hConfig),
        disabled: Boolean(hConfig?.disabled),
        installed: isInstalled,
        cliVersion: view?.cliVersion,
        status: view?.status || (isInstalled ? "ok" : "missing"),
      };
    });

    if (query.installed === "true") {
      return { harnesses: results.filter((r) => r.installed) };
    }

    return { harnesses: results };
  });

  // 4.3 POST /api/config/harnesses (save model & API key directly to config file)
  server.post("/api/config/harnesses", async (req, reply) => {
    if (!verifyToken(req, reply)) return;
    const body = req.body as {
      harness: string;
      model?: string;
      apiKey?: string;
      clearApiKey?: boolean;
      baseUrl?: string;
      disabled?: boolean;
    };

    if (!body?.harness) {
      reply.status(400).send({ error: "Harness is required" });
      return;
    }
    if (body.disabled !== undefined && typeof body.disabled !== "boolean") {
      reply.status(400).send({ error: "disabled must be a boolean" });
      return;
    }

    // Check that the harness is installed on this machine
    const views = await versionService.getHarnessViews(ctx.config, ctx.registry, false);
    const view = views.find((v) => v.id === body.harness);
    const matchingSeat = ctx.registry.list().find((s) => s.harness === body.harness);
    const isInstalled = Boolean(
      view?.status === "ok" ||
      view?.cliVersion ||
      view?.adapterVersion ||
      matchingSeat
    );

    if (!isInstalled) {
      reply.status(400).send({
        error: `Harness "${body.harness}" 未在当前设备安装，只能配置已安装的 Harness。请先在「CLI 版本状态」中安装。`,
      });
      return;
    }

    const cleanModel = body.model !== undefined ? body.model.trim() : undefined;
    const rawKeyInput = body.apiKey !== undefined ? body.apiKey.trim() : undefined;
    const cleanKey = body.clearApiKey
      ? ""
      : rawKeyInput && rawKeyInput.length > 0
      ? rawKeyInput
      : undefined;
    const cleanBase = body.baseUrl !== undefined ? body.baseUrl.trim() : undefined;

    const envPatchOpts = { allowEmpty: Boolean(body.clearApiKey) };

    mutateConfigFiles(resolveWritableConfigPaths(ctx.configPath), (json) => {
      if (!json.harnesses) json.harnesses = {};
      if (!json.harnesses[body.harness]) {
        const def = resolveDefaultHarnessConfig(body.harness);
        json.harnesses[body.harness] = {
          command: def.command,
          args: def.args,
          ...(def.versionCommand ? { versionCommand: def.versionCommand } : {}),
          ...(def.transport ? { transport: def.transport } : {}),
        };
      }

      const targetH = json.harnesses[body.harness];
      if (cleanModel !== undefined) {
        targetH.model = cleanModel;
      }
      if (!targetH.env) targetH.env = {};
      patchHarnessEnv(
        targetH.env,
        body.harness,
        { cleanKey, cleanBase, cleanModel },
        envPatchOpts
      );

      // Also update seats with this harness
      if (Array.isArray(json.seats) && cleanModel) {
        for (const s of json.seats) {
          if (s.harness === body.harness) {
            s.model = cleanModel;
          }
        }
      }
      if (typeof body.disabled === "boolean") {
        syncHarnessDisabledInJson(json, body.harness, body.disabled, targetH);
      }
    });

    // Update in-memory config, process environment, and adapter profile env
    patchHarnessEnv(
      process.env as Record<string, string | undefined>,
      body.harness,
      { cleanKey, cleanBase, cleanModel },
      envPatchOpts
    );

    if (!ctx.config.harnesses[body.harness]) {
      ctx.config.harnesses[body.harness] = resolveDefaultHarnessConfig(body.harness);
    }
    const h = ctx.config.harnesses[body.harness]!;
    if (cleanModel !== undefined) h.model = cleanModel;
    if (!h.env) h.env = {};
    patchHarnessEnv(
      h.env,
      body.harness,
      { cleanKey, cleanBase, cleanModel },
      envPatchOpts
    );

    if (!ctx.registry.getAdapter(body.harness) && isInstalled) {
      const hotAdapter = createAdapterForHarness(body.harness, h, {
        resolvedEnv: h.env,
        secrets: ctx.getSecrets?.(),
      });
      ctx.registry.registerAdapter(body.harness, hotAdapter);
      hotAdapter.onEvent((event) => ctx.bus.emit(event));
      if (!h.disabled) {
        ctx.availableHarnesses?.add(body.harness);
      }
    }
    if (typeof body.disabled === "boolean") {
      await applyHarnessDisabledState(ctx, versionService, body.harness, body.disabled);
    } else {
      versionService.syncConfigState(ctx.config);
    }

    const adapter = ctx.registry.getAdapter(body.harness) as any;
    if (adapter?.profile) {
      if (!adapter.profile.env) adapter.profile.env = {};
      patchHarnessEnv(
        adapter.profile.env,
        body.harness,
        { cleanKey, cleanBase, cleanModel },
        envPatchOpts
      );
    }

    if (body.harness === "claude-code") {
      const resolvedClaudeDir =
        adapter?.profile?.env?.CLAUDE_CONFIG_DIR ||
        h.env.CLAUDE_CONFIG_DIR ||
        process.env.CLAUDE_CONFIG_DIR;
      syncClaudeConfigDirSettings(resolvedClaudeDir, {
        model: cleanModel,
        baseUrl: cleanBase,
        apiKey: cleanKey,
        allowEmptyKey: Boolean(body.clearApiKey),
      });
    }

    // Update live seats and reload idle seats (especially persistent ACP processes) so new model/key takes effect immediately
    const reloadedSeats: string[] = [];
    const busySeats: string[] = [];
    const reloadErrors: Array<{ seatId: string; error: string }> = [];

    for (const seat of ctx.registry.list()) {
      if (seat.harness !== body.harness) continue;

      if (cleanModel) {
        seat.model = cleanModel;
      }
      if (seat.handle?.spec) {
        if (cleanModel) {
          seat.handle.spec.model = cleanModel;
        }
        if (!seat.handle.spec.env) seat.handle.spec.env = {};
        patchHarnessEnv(
          seat.handle.spec.env,
          body.harness,
          { cleanKey, cleanBase, cleanModel },
          envPatchOpts
        );
      }

      const activeTaskId = ctx.dispatcher.currentTaskOfSeat(seat.seatId);
      const isBusy =
        Boolean(activeTaskId) ||
        seat.status === "working" ||
        seat.status === "waiting";

      if (isBusy) {
        // Mark for automatic hot-reload via dispatcher.onSeatIdle once the active task settles
        seat.pendingReload = true;
        if (activeTaskId && seat.status === "idle") {
          seat.status = "working";
        }
        busySeats.push(seat.seatId);
        ctx.registry.onSeatChange?.(seat);
        continue;
      }

      seat.pendingReload = false;

      if (
        !h.disabled &&
        !seat.disabled &&
        adapter &&
        seat.handle &&
        typeof adapter.dispose === "function" &&
        typeof adapter.createSeat === "function"
      ) {
        const nextSpec = {
          ...seat.handle.spec,
          ...(cleanModel ? { model: cleanModel } : {}),
          env: {
            ...(seat.handle.spec.env || {}),
            ...(adapter.profile?.env || {}),
          },
        };
        try {
          await adapter.dispose(seat.handle).catch(() => {});
          const newHandle = await adapter.createSeat(nextSpec);
          seat.handle = newHandle;
          seat.status = "idle";
          seat.lastSeenAt = new Date().toISOString();
          reloadedSeats.push(seat.seatId);
        } catch (err: any) {
          seat.status = "error";
          seat.lastSeenAt = new Date().toISOString();
          reloadErrors.push({ seatId: seat.seatId, error: err?.message || String(err) });
        }
        ctx.registry.onSeatChange?.(seat);
      } else {
        if (!h.disabled && !seat.disabled && seat.status === "error") {
          seat.status = "idle";
          seat.lastSeenAt = new Date().toISOString();
        }
        ctx.registry.onSeatChange?.(seat);
      }
    }

    const message =
      reloadedSeats.length > 0
        ? `配置已更新并重载 ${reloadedSeats.length} 个 Agent 座位`
        : busySeats.length > 0
        ? `配置已保存，运行中的座位 (${busySeats.join(", ")}) 将在当前任务结束后生效`
        : "配置已更新并保存";

    return {
      ok: reloadErrors.length === 0,
      message,
      reloadedSeats,
      busySeats,
      ...(reloadErrors.length > 0 ? { reloadErrors } : {}),
    };
  });

  const PRESET_MODELS: Record<string, string[]> = Object.fromEntries(
    HARNESS_CATALOG.map((entry) => [entry.id, [...entry.recommendedModels]])
  );

  const extractModelsFromJson = (json: any): string[] => {
    if (!json) return [];
    let rawList: any[] = [];
    if (Array.isArray(json.data)) {
      rawList = json.data;
    } else if (Array.isArray(json.models)) {
      rawList = json.models;
    } else if (Array.isArray(json)) {
      rawList = json;
    }

    const ids = rawList
      .map((item) => {
        if (typeof item === "string") return item;
        const rawId = item?.id || item?.name || item?.model || item?.display_name;
        if (typeof rawId === "string") {
          return rawId.replace(/^models\//, "");
        }
        return null;
      })
      .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
      .map((id) => id.trim());

    return Array.from(new Set(ids));
  };

  // 4.4 POST /api/models/test (probe connection & measure latency)
  server.post("/api/models/test", async (req, reply) => {
    if (!verifyToken(req, reply)) return;

    const body = (req.body || {}) as {
      harness?: string;
      model?: string;
      apiKey?: string;
      baseUrl?: string;
    };

    if (!body.harness) {
      reply.status(400).send({ error: "Harness is required" });
      return;
    }

    const { testUrl, headers, resolvedModel } = resolveModelEndpointAuth(
      { harness: body.harness, model: body.model, apiKey: body.apiKey, baseUrl: body.baseUrl },
      ctx
    );

    const startTime = Date.now();
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);

      const res = await fetch(testUrl, {
        method: "GET",
        headers,
        signal: controller.signal,
      }).finally(() => clearTimeout(timer));

      const latencyMs = Date.now() - startTime;

      if (res.ok) {
        const json = await res.json().catch(() => null);
        const parsedModels = extractModelsFromJson(json);
        return reply.send({
          ok: true,
          latencyMs,
          status: res.status,
          message: `连接成功 (${res.status} OK)`,
          model: resolvedModel,
          models: parsedModels.length > 0 ? parsedModels : undefined,
        });
      } else {
        const errText = await res.text().catch(() => "");
        let errMsg = `HTTP ${res.status}`;
        try {
          const errJson = JSON.parse(errText);
          errMsg = errJson.error?.message || errJson.message || errMsg;
        } catch {
          if (errText.length > 0 && errText.length < 150) errMsg = errText;
        }
        return reply.send({
          ok: false,
          latencyMs,
          status: res.status,
          error: errMsg,
          model: resolvedModel,
        });
      }
    } catch (err: any) {
      const latencyMs = Date.now() - startTime;
      const isTimeout = err.name === "AbortError";
      return reply.send({
        ok: false,
        latencyMs,
        status: 0,
        error: isTimeout ? "请求超时 (6000ms)" : (err.message || "网络连接失败"),
        model: resolvedModel,
      });
    }
  });

  // 4.5 POST /api/models/list (fetch model list from endpoint or return presets)
  server.post("/api/models/list", async (req, reply) => {
    if (!verifyToken(req, reply)) return;

    const body = (req.body || {}) as {
      harness?: string;
      apiKey?: string;
      baseUrl?: string;
    };

    if (!body.harness) {
      reply.status(400).send({ error: "Harness is required" });
      return;
    }

    const { testUrl, headers } = resolveModelEndpointAuth(
      { harness: body.harness, apiKey: body.apiKey, baseUrl: body.baseUrl },
      ctx
    );

    const presets = PRESET_MODELS[body.harness] || [];

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);

      const res = await fetch(testUrl, {
        method: "GET",
        headers,
        signal: controller.signal,
      }).finally(() => clearTimeout(timer));

      if (res.ok) {
        const json = await res.json().catch(() => null);
        const parsed = extractModelsFromJson(json);
        if (parsed.length > 0) {
          return reply.send({
            ok: true,
            models: parsed,
            source: "live",
            count: parsed.length,
          });
        }
      }

      const errText = await res.text().catch(() => "");
      return reply.send({
        ok: false,
        models: presets,
        source: "presets",
        error: `HTTP ${res.status}: ${errText.slice(0, 100) || "未返回模型列表"}`,
      });
    } catch (err: any) {
      return reply.send({
        ok: false,
        models: presets,
        source: "presets",
        error: err.name === "AbortError" ? "连接超时" : (err.message || "请求失败"),
      });
    }
  });

  // S2-2: Sessions API
  // GET /api/sessions (unauthenticated or authenticated)
  server.get("/api/sessions", async () => {
    return {
      sessions: ctx.sessionStore.list(false),
    };
  });

  // POST /api/sessions (S2-2, S2-11, S2-13, S2-14)
  server.post("/api/sessions", async (req, reply) => {
    const body = req.body as {
      title?: string;
      workspace?: string;
      inheritMemory?: boolean;
      inheritedSessionId?: string;
    };

    const targetWorkspace = body?.workspace
      ? path.resolve(body.workspace)
      : ctx.sessionStore.defaultWorkspace;

    // S2-14: Conflict rule: If any task is running, forbid changing workspace or resetting
    const runningTasks = ctx.dispatcher.listTasks().filter((t) => t.state === "running");
    if (runningTasks.length > 0) {
      reply.status(409).send({
        error: "当前有正在执行的任务，完成后才能切换工作区或新建会话",
      });
      return;
    }

    const newSession = ctx.sessionStore.create({
      title: body?.title,
      workspace: targetWorkspace,
      inheritedSessionId: body?.inheritMemory
        ? body.inheritedSessionId || ctx.sessionStore.getActive().id
        : undefined,
    });

    // S2-11: 1:1 mapping (Strategy A) resets harness sessions unless inheritMemory is true
    try {
      if (!body?.inheritMemory) {
        await ctx.registry.resetAllSeats({ cwd: targetWorkspace });
      } else if (body?.workspace) {
        await ctx.registry.resetAllSeats({ cwd: targetWorkspace });
      }
    } catch (err: any) {
      console.warn(`[sessions] Warning: Failed to reset seats during session creation: ${err.message}`);
    }

    reply.status(201).send(newSession);
  });

  // PATCH /api/sessions/:id
  server.patch("/api/sessions/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = req.body as { title?: string; archived?: boolean };
    const updated = ctx.sessionStore.update(id, body);
    if (!updated) {
      reply.status(404).send({ error: "Session not found" });
      return;
    }
    reply.status(200).send(updated);
  });

  // POST /api/sessions/:id/cancel (pause / cancel thinking)
  server.post("/api/sessions/:id/cancel", async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body as { reason?: string }) || {};
    const reason = body.reason || "用户手动暂停思考";

    const activeTasks = ctx.dispatcher
      .listTasks()
      .filter(
        (t) =>
          (!t.envelope.sessionId || t.envelope.sessionId === id) &&
          (t.state === "running" || t.state === "queued")
      );

    for (const task of activeTasks) {
      await ctx.dispatcher.cancel(task.envelope.taskId, reason);
    }

    const leadSeat = ctx.registry.list().find((s) => s.role === "lead");
    if (leadSeat) {
      const leadTaskId = ctx.dispatcher.currentTaskOfSeat(leadSeat.seatId);
      if (leadTaskId) {
        await ctx.dispatcher.cancel(leadTaskId, reason);
      }
    }

    reply.status(200).send({ ok: true, cancelled: activeTasks.length });
  });

  // POST /api/sessions/:id/compact (summarize recent context, reset CLI seat contexts, keep continuity)
  server.post("/api/sessions/:id/compact", async (req, reply) => {
    const { id } = req.params as { id: string };
    const sess = ctx.sessionStore.get(id);
    if (!sess) {
      reply.status(404).send({ error: "Session not found" });
      return;
    }

    const activeTasks = ctx.dispatcher
      .listTasks()
      .filter(
        (t) =>
          (!t.envelope.sessionId || t.envelope.sessionId === id) &&
          (t.state === "running" || t.state === "queued")
      );
    if (activeTasks.length > 0) {
      reply.status(409).send({
        error: "当前仍有任务运行中，请先停止或等待完成后再压缩上下文",
      });
      return;
    }

    const extraSecrets = ctx.getSecrets ? ctx.getSecrets() : [ctx.token];
    const proj = ctx.getProjection?.(id);
    const recentMsgs = (proj?.messages || [])
      .filter((m) => (m.channel === "user" || m.channel === "assistant") && Boolean(m.text?.trim()))
      .slice(-8);

    const snippets = recentMsgs.map((m) => {
      const role = m.channel === "user" ? "用户" : m.sender || "Agent";
      const clean = redactSensitiveText((m.text || "").replace(/\s+/g, " ").trim(), {
        extraSecrets,
      }).slice(0, 180);
      return `- ${role}: ${clean}`;
    });

    const digest =
      snippets.length > 0
        ? snippets.join("\n")
        : `- 工作区: ${path.basename(sess.workspace || process.cwd()) || "~"}（尚无历史消息）`;

    ctx.compactSessionNotes?.set(id, digest);
    ctx.groupContext?.resetSession(id);

    try {
      await ctx.registry.resetAllSeats();
    } catch (err: any) {
      console.warn(`[compact] Warning resetting seats: ${err?.message || String(err)}`);
    }

    const seq = ctx.bus.nextSeq();
    const noticeText = [
      "已完成上下文压缩：已清空底层 Agent 历史上下文窗口并生成轻量摘要（将在下一条指令时自动注入续接）：",
      "",
      digest,
    ].join("\n");

    ctx.emitAuthoritativeFrame?.(
      {
        v: 1,
        seq,
        sessionId: id,
        type: "chat",
        payload: {
          id: `sys_compact_${seq}`,
          sessionId: id,
          sender: "System",
          channel: "system",
          text: redactSensitiveText(noticeText, { extraSecrets }),
          timestamp: new Date().toISOString().slice(11, 19),
        },
      },
      id
    );

    reply.status(200).send({
      ok: true,
      sessionId: id,
      contextUsed: 0,
      summary: digest,
    });
  });

  // DELETE /api/sessions/:id (soft archive)
  server.delete("/api/sessions/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const ok = ctx.sessionStore.archive(id);
    if (!ok) {
      reply.status(404).send({ error: "Session not found" });
      return;
    }
    reply.status(200).send({ ok: true, archived: true });
  });

  // S2-13 & F4-#5: GET /api/fs/dirs?path=<abs>
  server.get("/api/fs/dirs", async (req, reply) => {
    const query = req.query as { path?: string };
    const userHome = path.resolve(process.env.HOME || process.cwd());
    let targetPath = query?.path ? path.resolve(query.path) : userHome;

    if (!existsSync(targetPath)) {
      targetPath = userHome;
    }

    try {
      const st = fs.statSync(targetPath);
      if (!st.isDirectory()) {
        targetPath = path.dirname(targetPath);
      }

      const parent = path.dirname(targetPath);
      const entries = fs.readdirSync(targetPath, { withFileTypes: true });
      const dirs: { name: string; path: string }[] = [];

      for (const ent of entries) {
        if (ent.name.startsWith(".") || ent.name === "node_modules") continue;
        if (ent.isDirectory() && !ent.isSymbolicLink()) {
          dirs.push({
            name: ent.name,
            path: path.join(targetPath, ent.name),
          });
        }
      }

      dirs.sort((a, b) => a.name.localeCompare(b.name));

      return {
        path: targetPath,
        parent: parent !== targetPath ? parent : null,
        dirs,
      };
    } catch (err: any) {
      reply.status(500).send({ error: err.message });
    }
  });

  // S2-13: POST /api/workspaces/validate
  server.post("/api/workspaces/validate", async (req, reply) => {
    const body = req.body as { path?: string };
    if (!body?.path || typeof body.path !== "string") {
      reply.status(400).send({ ok: false, error: "Path is required" });
      return;
    }
    const resolved = path.resolve(body.path);
    if (!existsSync(resolved)) {
      reply.status(200).send({ ok: false, path: resolved, isGitRepo: false, error: "路径不存在" });
      return;
    }
    try {
      const st = fs.statSync(resolved);
      if (!st.isDirectory()) {
        reply.status(200).send({ ok: false, path: resolved, isGitRepo: false, error: "路径不是一个目录" });
        return;
      }
      let isGitRepo = false;
      let curr = resolved;
      while (curr && curr !== path.dirname(curr)) {
        if (existsSync(path.join(curr, ".git"))) {
          isGitRepo = true;
          break;
        }
        curr = path.dirname(curr);
      }
      reply.status(200).send({ ok: true, path: resolved, isGitRepo });
    } catch (err: any) {
      reply.status(200).send({ ok: false, path: resolved, isGitRepo: false, error: err.message });
    }
  });

  // S2-10: POST /api/seats/:id/reset
  server.post("/api/seats/:id/reset", async (req, reply) => {
    if (!verifyToken(req, reply)) return;
    const { id } = req.params as { id: string };
    const decodedId = decodeURIComponent(id);
    const running = ctx.dispatcher.listTasks().filter((t) => t.state === "running" && t.envelope.to === decodedId);
    if (running.length > 0) {
      reply.status(409).send({ error: "该座位正在执行任务，无法重置记忆" });
      return;
    }
    await ctx.registry.resetSeat(decodedId);
    ctx.groupContext?.resetSeat(decodedId);
    reply.status(200).send({ ok: true });
  });

  // S2-6: Attachments API
  server.post("/api/attachments", async (req, reply) => {
    const query = req.query as { session?: string };
    const sessionId = query?.session || ctx.sessionStore.getActive().id;

    if (typeof (req as any).isMultipart === "function" && (req as any).isMultipart()) {
      const file = await (req as any).file();
      if (!file) {
        reply.status(400).send({ error: "No file uploaded" });
        return;
      }
      const buffer = await file.toBuffer();
      try {
        const attachment = await ctx.attachmentStore.saveAttachment(
          sessionId,
          file.filename,
          buffer,
          file.mimetype
        );
        // S2 P3-3: Strip internal server filePath from public response
        const { filePath: _fp, ...publicAttachment } = attachment;
        reply.status(201).send(publicAttachment);
      } catch (err: any) {
        reply.status(400).send({ error: err.message });
      }
    } else {
      const body = req.body as { filename?: string; mime?: string; base64?: string };
      if (!body?.filename || !body?.base64) {
        reply.status(400).send({ error: "Missing filename or base64 data" });
        return;
      }
      const buffer = Buffer.from(body.base64, "base64");
      try {
        const attachment = await ctx.attachmentStore.saveAttachment(
          sessionId,
          body.filename,
          buffer,
          body.mime || "application/octet-stream"
        );
        // S2 P3-3: Strip internal server filePath from public response
        const { filePath: _fp, ...publicAttachment } = attachment;
        reply.status(201).send(publicAttachment);
      } catch (err: any) {
        reply.status(400).send({ error: err.message });
      }
    }
  });

  server.get("/api/attachments/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const item = ctx.attachmentStore.getAttachment(id);
    if (!item) {
      reply.status(404).send({ error: "Attachment not found" });
      return;
    }
    const stream = fs.createReadStream(item.filePath);
    reply.header("Content-Type", item.meta.mime);
    reply.header("Content-Disposition", `inline; filename="${encodeURIComponent(item.meta.name)}"`);
    return reply.send(stream);
  });

  // 5. POST /api/seats (authenticated)
  server.post("/api/seats", async (req, reply) => {
    if (!verifyToken(req, reply)) return;

    const body = req.body as {
      seatId?: string;
      harness?: string;
      cwd?: string;
      role?: "lead" | "worker";
      label?: string;
      model?: string;
      env?: Record<string, string>;
    };

    if (!body?.seatId || !body?.harness) {
      reply.status(400).send({ error: "Missing required seatId or harness" });
      return;
    }

    if (ctx.registry.get(body.seatId)) {
      reply.status(409).send({ error: `Seat "${body.seatId}" already exists` });
      return;
    }

    if (ctx.config.harnesses[body.harness]?.disabled) {
      reply.status(403).send({
        error: `Harness "${body.harness}" 已被禁用，请先启用`,
      });
      return;
    }

    let adapter = ctx.registry.getAdapter(body.harness);
    if (!adapter) {
      // Attempt runtime hot-registration if this is a known installed CLI harness
      const knownMeta = getHarnessMeta(body.harness);
      if (knownMeta) {
        const views = await versionService.getHarnessViews(ctx.config, ctx.registry, false);
        const view = views.find((v) => v.id === body.harness);
        const cfg = ctx.config.harnesses[body.harness] ?? resolveDefaultHarnessConfig(body.harness);
        if (view?.status === "ok" || Boolean(ctx.config.harnesses[body.harness])) {
          if (!ctx.config.harnesses[body.harness]) {
            ctx.config.harnesses[body.harness] = cfg;
          }
          adapter = createAdapterForHarness(body.harness, cfg, {
            resolvedEnv: cfg.env,
            secrets: ctx.getSecrets?.(),
          });
          ctx.registry.registerAdapter(body.harness, adapter);
          adapter.onEvent((event) => ctx.bus.emit(event));
          ctx.availableHarnesses?.add(body.harness);
        }
      }
    }

    if (!adapter) {
      // F6-P0-1: Do not leak internal "adapter" vocabulary; tell the user what to do next.
      const available = Array.from(ctx.availableHarnesses || []);
      const configuredCount = Object.keys(ctx.config.harnesses).length;
      const hint = configuredCount === 0
        ? "当前服务未配置任何 harness。请在「CLI 版本状态」安装任意支持的工具或配置 orbit.config.json。"
        : `该 harness 未在当前服务中启用。可用: ${available.length > 0 ? available.join(", ") : "(无，配置的 harness 均探测失败)"}。请先在本地安装对应 CLI 或在 orbit.config.json 中配置。`;
      reply.status(400).send({
        error: `Harness "${body.harness}" 未在当前服务配置中`,
        available,
        hint,
      });
      return;
    }

    if (!ctx.availableHarnesses?.has(body.harness)) {
      // F6: configured but probe() failed at startup — fail fast with the reason instead of a
      // cryptic createSeat crash later.
      const available = Array.from(ctx.availableHarnesses || []);
      reply.status(503).send({
        error: `Harness "${body.harness}" 已配置但启动探测失败`,
        available,
        hint: "检查该 harness 的 command 是否可执行、依赖是否安装，然后重启服务。详情见服务端启动日志。",
      });
      return;
    }

    const role = body.role || "worker";
    const cwd = body.cwd || process.cwd();
    const serverHost = ctx.config.server.host;
    const serverPort = (server.server.address() as any)?.port || ctx.config.server.port;
    const mcpUrl = `http://${serverHost}:${serverPort}/mcp?seat=${encodeURIComponent(body.seatId)}&t=${ctx.token}`;
    const mcpServers = [
      {
        type: "http" as const,
        name: "orbit-mesh",
        url: mcpUrl,
        headers: [],
      },
    ];

    const hCfg = ctx.config.harnesses[body.harness];
    const configuredModel = body.model?.trim() || hCfg?.model;
    const mergedEnv: Record<string, string> = {
      ...(hCfg?.env || {}),
      ...(body.env || {}),
    };
    const seatLabel = body.label || body.seatId.split("/").pop();

    try {
      const handle = await adapter.createSeat({
        seatId: body.seatId,
        harness: body.harness as any,
        cwd,
        label: seatLabel,
        ...(configuredModel ? { model: configuredModel } : {}),
        ...(Object.keys(mergedEnv).length > 0 ? { env: mergedEnv } : {}),
        role,
        mcpServers,
      });

      const entry: SeatEntry = {
        seatId: body.seatId,
        harness: body.harness as any,
        role,
        adapterId: body.harness,
        handle,
        status: "idle",
        lastSeenAt: new Date().toISOString(),
        agentName: handle.agentInfo?.name,
        agentVersion: handle.agentInfo?.version,
        label: body.label,
        model: handle.agentInfo?.model || configuredModel,
        cwd,
      };

      ctx.registry.addSeat(entry);

      const seatConfigRecord = {
        seatId: body.seatId,
        harness: body.harness as any,
        role,
        cwd,
        ...(seatLabel ? { label: seatLabel } : {}),
        ...(configuredModel ? { model: configuredModel } : {}),
        ...(body.env && Object.keys(body.env).length > 0 ? { env: body.env } : {}),
      };
      if (!ctx.config.seats.some((s) => s.seatId === body.seatId)) {
        ctx.config.seats.push(seatConfigRecord);
      }
      mutateConfigFiles(
        resolveWritableConfigPaths(ctx.configPath),
        (json) => {
          if (!Array.isArray(json.seats)) {
            json.seats = [];
          }
          if (!json.seats.some((s: any) => s && s.seatId === body.seatId)) {
            json.seats.push(seatConfigRecord);
          }
        },
        { onlyIfExists: true }
      );

      reply.status(201).send(toSeatView(entry));
    } catch (err: any) {
      reply.status(500).send({ error: `Failed to create seat: ${err.message}` });
    }
  });

  // 6. PATCH /api/seats/:id (authenticated)
  server.patch("/api/seats/:id", async (req, reply) => {
    if (!verifyToken(req, reply)) return;

    const { id } = req.params as { id: string };
    const decodedId = decodeURIComponent(id);
    const body = (req.body ?? {}) as { role?: unknown; disabled?: unknown };

    const hasRole = body.role !== undefined;
    const hasDisabled = body.disabled !== undefined;

    if (!hasRole && !hasDisabled) {
      reply.status(400).send({ error: 'Must provide at least one of "role" or "disabled"' });
      return;
    }
    if (hasRole && body.role !== "lead" && body.role !== "worker") {
      reply.status(400).send({ error: 'Role must be "lead" or "worker"' });
      return;
    }
    if (hasDisabled && typeof body.disabled !== "boolean") {
      reply.status(400).send({ error: "disabled must be a boolean" });
      return;
    }

    const seat = ctx.registry.get(decodedId);
    if (!seat) {
      reply.status(404).send({ error: `Seat ${decodedId} not found` });
      return;
    }

    if (hasDisabled && body.disabled === false && ctx.config.harnesses[seat.harness]?.disabled) {
      reply.status(409).send({
        error: `请先启用所属 Harness "${seat.harness}"，再启用该席位`,
      });
      return;
    }

    let roleResult: { previousLead?: string; newLead?: string } | undefined;
    if (hasRole) {
      roleResult = ctx.registry.setRole(decodedId, body.role as "lead" | "worker");
    }
    if (hasDisabled) {
      const nextDisabled = body.disabled as boolean;
      if (nextDisabled) {
        await cancelSeatTasks(ctx, decodedId, `Seat ${decodedId} was disabled`);
      }
      ctx.registry.setDisabled(decodedId, nextDisabled);

      const cfgSeat = ctx.config.seats.find((s) => s.seatId === decodedId);
      if (cfgSeat) {
        cfgSeat.disabled = nextDisabled;
      }
      mutateConfigFiles(
        resolveWritableConfigPaths(ctx.configPath),
        (json) => {
          if (!Array.isArray(json.seats)) return;
          const target = json.seats.find((s: any) => s.seatId === decodedId);
          if (target) {
            target.disabled = nextDisabled;
          }
        },
        { onlyIfExists: true }
      );
    }

    reply.send({
      ok: true,
      ...(roleResult ? { previousLead: roleResult.previousLead, newLead: roleResult.newLead } : {}),
      disabled: Boolean(seat.disabled),
      seat: toSeatView(seat),
    });
  });

  // 7. POST /api/leader (authenticated)
  server.post("/api/leader", async (req, reply) => {
    if (!verifyToken(req, reply)) return;

    const body = req.body as { seatId?: string };
    if (!body?.seatId) {
      reply.status(400).send({ error: "Missing seatId in body" });
      return;
    }

    const seat = ctx.registry.get(body.seatId);
    if (!seat) {
      reply.status(404).send({ error: `Seat ${body.seatId} not found` });
      return;
    }

    const res = ctx.registry.setRole(body.seatId, "lead");
    reply.send({ ok: true, previousLead: res.previousLead, newLead: res.newLead });
  });

  // 8. DELETE /api/seats/:id (authenticated)
  server.delete("/api/seats/:id", async (req, reply) => {
    if (!verifyToken(req, reply)) return;

    const { id } = req.params as { id: string };
    const decodedId = decodeURIComponent(id);

    const seat = ctx.registry.get(decodedId);
    if (!seat) {
      reply.status(404).send({ error: `未找到成员 "${decodedId}"` });
      return;
    }

    const displayName = seat.label || decodedId.split("/").pop() || decodedId;
    if (seat.status === "working" || seat.status === "waiting") {
      reply.status(409).send({
        error: `成员 "${displayName}" 正在执行任务，请先暂停后再移出群聊`,
      });
      return;
    }

    const adapter = ctx.registry.getAdapter(seat.adapterId);
    if (adapter) {
      await adapter.dispose(seat.handle).catch(() => {});
    }

    ctx.groupContext?.resetSeat(decodedId);
    ctx.seatWorktrees?.delete(decodedId);
    ctx.registry.removeSeat(decodedId);

    ctx.config.seats = ctx.config.seats.filter((s) => s.seatId !== decodedId);
    mutateConfigFiles(
      resolveWritableConfigPaths(ctx.configPath),
      (json) => {
        if (Array.isArray(json.seats)) {
          json.seats = json.seats.filter((s: any) => s && s.seatId !== decodedId);
        }
      },
      { onlyIfExists: true }
    );

    reply.send({ ok: true, deleted: decodedId });
  });

  // Developer Workbench APIs (Git Diff Review, Worktrees, File Explorer, PTY Terminal, Quick Runner)
  const resolveWorkspaceFromRequest = (sessionId?: string): string | null => {
    const targetSession = sessionId
      ? ctx.sessionStore.get(sessionId)
      : ctx.sessionStore.getActive();
    const rawWorkspace = targetSession?.workspace;
    if (!rawWorkspace) return null;
    const resolved = path.resolve(rawWorkspace);
    if (!existsSync(resolved)) return null;
    try {
      if (!fs.statSync(resolved).isDirectory()) return null;
    } catch {
      return null;
    }
    return resolved;
  };

  const resolveEffectiveWorkspace = async (
    sessionId?: string,
    worktree?: string
  ): Promise<string | null> => {
    const baseWs = resolveWorkspaceFromRequest(sessionId);
    if (!baseWs) return null;
    if (!worktree || !worktree.trim()) return baseWs;
    return await resolveValidatedWorktreePath(baseWs, worktree);
  };

  const handleWorkspaceRouteError = (reply: FastifyReply, err: unknown) => {
    if (err instanceof WorktreeConflictError) {
      reply.status(409).send({ error: err.message, conflicts: err.conflicts });
      return;
    }
    if (err instanceof WorkspacePathError) {
      reply.status(err.statusCode).send({ error: err.message });
      return;
    }
    const msg = err instanceof Error ? err.message : "Workspace operation failed";
    reply.status(500).send({ error: msg });
  };

  server.get("/api/workspace/git/status", async (req, reply) => {
    if (!verifyToken(req, reply)) return;
    const query = req.query as { session?: string; worktree?: string };
    try {
      const ws = await resolveEffectiveWorkspace(query?.session, query?.worktree);
      if (!ws) {
        reply.status(404).send({ error: "Session workspace not found" });
        return;
      }
      return await getGitStatus(ws);
    } catch (err) {
      handleWorkspaceRouteError(reply, err);
    }
  });

  server.get("/api/workspace/git/diff", async (req, reply) => {
    if (!verifyToken(req, reply)) return;
    const query = req.query as {
      session?: string;
      worktree?: string;
      path?: string;
      scope?: string;
    };
    if (!query?.path) {
      reply.status(400).send({ error: "Missing path query parameter" });
      return;
    }
    const scope =
      query.scope === "unstaged" || query.scope === "staged" || query.scope === "all"
        ? query.scope
        : "all";
    try {
      const ws = await resolveEffectiveWorkspace(query?.session, query?.worktree);
      if (!ws) {
        reply.status(404).send({ error: "Session workspace not found" });
        return;
      }
      return await getGitFileDiff(ws, query.path, scope);
    } catch (err) {
      handleWorkspaceRouteError(reply, err);
    }
  });

  server.post("/api/workspace/git/stage", async (req, reply) => {
    if (!verifyToken(req, reply)) return;
    const body = req.body as {
      sessionId?: string;
      worktree?: string;
      paths?: string[];
      action?: string;
    };
    const action = body?.action === "unstage" ? "unstage" : body?.action === "stage" ? "stage" : null;
    if (!action || !Array.isArray(body?.paths) || body.paths.length === 0) {
      reply.status(400).send({ error: "paths[] and action ('stage' | 'unstage') are required" });
      return;
    }
    try {
      const ws = await resolveEffectiveWorkspace(body?.sessionId, body?.worktree);
      if (!ws) {
        reply.status(404).send({ error: "Session workspace not found" });
        return;
      }
      const res = await stageGitPaths(ws, body.paths, action);
      ctx.orbitLogger?.info("workspace", `Git ${action} (${body.paths.length} paths)`, {
        source: "git",
        sessionId: body?.sessionId,
        meta: { action, count: body.paths.length },
      });
      return res;
    } catch (err) {
      handleWorkspaceRouteError(reply, err);
    }
  });

  server.post("/api/workspace/git/discard", async (req, reply) => {
    if (!verifyToken(req, reply)) return;
    const body = req.body as {
      sessionId?: string;
      worktree?: string;
      paths?: string[];
      includeUntracked?: boolean;
    };
    if (!Array.isArray(body?.paths) || body.paths.length === 0) {
      reply.status(400).send({ error: "paths[] is required" });
      return;
    }
    try {
      const ws = await resolveEffectiveWorkspace(body?.sessionId, body?.worktree);
      if (!ws) {
        reply.status(404).send({ error: "Session workspace not found" });
        return;
      }
      const res = await discardGitPaths(ws, body.paths, Boolean(body.includeUntracked));
      ctx.orbitLogger?.warn("workspace", `Git discard (${body.paths.length} paths)`, {
        source: "git",
        sessionId: body?.sessionId,
        meta: { count: body.paths.length, includeUntracked: Boolean(body.includeUntracked) },
      });
      return res;
    } catch (err) {
      handleWorkspaceRouteError(reply, err);
    }
  });

  server.post("/api/workspace/git/commit", async (req, reply) => {
    if (!verifyToken(req, reply)) return;
    const body = req.body as {
      sessionId?: string;
      worktree?: string;
      message?: string;
      stageAll?: boolean;
    };
    if (!body?.message || typeof body.message !== "string" || !body.message.trim()) {
      reply.status(400).send({ error: "Commit message is required" });
      return;
    }
    try {
      const ws = await resolveEffectiveWorkspace(body?.sessionId, body?.worktree);
      if (!ws) {
        reply.status(404).send({ error: "Session workspace not found" });
        return;
      }
      const res = await commitGitChanges(ws, body.message, Boolean(body.stageAll));
      ctx.orbitLogger?.info("workspace", `Git commit: ${body.message.trim().slice(0, 80)}`, {
        source: "git",
        sessionId: body?.sessionId,
        meta: { stageAll: Boolean(body.stageAll) },
      });
      return res;
    } catch (err) {
      if (err instanceof WorkspacePathError) {
        reply.status(err.statusCode).send({ error: err.message });
        return;
      }
      const msg = err instanceof Error ? err.message : "git commit failed";
      reply.status(400).send({ error: msg });
    }
  });

  server.get("/api/workspace/git/log", async (req, reply) => {
    if (!verifyToken(req, reply)) return;
    const query = req.query as { session?: string; worktree?: string; limit?: string };
    const limit = query?.limit ? Number.parseInt(query.limit, 10) : 20;
    try {
      const ws = await resolveEffectiveWorkspace(query?.session, query?.worktree);
      if (!ws) {
        reply.status(404).send({ error: "Session workspace not found" });
        return;
      }
      return { commits: await getGitLog(ws, limit) };
    } catch (err) {
      handleWorkspaceRouteError(reply, err);
    }
  });

  // ---- Git Worktree Isolation Routes ----
  server.get("/api/workspace/worktrees", async (req, reply) => {
    if (!verifyToken(req, reply)) return;
    const query = req.query as { session?: string };
    const ws = resolveWorkspaceFromRequest(query?.session);
    if (!ws) {
      reply.status(404).send({ error: "Session workspace not found" });
      return;
    }
    try {
      return await listGitWorktrees(ws, ctx.seatWorktrees);
    } catch (err) {
      handleWorkspaceRouteError(reply, err);
    }
  });

  server.post("/api/workspace/worktrees", async (req, reply) => {
    if (!verifyToken(req, reply)) return;
    const body = req.body as {
      sessionId?: string;
      branch?: string;
      baseRef?: string;
      name?: string;
      bindSeatId?: string;
    };
    const ws = resolveWorkspaceFromRequest(body?.sessionId);
    if (!ws) {
      reply.status(404).send({ error: "Session workspace not found" });
      return;
    }
    if (!body?.branch || typeof body.branch !== "string") {
      reply.status(400).send({ error: "branch is required" });
      return;
    }

    if (body.bindSeatId) {
      const seat = ctx.registry.get(body.bindSeatId);
      if (!seat) {
        reply.status(404).send({ error: `Seat "${body.bindSeatId}" not found` });
        return;
      }
      if (seat.status === "working" || seat.status === "waiting") {
        reply.status(409).send({ error: "该席位正在执行任务，请暂停后再绑定 Worktree" });
        return;
      }
    }

    try {
      const created = await createGitWorktree(ws, {
        branch: body.branch,
        baseRef: body.baseRef,
        name: body.name,
      });

      if (body.bindSeatId) {
        await ctx.registry.resetSeat(body.bindSeatId, { cwd: created.path });
        ctx.groupContext?.resetSeat(body.bindSeatId);
        ctx.seatWorktrees?.set(body.bindSeatId, created.path);
        created.seatId = body.bindSeatId;
      }

      ctx.orbitLogger?.info("workspace", `Worktree created (${body.branch})`, {
        source: body.bindSeatId || "worktree",
        sessionId: body?.sessionId,
        meta: { branch: body.branch, path: created.path },
      });
      reply.status(201).send({ ok: true, worktree: created });
    } catch (err) {
      handleWorkspaceRouteError(reply, err);
    }
  });

  server.post("/api/workspace/worktrees/bind", async (req, reply) => {
    if (!verifyToken(req, reply)) return;
    const body = req.body as {
      sessionId?: string;
      seatId?: string;
      worktreePath?: string | null;
    };
    const ws = resolveWorkspaceFromRequest(body?.sessionId);
    if (!ws) {
      reply.status(404).send({ error: "Session workspace not found" });
      return;
    }
    if (!body?.seatId) {
      reply.status(400).send({ error: "seatId is required" });
      return;
    }
    const seat = ctx.registry.get(body.seatId);
    if (!seat) {
      reply.status(404).send({ error: `Seat "${body.seatId}" not found` });
      return;
    }
    if (seat.status === "working" || seat.status === "waiting") {
      reply.status(409).send({ error: "该席位正在执行任务，请暂停后再切换 Worktree" });
      return;
    }

    try {
      if (body.worktreePath && body.worktreePath.trim()) {
        const validated = await resolveValidatedWorktreePath(ws, body.worktreePath);
        await ctx.registry.resetSeat(body.seatId, { cwd: validated });
        ctx.groupContext?.resetSeat(body.seatId);
        ctx.seatWorktrees?.set(body.seatId, validated);
        return { ok: true, seatId: body.seatId, worktreePath: validated };
      }
      await ctx.registry.resetSeat(body.seatId, { cwd: ws });
      ctx.groupContext?.resetSeat(body.seatId);
      ctx.seatWorktrees?.delete(body.seatId);
      return { ok: true, seatId: body.seatId, worktreePath: null };
    } catch (err) {
      handleWorkspaceRouteError(reply, err);
    }
  });

  server.post("/api/workspace/worktrees/merge", async (req, reply) => {
    if (!verifyToken(req, reply)) return;
    const body = req.body as {
      sessionId?: string;
      worktreePath?: string;
      strategy?: "merge" | "squash";
      commitMessage?: string;
      cleanup?: boolean;
    };
    const ws = resolveWorkspaceFromRequest(body?.sessionId);
    if (!ws) {
      reply.status(404).send({ error: "Session workspace not found" });
      return;
    }
    if (!body?.worktreePath) {
      reply.status(400).send({ error: "worktreePath is required" });
      return;
    }

    const targetCanonical = path.resolve(body.worktreePath);
    if (body.cleanup && ctx.seatWorktrees) {
      for (const [seatId, boundPath] of ctx.seatWorktrees.entries()) {
        if (path.resolve(boundPath) === targetCanonical || fs.realpathSync(boundPath) === (() => { try { return fs.realpathSync(targetCanonical); } catch { return targetCanonical; } })()) {
          const seat = ctx.registry.get(seatId);
          if (seat && (seat.status === "working" || seat.status === "waiting")) {
            reply.status(409).send({ error: `席位 "${seatId}" 正在该 Worktree 中运行，无法清理` });
            return;
          }
        }
      }
    }

    try {
      if (body.cleanup && ctx.seatWorktrees) {
        const targetReal = (() => { try { return fs.realpathSync(targetCanonical); } catch { return targetCanonical; } })();
        for (const [seatId, boundPath] of Array.from(ctx.seatWorktrees.entries())) {
          const boundReal = (() => { try { return fs.realpathSync(boundPath); } catch { return boundPath; } })();
          if (boundReal === targetReal) {
            await ctx.registry.resetSeat(seatId, { cwd: ws }).catch(() => {});
            ctx.seatWorktrees.delete(seatId);
          }
        }
      }
      const res = await mergeGitWorktree(ws, body.worktreePath, {
        strategy: body.strategy,
        commitMessage: body.commitMessage,
        cleanup: Boolean(body.cleanup),
      });
      ctx.orbitLogger?.info("workspace", `Worktree merged (${res.sourceBranch} -> ${res.targetBranch})`, {
        source: "worktree",
        sessionId: body?.sessionId,
        meta: { strategy: body.strategy || "merge", cleanup: Boolean(body.cleanup) },
      });
      return res;
    } catch (err) {
      if (err instanceof WorktreeConflictError) {
        ctx.orbitLogger?.warn("workspace", `Worktree merge conflict: ${err.conflicts.join(", ")}`, {
          source: "worktree",
          sessionId: body?.sessionId,
        });
      }
      handleWorkspaceRouteError(reply, err);
    }
  });

  server.delete("/api/workspace/worktrees", async (req, reply) => {
    if (!verifyToken(req, reply)) return;
    const body = (req.body || {}) as {
      sessionId?: string;
      worktreePath?: string;
      force?: boolean;
      deleteBranch?: boolean;
    };
    const query = req.query as { session?: string; worktreePath?: string };
    const ws = resolveWorkspaceFromRequest(body.sessionId || query?.session);
    if (!ws) {
      reply.status(404).send({ error: "Session workspace not found" });
      return;
    }
    const wtPath = body.worktreePath || query?.worktreePath;
    if (!wtPath) {
      reply.status(400).send({ error: "worktreePath is required" });
      return;
    }

    const targetReal = (() => { try { return fs.realpathSync(path.resolve(wtPath)); } catch { return path.resolve(wtPath); } })();
    if (ctx.seatWorktrees) {
      for (const [seatId, boundPath] of ctx.seatWorktrees.entries()) {
        const boundReal = (() => { try { return fs.realpathSync(boundPath); } catch { return boundPath; } })();
        if (boundReal === targetReal) {
          const seat = ctx.registry.get(seatId);
          if (seat && (seat.status === "working" || seat.status === "waiting")) {
            reply.status(409).send({ error: `席位 "${seatId}" 正在该 Worktree 中执行任务，无法删除` });
            return;
          }
        }
      }
      for (const [seatId, boundPath] of Array.from(ctx.seatWorktrees.entries())) {
        const boundReal = (() => { try { return fs.realpathSync(boundPath); } catch { return boundPath; } })();
        if (boundReal === targetReal) {
          await ctx.registry.resetSeat(seatId, { cwd: ws }).catch(() => {});
          ctx.seatWorktrees.delete(seatId);
        }
      }
    }

    try {
      const res = await removeGitWorktree(ws, wtPath, {
        force: Boolean(body.force),
        deleteBranch: Boolean(body.deleteBranch),
      });
      ctx.orbitLogger?.info("workspace", `Worktree removed`, {
        source: "worktree",
        sessionId: body.sessionId || query?.session,
        meta: { force: Boolean(body.force), deleteBranch: Boolean(body.deleteBranch) },
      });
      return res;
    } catch (err) {
      handleWorkspaceRouteError(reply, err);
    }
  });

  // ---- Interactive PTY Terminal Routes ----
  server.get("/api/workspace/pty/sessions", async (req, reply) => {
    if (!verifyToken(req, reply)) return;
    return {
      sessions: ctx.ptyManager ? ctx.ptyManager.listSessions(ctx.registry) : [],
      cliPresets: getCliPresetStatuses(),
    };
  });

  server.post("/api/workspace/pty/sessions", async (req, reply) => {
    if (!verifyToken(req, reply)) return;
    if (!ctx.ptyManager) {
      reply.status(503).send({ error: "PTY session manager not initialized" });
      return;
    }
    const body = (req.body || {}) as {
      sessionId?: string;
      worktree?: string;
      command?: string;
      args?: string[];
      title?: string;
      cols?: number;
      rows?: number;
      initialInput?: string;
    };
    try {
      const ws = await resolveEffectiveWorkspace(body.sessionId, body.worktree);
      if (!ws) {
        reply.status(404).send({ error: "Session workspace not found" });
        return;
      }
      const created = ctx.ptyManager.createSession({
        cwd: ws,
        command: body.command,
        args: body.args,
        title: body.title,
        cols: body.cols,
        rows: body.rows,
        initialInput: body.initialInput,
      });
      reply.status(201).send({ ok: true, session: created });
    } catch (err) {
      if (err instanceof PtyCommandNotFoundError) {
        reply.status(400).send({
          error: err.message,
          code: err.code,
          command: err.command,
          ...(err.harnessId ? { harnessId: err.harnessId } : {}),
          ...(err.installCommand ? { installCommand: err.installCommand } : {}),
        });
        return;
      }
      handleWorkspaceRouteError(reply, err);
    }
  });

  server.delete("/api/workspace/pty/sessions/:id", async (req, reply) => {
    if (!verifyToken(req, reply)) return;
    const { id } = req.params as { id: string };
    const decoded = decodeURIComponent(id);
    if (!ctx.ptyManager || !ctx.ptyManager.closeSession(decoded)) {
      reply.status(404).send({ error: "PTY session not found" });
      return;
    }
    return { ok: true, closed: decoded };
  });

  server.get("/api/workspace/files/tree", async (req, reply) => {
    if (!verifyToken(req, reply)) return;
    const query = req.query as { session?: string; worktree?: string; dir?: string; q?: string };
    try {
      const ws = await resolveEffectiveWorkspace(query?.session, query?.worktree);
      if (!ws) {
        reply.status(404).send({ error: "Session workspace not found" });
        return;
      }
      return listWorkspaceFiles(ws, query?.dir || "", query?.q || "");
    } catch (err) {
      handleWorkspaceRouteError(reply, err);
    }
  });

  server.get("/api/workspace/files/read", async (req, reply) => {
    if (!verifyToken(req, reply)) return;
    const query = req.query as { session?: string; worktree?: string; path?: string };
    if (!query?.path) {
      reply.status(400).send({ error: "Missing path query parameter" });
      return;
    }
    try {
      const ws = await resolveEffectiveWorkspace(query?.session, query?.worktree);
      if (!ws) {
        reply.status(404).send({ error: "Session workspace not found" });
        return;
      }
      return readWorkspaceFile(ws, query.path);
    } catch (err) {
      handleWorkspaceRouteError(reply, err);
    }
  });

  server.get("/api/workspace/scripts", async (req, reply) => {
    if (!verifyToken(req, reply)) return;
    const query = req.query as { session?: string; worktree?: string };
    try {
      const ws = await resolveEffectiveWorkspace(query?.session, query?.worktree);
      if (!ws) {
        reply.status(404).send({ error: "Session workspace not found" });
        return;
      }
      return { scripts: detectWorkspaceScripts(ws) };
    } catch (err) {
      handleWorkspaceRouteError(reply, err);
    }
  });

  server.post("/api/workspace/exec", async (req, reply) => {
    if (!verifyToken(req, reply)) return;
    const body = req.body as {
      sessionId?: string;
      worktree?: string;
      command?: string;
      timeoutMs?: number;
    };
    if (!body?.command || typeof body.command !== "string" || !body.command.trim()) {
      reply.status(400).send({ error: "Command is required" });
      return;
    }
    try {
      const ws = await resolveEffectiveWorkspace(body?.sessionId, body?.worktree);
      if (!ws) {
        reply.status(404).send({ error: "Session workspace not found" });
        return;
      }
      const res = await execWorkspaceCommand(ws, body.command, {
        timeoutMs: body.timeoutMs,
        secrets: ctx.getSecrets?.(),
      });
      ctx.orbitLogger?.log(
        res.ok ? "info" : "warn",
        "workspace",
        `Exec: ${body.command.trim().slice(0, 100)} (exit=${res.exitCode ?? "?"}, ${res.durationMs}ms)`,
        {
          source: "runner",
          sessionId: body?.sessionId,
          meta: { ok: res.ok, exitCode: res.exitCode, durationMs: res.durationMs },
        }
      );
      return res;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Command execution failed";
      const code = err instanceof WorkspacePathError ? err.statusCode : 400;
      reply.status(code).send({ error: msg });
    }
  });

  // ---- Structured System Logs Routes ----
  const parseLogLevel = (val?: string): LogLevel | undefined => {
    if (val === "debug" || val === "info" || val === "warn" || val === "error") {
      return val;
    }
    return undefined;
  };

  server.get("/api/logs", async (req, reply) => {
    if (!verifyToken(req, reply)) return;
    if (!ctx.orbitLogger) {
      reply.status(503).send({ error: "Logger not initialized" });
      return;
    }
    const q = (req.query || {}) as {
      level?: string;
      minLevel?: string;
      category?: string;
      search?: string;
      sinceId?: string;
      limit?: string;
      sessionId?: string;
    };
    const sinceNum = q.sinceId !== undefined ? Number.parseInt(q.sinceId, 10) : undefined;
    const limitNum = q.limit !== undefined ? Number.parseInt(q.limit, 10) : undefined;
    return ctx.orbitLogger.query({
      level: parseLogLevel(q.level),
      minLevel: parseLogLevel(q.minLevel),
      category: q.category || undefined,
      search: q.search || undefined,
      sinceId: sinceNum !== undefined && !Number.isNaN(sinceNum) ? sinceNum : undefined,
      limit: limitNum !== undefined && !Number.isNaN(limitNum) ? limitNum : undefined,
      sessionId: q.sessionId || undefined,
    });
  });

  server.post("/api/logs/clear", async (req, reply) => {
    if (!verifyToken(req, reply)) return;
    if (!ctx.orbitLogger) {
      reply.status(503).send({ error: "Logger not initialized" });
      return;
    }
    ctx.orbitLogger.clear();
    return { ok: true, stats: ctx.orbitLogger.getStats() };
  });

  server.get("/api/logs/export", async (req, reply) => {
    if (!verifyToken(req, reply)) return;
    if (!ctx.orbitLogger) {
      reply.status(503).send({ error: "Logger not initialized" });
      return;
    }
    const q = (req.query || {}) as {
      format?: string;
      level?: string;
      minLevel?: string;
      category?: string;
      search?: string;
      sessionId?: string;
    };
    const filterOpts = {
      level: parseLogLevel(q.level),
      minLevel: parseLogLevel(q.minLevel),
      category: q.category || undefined,
      search: q.search || undefined,
      sessionId: q.sessionId || undefined,
    };
    if (q.format === "jsonl") {
      reply
        .header("Content-Type", "application/x-ndjson; charset=utf-8")
        .header("Content-Disposition", 'attachment; filename="orbit-logs.jsonl"');
      return ctx.orbitLogger.exportJsonl(filterOpts);
    }
    reply
      .header("Content-Type", "text/plain; charset=utf-8")
      .header("Content-Disposition", 'attachment; filename="orbit-logs.log"');
    return ctx.orbitLogger.exportText(filterOpts);
  });

  server.patch("/api/logs/level", async (req, reply) => {
    if (!verifyToken(req, reply)) return;
    if (!ctx.orbitLogger) {
      reply.status(503).send({ error: "Logger not initialized" });
      return;
    }
    const body = (req.body || {}) as { level?: string };
    const nextLevel = parseLogLevel(body.level);
    if (!nextLevel) {
      reply.status(400).send({ error: "Invalid log level (expected debug, info, warn, or error)" });
      return;
    }
    ctx.orbitLogger.setMinLevel(nextLevel);
    ctx.orbitLogger.info("system", `Runtime log level updated to ${nextLevel}`, {
      source: "api",
    });
    return { ok: true, minLevel: nextLevel };
  });

  server.post("/api/logs/client", async (req, reply) => {
    if (!verifyToken(req, reply)) return;
    if (!ctx.orbitLogger) {
      reply.status(503).send({ error: "Logger not initialized" });
      return;
    }
    const body = (req.body || {}) as {
      level?: string;
      category?: string;
      message?: string;
      source?: string;
      sessionId?: string;
      meta?: Record<string, unknown>;
    };
    const rawMsg = typeof body.message === "string" ? body.message.trim() : "";
    if (!rawMsg) {
      reply.status(400).send({ error: "Log message is required" });
      return;
    }
    const level = parseLogLevel(body.level) ?? "info";
    const category =
      typeof body.category === "string" && body.category.trim()
        ? body.category.trim().slice(0, 32)
        : "client";
    const entry = ctx.orbitLogger.log(level, category, rawMsg.slice(0, 2000), {
      source: typeof body.source === "string" ? body.source.slice(0, 64) : "web",
      sessionId: typeof body.sessionId === "string" ? body.sessionId : undefined,
      meta: body.meta && typeof body.meta === "object" && !Array.isArray(body.meta) ? body.meta : undefined,
    });
    reply.status(201).send({ ok: true, entry });
  });

  // Fallback for single-page app
  const indexPath = path.join(ctx.webDistPath, "index.html");
  if (existsSync(indexPath)) {
    server.setNotFoundHandler(async (req, reply) => {
      if (req.raw.url && req.raw.url.startsWith("/api/")) {
        reply.status(404).send({ error: "API endpoint not found" });
        return;
      }
      return reply.type("text/html").send(readFileSync(indexPath, "utf8"));
    });
  }
}
