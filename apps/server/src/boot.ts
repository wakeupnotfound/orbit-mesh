import { randomBytes } from "node:crypto";
import fastify, { type FastifyInstance } from "fastify";
import fastifyWebsocket from "@fastify/websocket";
import fastifyStatic from "@fastify/static";
import fastifyMultipart from "@fastify/multipart";
import path from "node:path";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { SessionStore } from "./session-store.js";
import { AttachmentStore } from "./attachment-store.js";
import { toSeatView } from "./views.js";

import type { AgentAdapter } from "@orbit/adapter-sdk";
import {
  Dispatcher,
  EventBus,
  SeatRegistry,
  TaskRouter,
  type SeatEntry,
} from "@orbit/orchestrator";
import {
  agentNameMatchesHarness,
  collectSecretsFromConfig,
  HARNESS_CATALOG,
  redactSensitiveText,
  redactSensitiveValue,
} from "@orbit/protocol";
import {
  createAdapterForHarness,
  quickBinaryExists,
  resolveDefaultHarnessConfig,
} from "./harness-factory.js";
import { PtySessionManager, setupPtyWebSocket } from "./workspace-pty.js";

import {
  initialStoreState,
  reduceAction,
  type StoreState,
} from "@orbit/projection";
import { loadConfigDetailed, type OrbitConfig } from "./config.js";
import { setupWebSocket } from "./ws.js";
import { setupHttpRoutes } from "./http.js";
import { setupMcp } from "./mcp.js";
import { GroupContextTracker } from "./group-chat.js";
import os from "node:os";
import { JournalStore } from "./journal.js";
import { OrbitLogger, setupLogsWebSocket, type LogLevel } from "./logger.js";
import {
  reclaimOrphanChildren,
  reclaimStaleServer,
  registerChild,
  unregisterChild,
  registerServerPid,
  unregisterServerPid,
} from "./process-manager.js";

export interface BootOptions {
  config?: OrbitConfig;
  configPath?: string;
  adaptersOverride?: Map<string, AgentAdapter>;
  logger?: boolean;
  /** F6-review-P1: stderr diagnostics (zero-harness warning, probe results). Defaults to logger ?? true; set true explicitly for sidecar mode. */
  diagnostics?: boolean;
  autoListen?: boolean;
  portOverride?: number;
  hostOverride?: string;
  journalDir?: string;
  homeDir?: string;
  webDistDir?: string;
  storeMode?: "full" | "metadata";
  logLevel?: LogLevel;
}

export interface OrbitServerInstance {
  server: FastifyInstance;
  bus: EventBus;
  registry: SeatRegistry;
  router: TaskRouter;
  dispatcher: Dispatcher;
  config: OrbitConfig;
  token: string;
  port: number;
  url: string;
  journal: JournalStore;
  orbitLogger: OrbitLogger;
  sessionStore: SessionStore;
  attachmentStore: AttachmentStore;
  getProjection: (sessionId?: string) => StoreState;
  updateProjection: (frameOrAction: any, sessionId?: string) => void;
  shutdown: () => Promise<void>;
}

function resolveEnvPaths(env?: Record<string, string>, baseDir: string = process.cwd()): Record<string, string> | undefined {
  if (!env) return undefined;
  const res: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (typeof v === "string" && (v.startsWith("./") || v.startsWith("../"))) {
      res[k] = path.resolve(baseDir, v);
    } else {
      res[k] = v;
    }
  }
  return res;
}

