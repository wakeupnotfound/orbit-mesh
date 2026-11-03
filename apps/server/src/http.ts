import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import path from "node:path";
import { existsSync, readFileSync } from "node:fs";
import type {
  Dispatcher,
  EventBus,
  SeatEntry,
  SeatRegistry,
  TaskRecord,
  TaskRouter,
} from "@orbit/orchestrator";
import type { OrbitConfig } from "./config.js";
import { toSeatView } from "./views.js";
import { HarnessVersionService } from "./version.js";

export interface HttpContext {
  registry: SeatRegistry;
  router: TaskRouter;
  dispatcher: Dispatcher;
  bus: EventBus;
  token: string;
  webDistPath: string;
  config: OrbitConfig;
  availableHarnesses?: Set<string>;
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

    const body = req.body as { text?: string };
    if (!body?.text || typeof body.text !== "string") {
      reply.status(400).send({ error: "Missing text in body" });
      return;
    }

    const leadSeat = ctx.registry.list().find((s) => s.role === "lead");
    if (!leadSeat) {
      reply.status(503).send({ error: "No lead seat available" });
      return;
    }

    try {
      const envelope = ctx.router.createTask({
        from: "agent://user/console",
        to: leadSeat.seatId,
        intent: "ask",
        goal: body.text,
        parentTaskId: null,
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

  // 4.1 POST /api/harnesses/refresh (authenticated, forces fresh version probe)
  server.post("/api/harnesses/refresh", async (req, reply) => {
    if (!verifyToken(req, reply)) return;
    const views = await versionService.getHarnessViews(ctx.config, ctx.registry, true);
    return {
      harnesses: views,
    };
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
    };

    if (!body?.seatId || !body?.harness) {
      reply.status(400).send({ error: "Missing required seatId or harness" });
      return;
    }

    const adapter = ctx.registry.getAdapter(body.harness);
    if (!adapter) {
      reply.status(400).send({ error: `Adapter for harness "${body.harness}" not available` });
      return;
    }

    const role = body.role || "worker";
    const isLead = role === "lead";
    const cwd = body.cwd || process.cwd();
    const serverHost = ctx.config.server.host;
    const serverPort = ctx.config.server.port;
    const mcpUrl = `http://${serverHost}:${serverPort}/mcp?seat=${encodeURIComponent(body.seatId)}&t=${ctx.token}`;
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

    try {
      const handle = await adapter.createSeat({
        seatId: body.seatId,
        harness: body.harness as any,
        cwd,
        label: body.label || body.seatId.split("/").pop(),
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
        cwd,
      };

      ctx.registry.addSeat(entry);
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
    const body = req.body as { role?: "lead" | "worker" };

    if (!body?.role || (body.role !== "lead" && body.role !== "worker")) {
      reply.status(400).send({ error: 'Role must be "lead" or "worker"' });
      return;
    }

    const seat = ctx.registry.get(decodedId);
    if (!seat) {
      reply.status(404).send({ error: `Seat ${decodedId} not found` });
      return;
    }

    const res = ctx.registry.setRole(decodedId, body.role);
    reply.send({ ok: true, previousLead: res.previousLead, newLead: res.newLead });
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
      reply.status(404).send({ error: `Seat ${decodedId} not found` });
      return;
    }

    if (seat.status === "working") {
      reply.status(409).send({ error: `Cannot remove seat ${decodedId} while it is working` });
      return;
    }

    const adapter = ctx.registry.getAdapter(seat.adapterId);
    if (adapter) {
      await adapter.dispose(seat.handle).catch(() => {});
    }

    ctx.registry.removeSeat(decodedId);
    reply.send({ ok: true, deleted: decodedId });
  });

  // Fallback for single-page app
  const indexPath = path.join(ctx.webDistPath, "index.html");
  if (existsSync(indexPath)) {
    server.setNotFoundHandler((req, reply) => {
      if (
        req.url.startsWith("/api") ||
        req.url.startsWith("/mcp") ||
        req.url.startsWith("/ws")
      ) {
        reply.status(404).send({ error: "Not found" });
        return;
      }
      reply.type("text/html").send(readFileSync(indexPath, "utf8"));
    });
  }
}
