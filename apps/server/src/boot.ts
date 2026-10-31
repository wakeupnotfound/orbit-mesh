import { randomBytes } from "node:crypto";
import fastify, { type FastifyInstance } from "fastify";
import fastifyWebsocket from "@fastify/websocket";
import fastifyStatic from "@fastify/static";
import { pino } from "pino";
import path from "node:path";
import { existsSync } from "node:fs";

import type { AgentAdapter } from "@orbit/adapter-sdk";
import { AcpAdapter } from "@orbit/adapter-acp";
import { DshAdapter } from "@orbit/adapter-dsh";
import {
  Dispatcher,
  EventBus,
  SeatRegistry,
  TaskRouter,
  type SeatEntry,
  type TaskRecord,
} from "@orbit/orchestrator";
import type { HarnessKind } from "@orbit/protocol";

import { loadConfig, type OrbitConfig } from "./config.js";
import { setupWebSocket } from "./ws.js";
import { setupHttpRoutes } from "./http.js";
import { setupMcp } from "./mcp.js";
import { toSeatView } from "./views.js";

export interface BootOptions {
  config?: OrbitConfig;
  configPath?: string;
  adaptersOverride?: Map<string, AgentAdapter>;
  logger?: boolean;
}

export interface OrbitServerInstance {
  server: FastifyInstance;
  bus: EventBus;
  registry: SeatRegistry;
  router: TaskRouter;
  dispatcher: Dispatcher;
  config: OrbitConfig;
  token: string;
  url: string;
  shutdown: () => Promise<void>;
}

export async function bootServer(opts: BootOptions = {}): Promise<OrbitServerInstance> {
  const config = opts.config ?? loadConfig(opts.configPath);
  const token =
    config.server.token === "auto"
      ? randomBytes(16).toString("hex")
      : config.server.token;

  const logger = pino({
    level: opts.logger === false ? "silent" : "info",
    serializers: {
      req: (req) => ({
        method: req.method,
        url: req.url,
      }),
    },
  });

  const bus = new EventBus(1000);
  const registry = new SeatRegistry();
  const router = new TaskRouter(registry);
  const dispatcher = new Dispatcher(registry, bus, config.dispatcher);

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

  // 2. probe() each harness - fail gracefully without blocking startup
  const availableHarnesses = new Set<string>();
  for (const [harnessName, adapter] of adapters.entries()) {
    try {
      const caps = await adapter.probe();
      availableHarnesses.add(harnessName);
      logger.info({ harness: harnessName, caps }, "Harness probed successfully");
    } catch (err: any) {
      logger.warn({ harness: harnessName, error: err.message }, "Harness unavailable; skipping");
    }
  }

  // 3. createSeat() for each configured seat
  for (const seatCfg of config.seats) {
    const adapter = adapters.get(seatCfg.harness);
    if (!adapter || !availableHarnesses.has(seatCfg.harness)) {
      logger.warn({ seatId: seatCfg.seatId, harness: seatCfg.harness }, "Seat harness unavailable; registered as offline");
      registry.addSeat({
        seatId: seatCfg.seatId,
        harness: seatCfg.harness,
        role: seatCfg.role,
        adapterId: seatCfg.harness,
        handle: { spec: seatCfg, handleId: seatCfg.seatId },
        status: "offline",
        lastSeenAt: new Date().toISOString(),
      });
      continue;
    }

    try {
      const isLead = seatCfg.role === "lead";
      const mcpUrl = `http://${config.server.host}:${config.server.port}/mcp?seat=${encodeURIComponent(seatCfg.seatId)}&t=${token}`;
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

      const handle = await adapter.createSeat({
        seatId: seatCfg.seatId,
        harness: seatCfg.harness,
        cwd: seatCfg.cwd,
        label: seatCfg.label,
        env: seatCfg.env,
        role: seatCfg.role,
        mcpServers,
      });

      const entry: SeatEntry = {
        seatId: seatCfg.seatId,
        harness: seatCfg.harness,
        role: seatCfg.role,
        adapterId: seatCfg.harness,
        handle,
        status: "idle",
        lastSeenAt: new Date().toISOString(),
      };

      registry.addSeat(entry);
      logger.info({ seatId: seatCfg.seatId, role: seatCfg.role }, "Seat created and registered");
    } catch (err: any) {
      logger.warn({ seatId: seatCfg.seatId, error: err.message }, "Failed to create seat; registered as offline");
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

  // Build Fastify Server
  const server = fastify({
    logger: opts.logger !== false,
  });

  await server.register(fastifyWebsocket);

  // Serve static web app if dist directory exists
  const webDistPath = path.resolve(process.cwd(), "apps/web/dist");
  if (existsSync(webDistPath)) {
    await server.register(fastifyStatic, {
      root: webDistPath,
      prefix: "/",
      wildcard: false,
    });
  }

  // Setup WS and HTTP routes
  setupWebSocket(server, {
    bus,
    registry,
    router,
    dispatcher,
    token,
  });

  setupHttpRoutes(server, {
    registry,
    router,
    dispatcher,
    bus,
    token,
    webDistPath,
  });

  setupMcp(server, {
    registry,
    router,
    dispatcher,
    token,
  });

  let isShuttingDown = false;
  const shutdown = async (): Promise<void> => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    logger.info("Graceful shutdown initiated...");

    // 10s watchdog timeout: force kill process if clean shutdown hangs
    const watchdogTimer = setTimeout(() => {
      logger.error("Shutdown timed out after 10s, forcing exit");
      process.exit(1);
    }, 10_000);
    watchdogTimer.unref();

    try {
      // 1. Cancel active runs by taskId
      for (const task of dispatcher.listTasks()) {
        if (task.state === "queued" || task.state === "running") {
          await dispatcher.cancel(task.envelope.taskId, "Server shutting down");
        }
      }

      // 2. Dispose all seats
      for (const seat of registry.list()) {
        const adapter = registry.getAdapter(seat.adapterId);
        if (adapter) {
          await adapter.dispose(seat.handle).catch(() => {});
        }
      }

      // 3. Close Fastify
      await server.close();
      clearTimeout(watchdogTimer);
      logger.info("Server shutdown completed cleanly");
    } catch (err: any) {
      logger.error({ error: err.message }, "Error during shutdown");
      clearTimeout(watchdogTimer);
    }
  };

  const url = `http://${config.server.host}:${config.server.port}/?t=${token}`;

  return {
    server,
    bus,
    registry,
    router,
    dispatcher,
    config,
    token,
    url,
    shutdown,
  };
}