export async function bootServer(opts: BootOptions = {}): Promise<OrbitServerInstance> {
  const loaded = loadConfigDetailed(opts.configPath);
  const effectiveConfigPath = opts.configPath
    ? path.resolve(opts.configPath)
    : loaded.configPath;
  const config = opts.config ?? loaded.config;
  const configDir = effectiveConfigPath ? path.dirname(effectiveConfigPath) : process.cwd();
  // Diagnostics default to the logger setting; sidecar passes diagnostics: true explicitly
  // because its stdout must stay clean while stderr diagnostics remain live.
  const diagnostics = opts.diagnostics ?? (opts.logger !== false);

  // F6-P0-1: When no harness is configured, say so loudly at startup instead of failing later
  // with a cryptic "Adapter not available" when the user tries to add a seat.
  if (diagnostics && Object.keys(config.harnesses).length === 0) {
    const searched = loaded.searchedPaths.map((p) => `  - ${p}`).join("\n");
    console.warn(
      `\n` +
      `[warn] No harness configured. Searched:\n` +
      searched +
      `\n` +
      `  Orbit will start with 0 agents: adding seats will fail until a harness is configured.\n` +
      `  Fix: copy orbit.config.example.json to ~/.orbit/config.json (or pass --config <path>).\n`
    );
  }
  const token =
    config.server.token === "auto"
      ? randomBytes(16).toString("hex")
      : config.server.token;

  const bus = new EventBus(1000);
  const registry = new SeatRegistry();
  const router = new TaskRouter(registry);
  const dispatcher = new Dispatcher(registry, bus, config.dispatcher);

  // B2: Initialize JournalStore (Append-only ledger, 0600 mode)
  let resolvedHome =
    opts.homeDir ||
    opts.journalDir ||
    process.env.ORBIT_HOME ||
    (process.env.VITEST || process.env.NODE_ENV === "test"
      ? path.join(os.tmpdir(), `orbit-journal-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`)
      : path.resolve(".orbit"));

  try {
    if (!existsSync(resolvedHome)) {
      mkdirSync(resolvedHome, { recursive: true, mode: 0o700 });
    }
  } catch {
    // Graceful fallback to cwd .orbit if custom home is non-writable
    resolvedHome = path.resolve(".orbit");
    try {
      if (!existsSync(resolvedHome)) {
        mkdirSync(resolvedHome, { recursive: true, mode: 0o700 });
      }
    } catch {}
  }

  const getRuntimeSecrets = () => collectSecretsFromConfig(config, token);

  const orbitLogger = new OrbitLogger({
    dir: resolvedHome,
    minLevel: opts.logLevel ?? config.logging?.level ?? "info",
    maxMemoryEntries: config.logging?.maxMemoryEntries,
    maxFileBytes: config.logging?.maxFileBytes,
    maxRotatedFiles: config.logging?.maxRotatedFiles,
    mirrorToStderr: false,
    getSecrets: getRuntimeSecrets,
  });
  orbitLogger.init();
  orbitLogger.info("server", "Orbit Mesh booting", {
    source: "boot",
    meta: {
      configSource: loaded.source,
      minLevel: orbitLogger.getMinLevel(),
      configuredHarnesses: Object.keys(config.harnesses).length,
      configuredSeats: config.seats.length,
    },
  });

  // C: Reclaim any stale server occupying this ORBIT_HOME first (prevents 2 servers on 1 ledger)
  await reclaimStaleServer(resolvedHome, opts.logger !== false);

  // S4 & Orphan Reclamation: clean any dead agent processes left from previous crash
  reclaimOrphanChildren(resolvedHome, opts.logger !== false);

  const journal = new JournalStore({
    dir: resolvedHome,
    storeMode: opts.storeMode,
    logger: opts.logger !== false,
  });
  journal.init();

  if (opts.logger !== false) {
    console.log(
      `[journal] Event ledger initialized at: ${journal.filePath} (mode: ${journal.storeMode}, 0600)`
    );
  }

  // S2: Initialize SessionStore and AttachmentStore
  const sessionStore = new SessionStore({
    orbitHome: resolvedHome,
    // F7: do NOT seed from seat cwd / process.cwd(); SessionStore falls back to the
    // last used workspace, then to $HOME.
    defaultWorkspace: undefined,
    logger: opts.logger !== false,
  });
  sessionStore.init();

  const attachmentStore = new AttachmentStore({
    orbitHome: resolvedHome,
  });
  attachmentStore.init();

  // S2-4: Cache projections partitioned by sessionId
  const sessionProjections = new Map<string, StoreState>();

  const getProjection = (sessionId?: string): StoreState => {
    const sid = sessionId || sessionStore.getActive().id;
    let proj = sessionProjections.get(sid);
    if (!proj) {
      const sess = sessionStore.get(sid);
      proj = {
        ...initialStoreState,
        sessionId: sid,
        workspace: sess?.workspace || sessionStore.defaultWorkspace,
        seats: Object.fromEntries(registry.list().map((s) => [s.seatId, toSeatView(s)])),
      };
      sessionProjections.set(sid, proj);
    }
    return proj;
  };

  const updateProjection = (frameOrAction: any, sessionId?: string) => {
    const sid =
      sessionId ||
      frameOrAction.frame?.sessionId ||
      frameOrAction.message?.sessionId ||
      sessionStore.getActive().id;

    let current = getProjection(sid);
    if (frameOrAction.kind) {
      current = reduceAction(current, frameOrAction);
    } else {
      current = reduceAction(current, {
        kind: "frame",
        frame: frameOrAction,
      });
    }
    sessionProjections.set(sid, current);
  };

  const compactSessionNotes = new Map<string, string>();
  const groupContext = new GroupContextTracker();
  const authoritativeSink: { emit?: (frame: any, sessionId?: string) => void } = {};
  const ptyManager = new PtySessionManager(orbitLogger);
  const seatWorktrees = new Map<string, string>();

  // Restore state from journal on startup (S3 / S4 & S2-1)
  journal.isReplaying = true;
  const { records, maxSeq } = journal.readValidRecords();
  const maxSessionSeq = sessionStore
    .list(true)
    .reduce((acc, s) => Math.max(acc, s.lastSeq || 0), 0);
  bus.setInitialSeq(Math.max(maxSeq, maxSessionSeq));

  // S2 P3: Recount exact messages from journal so sess_legacy and all sessions have accurate counts
  sessionStore.resetMessageCounts();

  const replaySecrets = getRuntimeSecrets();
  for (const record of records) {
    const sid = record.sessionId || "sess_legacy";
    const frameWithTs =
      record.frame.type === "event" ||
      record.frame.type === "chat" ||
      record.frame.type === "chat.rewind"
        ? {
            ...record.frame,
            payload: {
              ...(record.frame.payload as any),
              ts: (record.frame.payload as any).ts || record.ts,
              ...(record.frame.type === "chat.rewind" && !(record.frame.payload as any).timestamp
                ? { timestamp: record.ts }
                : {}),
            },
          }
        : record.frame;
    const redactedReplayFrame = redactSensitiveValue(frameWithTs, {
      extraSecrets: replaySecrets,
    });

    let proj = sessionProjections.get(sid);
    if (!proj) {
      const sess = sessionStore.get(sid);
      proj = {
        ...initialStoreState,
        sessionId: sid,
        workspace: sess?.workspace || sessionStore.defaultWorkspace,
        seats: Object.fromEntries(registry.list().map((s) => [s.seatId, toSeatView(s)])),
      };
    }
    proj = reduceAction(proj, {
      kind: "frame",
      frame: redactedReplayFrame as any,
    });
    sessionProjections.set(sid, proj);
    sessionStore.touch(sid, record.seq, record.frame.type === "chat");
  }
  sessionStore.save();
  journal.isReplaying = false;

  // Reload any seat whose config (model / API key / baseUrl) changed while it was busy,
  // right after the active task settles and strictly before the next queued task starts.
  dispatcher.onSeatIdle = async (seatId: string) => {
    const seat = registry.get(seatId);
    if (!seat || !seat.pendingReload) return;
    seat.pendingReload = false;

    const hCfg = config.harnesses[seat.harness];
    if (hCfg?.disabled || seat.disabled) {
      registry.onSeatChange?.(seat);
      return;
    }

    const adapter = registry.getAdapter(seat.adapterId) as any;
    if (
      !adapter ||
      !seat.handle ||
      typeof adapter.dispose !== "function" ||
      typeof adapter.createSeat !== "function"
    ) {
      registry.onSeatChange?.(seat);
      return;
    }

    const nextSpec = {
      ...seat.handle.spec,
      ...(seat.model ? { model: seat.model } : {}),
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
    } catch (err: any) {
      seat.status = "error";
      seat.lastSeenAt = new Date().toISOString();
      orbitLogger.warn("harness", `Deferred reload failed for ${seatId}: ${err?.message || String(err)}`, {
        source: seatId,
      });
      if (diagnostics) {
        console.warn(`[boot] Deferred reload failed for ${seatId}: ${err?.message || String(err)}`);
      }
    }
    registry.onSeatChange?.(seat);
  };

  // Subscribe EventBus lifecycle milestones to structured logger
  const unsubBusLogs = bus.subscribe((event) => {
    if (event.type === "text.delta") return;
    if (event.type === "run.started") {
      orbitLogger.info("agent", `Run started (${event.runId})`, {
        source: event.taskId || event.seatId || "dispatcher",
        meta: { runId: event.runId, taskId: event.taskId, seatId: event.seatId },
      });
    } else if (event.type === "run.finished") {
      const lvl: LogLevel =
        event.status === "failed"
          ? "error"
          : event.status === "cancelled" || event.status === "timeout" || event.status === "interrupted"
            ? "warn"
            : "info";
      orbitLogger.log(
        lvl,
        "agent",
        `Run finished (${event.runId}): ${event.status}${event.error ? ` — ${event.error}` : ""}`,
        {
          source: event.runId,
          meta: {
            status: event.status,
            ...(event.usage ? { usage: event.usage } : {}),
            ...(event.error ? { error: event.error } : {}),
          },
        }
      );
    } else if (event.type === "tool.call") {
      orbitLogger.debug("agent", `Tool call: ${event.name}`, {
        source: event.runId,
        meta: { toolCallId: event.toolCallId },
      });
    } else if (event.type === "approval.requested") {
      orbitLogger.warn("agent", `Approval requested: ${event.title}`, {
        source: event.approvalId,
        meta: { detail: event.detail, runId: event.runId },
      });
    } else if (event.type === "adapter.warn") {
      orbitLogger.warn("harness", event.message, {
        source: event.code || "adapter",
        meta: { runId: event.runId },
      });
    } else if (event.type === "seat.ready") {
      orbitLogger.info("harness", `Seat ready: ${event.seatId}`, {
        source: event.seatId,
      });
    }
  });

  // Build Fastify Server
  const server = fastify({
    logger: opts.logger !== false,
    bodyLimit: 35 * 1024 * 1024,
  });

  server.addHook("onRequest", async (req) => {
    (req as any).__orbitStartMs = Date.now();
  });

  server.addHook("onResponse", async (req, reply) => {
    const startMs = (req as any).__orbitStartMs;
    const durationMs = typeof startMs === "number" ? Date.now() - startMs : 0;
    const safeUrl = redactSensitiveText(req.raw.url || req.url || "/", {
      extraSecrets: getRuntimeSecrets(),
      redactPaths: false,
    });
    const isNoisyPoll =
      req.method === "GET" &&
      (safeUrl.startsWith("/api/logs") ||
        safeUrl.startsWith("/api/workspace/git/status") ||
        safeUrl.startsWith("/api/workspace/pty/sessions"));
    const level: LogLevel =
      reply.statusCode >= 500
        ? "error"
        : reply.statusCode >= 400
          ? "warn"
          : isNoisyPoll
            ? "debug"
            : "info";
    orbitLogger.log(
      level,
      "http",
      `${req.method} ${safeUrl} -> ${reply.statusCode} (${durationMs}ms)`,
      {
        source: "fastify",
        meta: { method: req.method, statusCode: reply.statusCode, durationMs },
      }
    );
  });

  server.addHook("onError", async (req, reply, err) => {
    const safeUrl = redactSensitiveText(req.raw.url || req.url || "/", {
      extraSecrets: getRuntimeSecrets(),
      redactPaths: false,
    });
    orbitLogger.error("http", `${req.method} ${safeUrl} failed: ${err.message}`, {
      source: "fastify",
      meta: { statusCode: reply.statusCode },
    });
  });

  await server.register(fastifyWebsocket);
  await server.register(fastifyMultipart, {
    limits: {
      fileSize: 25 * 1024 * 1024,
    },
  });

  const webDistPath = opts.webDistDir
    ? path.resolve(opts.webDistDir)
    : path.resolve(process.cwd(), "apps/web/dist");

  if (opts.webDistDir && !existsSync(webDistPath)) {
    throw new Error(`Web distribution directory not found at: "${webDistPath}"`);
  }

  // Setup WS, HTTP, and MCP routes FIRST so they take precedence over static file serving
  setupWebSocket(server, {
    bus,
    registry,
    router,
    dispatcher,
    token,
    journal,
    sessionStore,
    attachmentStore,
    getProjection,
    updateProjection,
    getSecrets: getRuntimeSecrets,
    compactSessionNotes,
    groupContext,
    seatWorktrees,
    orbitLogger,
    onAuthoritativeSinkReady: (emit) => {
      authoritativeSink.emit = emit;
    },
  });

  setupPtyWebSocket(server, {
    token,
    ptyManager,
    registry,
    getSecrets: getRuntimeSecrets,
  });

  setupLogsWebSocket(server, {
    token,
    orbitLogger,
  });

  setupMcp(server, {
    registry,
    router,
    dispatcher,
    bus,
    token,
    config,
    groupContext,
    seatWorktrees,
    orbitLogger,
    getProjection,
    getSecrets: getRuntimeSecrets,
  });

  const availableHarnesses = new Set<string>();

  setupHttpRoutes(server, {
    registry,
    router,
    dispatcher,
    bus,
    token,
    webDistPath,
    config,
    sessionStore,
    attachmentStore,
    availableHarnesses,
    configPath: effectiveConfigPath,
    getProjection,
    emitAuthoritativeFrame: (frame, sessionId) => {
      authoritativeSink.emit?.(frame, sessionId);
    },
    compactSessionNotes,
    groupContext,
    ptyManager,
    seatWorktrees,
    orbitLogger,
    getSecrets: getRuntimeSecrets,
  });

  // Serve static web app if dist directory exists
  if (existsSync(webDistPath)) {
    await server.register(fastifyStatic, {
      root: webDistPath,
      prefix: "/",
      wildcard: false,
    });
  }

  // Listen BEFORE creating seats so /mcp endpoint is live for ACP agents
  let effectiveHost = opts.hostOverride ?? config.server.host;
  let effectivePort = opts.portOverride ?? config.server.port;

  if (opts.autoListen) {
    try {
      await server.listen({ host: effectiveHost, port: effectivePort });
    } catch (err: any) {
      if (err.code === "EADDRINUSE") {
        effectivePort = effectivePort + 1;
        await server.listen({ host: effectiveHost, port: effectivePort });
      } else {
        throw err;
      }
    }
  }

  const effectiveAddress = server.server?.address();
  const actualPort =
    effectiveAddress && typeof effectiveAddress === "object"
      ? effectiveAddress.port
      : effectivePort;

  // C: Register this active server pid to server.json in ORBIT_HOME
  registerServerPid(journal.dir, actualPort);

  // 1. Build adapters
  const adapters = new Map<string, AgentAdapter>();

  if (opts.adaptersOverride) {
    for (const [key, ad] of opts.adaptersOverride) {
      adapters.set(key, ad);
      registry.registerAdapter(key, ad);
      ad.onEvent((event) => bus.emit(event));
    }
  } else {
    for (const [harnessName, hConfig] of Object.entries(config.harnesses)) {
      const resolvedHarnessEnv = resolveEnvPaths(hConfig.env, configDir);
      // Keep isolated CLAUDE_CONFIG_DIR/settings.json aligned with orbit.config.json so stale
      // settings.json env/model entries never override the configured model/baseUrl/apiKey.
      if (harnessName === "claude-code" && resolvedHarnessEnv?.CLAUDE_CONFIG_DIR) {
        const resolvedClaudeDir = path.resolve(resolvedHarnessEnv.CLAUDE_CONFIG_DIR);
        const globalClaudeDir = path.join(os.homedir(), ".claude");
        if (resolvedClaudeDir !== globalClaudeDir && existsSync(resolvedClaudeDir)) {
          const settingsPath = path.join(resolvedClaudeDir, "settings.json");
          try {
            const existing = existsSync(settingsPath)
              ? JSON.parse(readFileSync(settingsPath, "utf8"))
              : {};
            if (existing && typeof existing === "object") {
              const effectiveModel =
                hConfig.model ||
                resolvedHarnessEnv.ANTHROPIC_MODEL ||
                resolvedHarnessEnv.ANTHROPIC_DEFAULT_MODEL;
              if (effectiveModel) {
                existing.model = effectiveModel;
              }
              existing.env = {
                ...(existing.env && typeof existing.env === "object" ? existing.env : {}),
                ...(resolvedHarnessEnv.ANTHROPIC_BASE_URL
                  ? { ANTHROPIC_BASE_URL: resolvedHarnessEnv.ANTHROPIC_BASE_URL }
                  : {}),
                ...(resolvedHarnessEnv.ANTHROPIC_API_KEY
                  ? { ANTHROPIC_API_KEY: resolvedHarnessEnv.ANTHROPIC_API_KEY }
                  : {}),
                ...(effectiveModel
                  ? {
                      ANTHROPIC_MODEL: effectiveModel,
                      ANTHROPIC_DEFAULT_MODEL: effectiveModel,
                      ANTHROPIC_SMALL_FAST_MODEL:
                        resolvedHarnessEnv.ANTHROPIC_SMALL_FAST_MODEL || effectiveModel,
                      ANTHROPIC_DEFAULT_HAIKU_MODEL:
                        resolvedHarnessEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL || effectiveModel,
                    }
                  : {}),
              };
              writeFileSync(settingsPath, JSON.stringify(existing, null, 2), "utf8");
            }
          } catch {
            // Non-fatal
          }
        }
      }
      const adapter = createAdapterForHarness(harnessName, hConfig, {
        resolvedEnv: resolvedHarnessEnv,
        secrets: getRuntimeSecrets(),
      });
      adapters.set(harnessName, adapter);
      registry.registerAdapter(harnessName, adapter);
      adapter.onEvent((event) => bus.emit(event));
    }
  }

  // 2. probe() each configured/overridden harness in parallel so slow cold-starts do not stack serially
  const probedCaps = new Map<string, any>();
  await Promise.all(
    Array.from(adapters.entries()).map(async ([harnessName, adapter]) => {
      try {
        const caps = await adapter.probe();
        probedCaps.set(harnessName, caps);
        availableHarnesses.add(harnessName);
        orbitLogger.info("harness", `Harness probed: ${harnessName}`, {
          source: harnessName,
          meta: { streaming: caps.streaming, mcp: Boolean(caps.mcpCapabilities) },
        });
        if (diagnostics) {
          // F6-P3-2 regression fix: diagnostics gate means sidecar mode reaches this line,
          // so the exit MUST be stderr (console.warn). console.log here polluted the
          // ready-json stdout channel (caught in P3 review with 3 probed harnesses).
          console.warn(`[${harnessName}] Harness probed successfully (streaming: ${caps.streaming}, mcp: ${Boolean(caps.mcpCapabilities)})`);
        }
      } catch (err: any) {
        orbitLogger.warn("harness", `Harness unavailable (${harnessName}): ${err.message}`, {
          source: harnessName,
        });
        if (diagnostics) {
          console.warn(`[${harnessName}] Harness unavailable: ${err.message}; skipping`);
        }
      }
    })
  );

  // 2b. Fast zero-config auto-discovery across HARNESS_CATALOG for CLIs not listed in orbit.config.json
  // (Skipped when adaptersOverride is provided; registers adapters without slow npx cold-start probes.)
  if (!opts.adaptersOverride) {
    await Promise.all(
      HARNESS_CATALOG.map(async (meta) => {
        if (adapters.has(meta.id) || meta.id === "pty") return;
        const probeBin = meta.defaultVersionCommand[0];
        if (!probeBin) return;
        const found = await quickBinaryExists(probeBin);
        if (!found) return;
        const defaultCfg = resolveDefaultHarnessConfig(meta.id);
        const adapter = createAdapterForHarness(meta.id, defaultCfg, {
          secrets: getRuntimeSecrets(),
        });
        adapters.set(meta.id, adapter);
        registry.registerAdapter(meta.id, adapter);
        adapter.onEvent((event) => bus.emit(event));
        availableHarnesses.add(meta.id);
        orbitLogger.debug("harness", `Auto-discovered installed CLI harness: ${meta.id}`, {
          source: meta.id,
          meta: { bin: probeBin, transport: defaultCfg.transport },
        });
      })
    );
  }

  // 3. Pre-register seats in deterministic config order, then createSeat() concurrently
  const pendingSeats: Array<{
    seatCfg: (typeof config.seats)[number];
    adapter: AgentAdapter;
    entry: SeatEntry;
    configuredModel: string | undefined;
    resolvedSeatCwd: string;
  }> = [];

  for (const seatCfg of config.seats) {
    const adapter = adapters.get(seatCfg.harness);
    const harnessCfg = config.harnesses[seatCfg.harness];
    const configuredModel =
      seatCfg.model ||
      harnessCfg?.model ||
      seatCfg.env?.ANTHROPIC_MODEL ||
      seatCfg.env?.MODEL ||
      harnessCfg?.env?.ANTHROPIC_MODEL ||
      harnessCfg?.env?.MODEL;
    const isDisabled = Boolean(seatCfg.disabled || harnessCfg?.disabled);

    if (!adapter || !availableHarnesses.has(seatCfg.harness)) {
      registry.addSeat({
        seatId: seatCfg.seatId,
        harness: seatCfg.harness,
        role: seatCfg.role,
        model: configuredModel,
        adapterId: seatCfg.harness,
        handle: { spec: { ...seatCfg, model: configuredModel }, handleId: seatCfg.seatId },
        status: "offline",
        disabled: isDisabled ? true : undefined,
        lastSeenAt: new Date().toISOString(),
      });
      continue;
    }

    // Ensure relative cwds (e.g. "." in config) resolve to valid absolute path
    const resolvedSeatCwd = path.isAbsolute(seatCfg.cwd)
      ? seatCfg.cwd
      : path.resolve(sessionStore.defaultWorkspace, seatCfg.cwd);

    // Pre-register so MCP handshake during createSeat finds the seat in config order
    const entry: SeatEntry = {
      seatId: seatCfg.seatId,
      harness: seatCfg.harness,
      role: seatCfg.role,
      model: configuredModel,
      adapterId: seatCfg.harness,
      handle: { spec: { ...seatCfg, cwd: resolvedSeatCwd, model: configuredModel }, handleId: seatCfg.seatId },
      status: "idle",
      disabled: isDisabled ? true : undefined,
      lastSeenAt: new Date().toISOString(),
    };
    registry.addSeat(entry);
    pendingSeats.push({ seatCfg, adapter, entry, configuredModel, resolvedSeatCwd });
  }

  await Promise.all(
    pendingSeats.map(async ({ seatCfg, adapter, entry, configuredModel, resolvedSeatCwd }) => {
      try {
        const mcpUrl = `http://${effectiveHost}:${actualPort}/mcp?seat=${encodeURIComponent(seatCfg.seatId)}&t=${token}`;
        const mcpServers = [
          {
            type: "http" as const,
            name: "orbit-mesh",
            url: mcpUrl,
            headers: [],
          },
        ];

        const handle = await adapter.createSeat({
          seatId: seatCfg.seatId,
          harness: seatCfg.harness,
          cwd: resolvedSeatCwd,
          label: seatCfg.label,
          model: configuredModel,
          env: resolveEnvPaths(seatCfg.env, configDir),
          role: seatCfg.role,
          mcpServers,
        });

        entry.handle = handle;
        entry.agentName = handle.agentInfo?.name;
        entry.agentVersion = handle.agentInfo?.version;
        entry.label = seatCfg.label;
        entry.model = handle.agentInfo?.model || configuredModel;
        entry.cwd = resolvedSeatCwd;
        entry.capabilities = probedCaps.get(seatCfg.harness);

        if (handle.pid) {
          registerChild(journal.dir, {
            pid: handle.pid,
            command: seatCfg.harness,
            seatId: seatCfg.seatId,
            startedAt: new Date().toISOString(),
          });
        }

        // F6-P3-1: use the shared alias table (same one as the web UI) so "DeepSeek Harness"
        // matching harness "dsh" is not flagged as a mismatch in logs.
        if (handle.agentInfo?.name && !agentNameMatchesHarness(handle.agentInfo.name, seatCfg.harness)) {
          if (diagnostics) {
            console.warn(
              `[${seatCfg.harness}] Agent name "${handle.agentInfo.name}" differs from configured harness "${seatCfg.harness}"`
            );
          }
        }

        orbitLogger.info("harness", `Seat created and registered: ${seatCfg.seatId}`, {
          source: seatCfg.harness,
          meta: { role: seatCfg.role, model: entry.model },
        });
        if (opts.logger !== false) {
          console.log(`[${seatCfg.harness}] Seat ${seatCfg.seatId} created and registered (role: ${seatCfg.role})`);
        }
      } catch (err: any) {
        orbitLogger.warn("harness", `Failed to create seat ${seatCfg.seatId}: ${err.message}`, {
          source: seatCfg.harness,
        });
        if (diagnostics) {
          console.warn(`[${seatCfg.harness}] Failed to create seat ${seatCfg.seatId}: ${err.message}; registered as offline`);
        }
        entry.status = "offline";
      }
    })
  );

  // Broadcast authoritative seat changes to EventBus
  const originalSetRole = registry.setRole.bind(registry);
  registry.setRole = (seatId: string, role: "lead" | "worker") => {
    const res = originalSetRole(seatId, role);
    const entry = registry.get(seatId);
    if (entry) {
      bus.emit({
        type: "seat.ready",
        seatId: entry.seatId,
      });
    }
    return res;
  };

  let isShuttingDown = false;
  const shutdown = async (): Promise<void> => {
    if (isShuttingDown) return;
    isShuttingDown = true;

    const watchdogTimer = setTimeout(() => {
      process.exit(1);
    }, 10_000);
    watchdogTimer.unref();

    try {
      orbitLogger.info("server", "Orbit Mesh shutting down", { source: "shutdown" });
      unsubBusLogs();
      for (const task of dispatcher.listTasks()) {
        if (task.state === "queued" || task.state === "running") {
          await dispatcher.cancel(task.envelope.taskId, "Server shutting down");
        }
      }

      for (const seat of registry.list()) {
        if (seat.handle.pid) {
          unregisterChild(journal.dir, seat.handle.pid);
        }
        const adapter = registry.getAdapter(seat.adapterId);
        if (adapter) {
          await adapter.dispose(seat.handle).catch(() => {});
        }
      }

      ptyManager.disposeAll();
      unregisterServerPid(journal.dir);
      journal.close();
      orbitLogger.close();
      await server.close();
      clearTimeout(watchdogTimer);
    } catch {
      clearTimeout(watchdogTimer);
    }
  };

  const url = `http://${effectiveHost}:${actualPort}/?t=${token}`;
  orbitLogger.info("server", `Orbit Mesh ready on ${effectiveHost}:${actualPort}`, {
    source: "boot",
    meta: { port: actualPort, host: effectiveHost, availableHarnesses: Array.from(availableHarnesses) },
  });

  return {
    server,
    bus,
    registry,
    router,
    dispatcher,
    config,
    token,
    port: actualPort,
    url,
    journal,
    orbitLogger,
    sessionStore,
    attachmentStore,
    getProjection,
    updateProjection,
    shutdown,
  };
}
