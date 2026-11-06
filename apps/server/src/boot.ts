import { randomBytes } from "node:crypto";
import fastify, { type FastifyInstance } from "fastify";
import fastifyWebsocket from "@fastify/websocket";
import fastifyStatic from "@fastify/static";
import fastifyMultipart from "@fastify/multipart";
import path from "node:path";
import { existsSync, mkdirSync } from "node:fs";
import { SessionStore } from "./session-store.js";
import { AttachmentStore } from "./attachment-store.js";
import { toSeatView } from "./views.js";

import type { AgentAdapter } from "@orbit/adapter-sdk";
import { AcpAdapter } from "@orbit/adapter-acp";
import { DshAdapter } from "@orbit/adapter-dsh";
import {
  Dispatcher,
  EventBus,
  SeatRegistry,
  TaskRouter,
  type SeatEntry,
} from "@orbit/orchestrator";
import { agentNameMatchesHarness, type HarnessKind } from "@orbit/protocol";

import {
  initialStoreState,
  reduceAction,
  type StoreState,
} from "@orbit/projection";
import { loadConfigDetailed, type OrbitConfig } from "./config.js";
import { setupWebSocket } from "./ws.js";
import { setupHttpRoutes } from "./http.js";
import { setupMcp } from "./mcp.js";
import os from "node:os";
import { JournalStore } from "./journal.js";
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
  const config = opts.config ?? loaded.config;
  const configDir = loaded.configPath ? path.dirname(loaded.configPath) : process.cwd();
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

  // Restore state from journal on startup (S3 / S4 & S2-1)
  journal.isReplaying = true;
  const { records, maxSeq } = journal.readValidRecords();
  bus.setInitialSeq(maxSeq);

  // S2 P3: Recount exact messages from journal so sess_legacy and all sessions have accurate counts
  sessionStore.resetMessageCounts();

  for (const record of records) {
    const sid = record.sessionId || "sess_legacy";
    const frameWithTs =
      record.frame.type === "event" || record.frame.type === "chat"
        ? {
            ...record.frame,
            payload: {
              ...(record.frame.payload as any),
              ts: (record.frame.payload as any).ts || record.ts,
            },
          }
        : record.frame;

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
      frame: frameWithTs as any,
    });
    sessionProjections.set(sid, proj);
    sessionStore.touch(sid, record.seq, record.frame.type === "chat");
  }
  sessionStore.save();
  journal.isReplaying = false;

  // Build Fastify Server
  const server = fastify({
    logger: opts.logger !== false,
    bodyLimit: 35 * 1024 * 1024,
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
  });

  setupMcp(server, {
    registry,
    router,
    dispatcher,
    token,
    config,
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
      if (harnessName === "dsh") {
        const adapter = new DshAdapter({
          binPath: hConfig.command,
          args: hConfig.args,
          env: resolvedHarnessEnv,
        });
        adapters.set(harnessName, adapter);
        registry.registerAdapter(harnessName, adapter);
        adapter.onEvent((event) => bus.emit(event));
      } else {
        const adapter = new AcpAdapter({
          kind: harnessName as HarnessKind,
          command: hConfig.command,
          args: hConfig.args,
          env: resolvedHarnessEnv,
        });
        adapters.set(harnessName, adapter);
        registry.registerAdapter(harnessName, adapter);
        adapter.onEvent((event) => bus.emit(event));
      }
    }
  }

  // 2. probe() each harness
  const probedCaps = new Map<string, any>();
  for (const [harnessName, adapter] of adapters.entries()) {
    try {
      const caps = await adapter.probe();
      probedCaps.set(harnessName, caps);
      availableHarnesses.add(harnessName);
      if (diagnostics) {
        // F6-P3-2 regression fix: diagnostics gate means sidecar mode reaches this line,
        // so the exit MUST be stderr (console.warn). console.log here polluted the
        // ready-json stdout channel (caught in P3 review with 3 probed harnesses).
        console.warn(`[${harnessName}] Harness probed successfully (streaming: ${caps.streaming}, mcp: ${Boolean(caps.mcpCapabilities)})`);
      }
    } catch (err: any) {
      if (diagnostics) {
        console.warn(`[${harnessName}] Harness unavailable: ${err.message}; skipping`);
      }
    }
  }

  // 3. createSeat() for each configured seat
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

    if (!adapter || !availableHarnesses.has(seatCfg.harness)) {
      registry.addSeat({
        seatId: seatCfg.seatId,
        harness: seatCfg.harness,
        role: seatCfg.role,
        model: configuredModel,
        adapterId: seatCfg.harness,
        handle: { spec: { ...seatCfg, model: configuredModel }, handleId: seatCfg.seatId },
        status: "offline",
        lastSeenAt: new Date().toISOString(),
      });
      continue;
    }

    try {
      const isLead = seatCfg.role === "lead";
      const mcpUrl = `http://${effectiveHost}:${actualPort}/mcp?seat=${encodeURIComponent(seatCfg.seatId)}&t=${token}`;
      const mcpServers = isLead
        ? [
            {
              type: "http" as const,
              name: "orbit-mesh",
              url: mcpUrl,
              headers: [],
            },
          ]
        : undefined;

      // Ensure relative cwds (e.g. "." in config) resolve to valid absolute path
      const resolvedSeatCwd = path.isAbsolute(seatCfg.cwd)
        ? seatCfg.cwd
        : path.resolve(sessionStore.defaultWorkspace, seatCfg.cwd);

      // Pre-register so MCP handshake during createSeat finds the seat
      const entry: SeatEntry = {
        seatId: seatCfg.seatId,
        harness: seatCfg.harness,
        role: seatCfg.role,
        model: configuredModel,
        adapterId: seatCfg.harness,
        handle: { spec: { ...seatCfg, cwd: resolvedSeatCwd, model: configuredModel }, handleId: seatCfg.seatId },
        status: "idle",
        lastSeenAt: new Date().toISOString(),
      };
      registry.addSeat(entry);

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

      if (opts.logger !== false) {
        console.log(`[${seatCfg.harness}] Seat ${seatCfg.seatId} created and registered (role: ${seatCfg.role})`);
      }
    } catch (err: any) {
      if (diagnostics) {
        console.warn(`[${seatCfg.harness}] Failed to create seat ${seatCfg.seatId}: ${err.message}; registered as offline`);
      }
      const existing = registry.get(seatCfg.seatId);
      if (existing) {
        existing.status = "offline";
      } else {
        registry.addSeat({
          seatId: seatCfg.seatId,
          harness: seatCfg.harness,
          role: seatCfg.role,
          adapterId: seatCfg.harness,
          handle: { spec: seatCfg, handleId: seatCfg.seatId },
          status: "offline",
          lastSeenAt: new Date().toISOString(),
        });
      }
    }
  }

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

      unregisterServerPid(journal.dir);
      journal.close();
      await server.close();
      clearTimeout(watchdogTimer);
    } catch {
      clearTimeout(watchdogTimer);
    }
  };

  const url = `http://${effectiveHost}:${actualPort}/?t=${token}`;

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
    sessionStore,
    attachmentStore,
    getProjection,
    updateProjection,
    shutdown,
  };
}
