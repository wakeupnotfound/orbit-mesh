import { randomBytes } from "node:crypto";
import fastify, { type FastifyInstance } from "fastify";
import fastifyWebsocket from "@fastify/websocket";
import fastifyStatic from "@fastify/static";
import path from "node:path";
import { existsSync, mkdirSync } from "node:fs";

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
import type { HarnessKind } from "@orbit/protocol";

import {
  initialStoreState,
  reduceAction,
  type StoreState,
} from "@orbit/projection";
import { loadConfig, type OrbitConfig } from "./config.js";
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
  getProjection: () => StoreState;
  updateProjection: (frameOrAction: any) => void;
  shutdown: () => Promise<void>;
}

export async function bootServer(opts: BootOptions = {}): Promise<OrbitServerInstance> {
  const config = opts.config ?? loadConfig(opts.configPath);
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

  // Restore state from journal on startup (S3 / S4)
  journal.isReplaying = true;
  const { records, maxSeq } = journal.readValidRecords();
  bus.setInitialSeq(maxSeq);

  let serverProjection: StoreState = initialStoreState;
  for (const record of records) {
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

    serverProjection = reduceAction(serverProjection, {
      kind: "frame",
      frame: frameWithTs as any,
    });
  }
  journal.isReplaying = false;

  const getProjection = () => serverProjection;
  const updateProjection = (frameOrAction: any) => {
    if (frameOrAction.kind) {
      serverProjection = reduceAction(serverProjection, frameOrAction);
    } else {
      serverProjection = reduceAction(serverProjection, {
        kind: "frame",
        frame: frameOrAction,
      });
    }
  };

  // Build Fastify Server
  const server = fastify({
    logger: opts.logger !== false,
  });

  await server.register(fastifyWebsocket);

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
      if (harnessName === "dsh") {
        const adapter = new DshAdapter({
          binPath: hConfig.command,
          args: hConfig.args,
          env: hConfig.env,
        });
        adapters.set(harnessName, adapter);
        registry.registerAdapter(harnessName, adapter);
        adapter.onEvent((event) => bus.emit(event));
      } else {
        const adapter = new AcpAdapter({
          kind: harnessName as HarnessKind,
          command: hConfig.command,
          args: hConfig.args,
          env: hConfig.env,
        });
        adapters.set(harnessName, adapter);
        registry.registerAdapter(harnessName, adapter);
        adapter.onEvent((event) => bus.emit(event));
      }
    }
  }

  // 2. probe() each harness
  for (const [harnessName, adapter] of adapters.entries()) {
    try {
      const caps = await adapter.probe();
      availableHarnesses.add(harnessName);
      if (opts.logger !== false) {
        console.log(`[${harnessName}] Harness probed successfully (streaming: ${caps.streaming}, mcp: ${Boolean(caps.mcpCapabilities)})`);
      }
    } catch (err: any) {
      if (opts.logger !== false) {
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

      // Pre-register so MCP handshake during createSeat finds the seat
      const entry: SeatEntry = {
        seatId: seatCfg.seatId,
        harness: seatCfg.harness,
        role: seatCfg.role,
        model: configuredModel,
        adapterId: seatCfg.harness,
        handle: { spec: { ...seatCfg, model: configuredModel }, handleId: seatCfg.seatId },
        status: "idle",
        lastSeenAt: new Date().toISOString(),
      };
      registry.addSeat(entry);

      const handle = await adapter.createSeat({
        seatId: seatCfg.seatId,
        harness: seatCfg.harness,
        cwd: seatCfg.cwd,
        label: seatCfg.label,
        model: configuredModel,
        env: seatCfg.env,
        role: seatCfg.role,
        mcpServers,
      });

      entry.handle = handle;
      entry.agentName = handle.agentInfo?.name;
      entry.agentVersion = handle.agentInfo?.version;
      entry.label = seatCfg.label;
      entry.model = handle.agentInfo?.model || configuredModel;
      entry.cwd = seatCfg.cwd;

      if (handle.pid) {
        registerChild(journal.dir, {
          pid: handle.pid,
          command: seatCfg.harness,
          seatId: seatCfg.seatId,
          startedAt: new Date().toISOString(),
        });
      }

      if (
        handle.agentInfo?.name &&
        !handle.agentInfo.name.toLowerCase().includes(seatCfg.harness.toLowerCase())
      ) {
        if (opts.logger !== false) {
          console.warn(
            `[${seatCfg.harness}] Agent name "${handle.agentInfo.name}" differs from configured harness "${seatCfg.harness}"`
          );
        }
      }

      if (opts.logger !== false) {
        console.log(`[${seatCfg.harness}] Seat ${seatCfg.seatId} created and registered (role: ${seatCfg.role})`);
      }
    } catch (err: any) {
      if (opts.logger !== false) {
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
    getProjection,
    updateProjection,
    shutdown,
  };
}
