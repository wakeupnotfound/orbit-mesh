import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import path from "node:path";
import { existsSync, readFileSync } from "node:fs";
import type {
  Dispatcher,
  EventBus,
  SeatRegistry,
  TaskRecord,
  TaskRouter,
} from "@orbit/orchestrator";
import { toSeatView } from "./views.js";

export interface HttpContext {
  registry: SeatRegistry;
  router: TaskRouter;
  dispatcher: Dispatcher;
  bus: EventBus;
  token: string;
  webDistPath: string;
}

export function setupHttpRoutes(
  server: FastifyInstance,
  ctx: HttpContext
): void {
  // Authentication check helper
  const verifyToken = (req: FastifyRequest, reply: FastifyReply): boolean => {
    const query = req.query as { t?: string };
    const authHeader = req.headers["x-orbit-token"] || req.headers.authorization;
    const provided =
      query?.t ||
      (typeof authHeader === "string"
        ? authHeader.replace(/^Bearers+/i, "")
        : undefined);

    if (provided !== ctx.token) {
      reply.status(401).send({ error: "Unauthorized: invalid token" });
      return false;
    }
    return true;
  };

  // 0. GET /api/bootstrap (unauthenticated for localhost web client auto-configuration)
  server.get("/api/bootstrap", async () => {
    return {
      token: ctx.token,
      wsPath: `/ws?t=${ctx.token}`,
      seats: ctx.registry.list().map(toSeatView),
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

      const runHandle = await ctx.dispatcher.submit(record);

      return {
        taskId: envelope.taskId,
        runId: runHandle.runId,
        state: "queued",
      };
    } catch (err: any) {
      reply.status(500).send({ error: err.message });
    }
  });

  // 4. Static fallback to index.html for SPA client-side routing
  if (existsSync(ctx.webDistPath)) {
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
}
