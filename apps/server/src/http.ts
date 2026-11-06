import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import path from "node:path";
import fs, { existsSync, readFileSync } from "node:fs";
import type {
  Dispatcher,
  EventBus,
  SeatEntry,
  SeatRegistry,
  TaskRecord,
  TaskRouter,
} from "@orbit/orchestrator";
import type { OrbitConfig } from "./config.js";
import type { SessionStore } from "./session-store.js";
import type { AttachmentStore } from "./attachment-store.js";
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
  sessionStore: SessionStore;
  attachmentStore: AttachmentStore;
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

  // 4.1 POST /api/harnesses/refresh (authenticated, forces fresh version probe)
  server.post("/api/harnesses/refresh", async (req, reply) => {
    if (!verifyToken(req, reply)) return;
    const views = await versionService.getHarnessViews(ctx.config, ctx.registry, true);
    return {
      harnesses: views,
    };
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
    };

    if (!body?.seatId || !body?.harness) {
      reply.status(400).send({ error: "Missing required seatId or harness" });
      return;
    }

    const adapter = ctx.registry.getAdapter(body.harness);
    if (!adapter) {
      // F6-P0-1: Do not leak internal "adapter" vocabulary; tell the user what to do next.
      const available = Array.from(ctx.availableHarnesses || []);
      const configuredCount = Object.keys(ctx.config.harnesses).length;
      const hint = configuredCount === 0
        ? "当前服务未配置任何 harness。请在 orbit.config.json 的 harnesses 里添加后重启服务。"
        : `该 harness 未在当前服务中启用。可用: ${available.length > 0 ? available.join(", ") : "(无，配置的 harness 均探测失败)"}。请在 orbit.config.json 中添加后重启服务。`;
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
    server.setNotFoundHandler(async (req, reply) => {
      if (req.raw.url && req.raw.url.startsWith("/api/")) {
        reply.status(404).send({ error: "API endpoint not found" });
        return;
      }
      return reply.type("text/html").send(readFileSync(indexPath, "utf8"));
    });
  }
}
