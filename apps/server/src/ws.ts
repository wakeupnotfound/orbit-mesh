import type { FastifyInstance } from "fastify";
import type { WebSocket } from "ws";
import {
  ClientFrameSchema,
  type AgentEvent,
  type Attachment,
  type ChatMessage,
  type ClientFrame,
  type ServerFrame,
} from "@orbit/protocol";
import type {
  Dispatcher,
  EventBus,
  SeatEntry,
  SeatRegistry,
  TaskRecord,
  TaskRouter,
} from "@orbit/orchestrator";
import type { StoreState } from "@orbit/projection";
import type { JournalStore } from "./journal.js";
import type { SessionStore } from "./session-store.js";
import type { AttachmentStore } from "./attachment-store.js";
import { toSeatView, toTaskView } from "./views.js";

export interface WebSocketContext {
  bus: EventBus;
  registry: SeatRegistry;
  router: TaskRouter;
  dispatcher: Dispatcher;
  token: string;
  journal?: JournalStore;
  sessionStore: SessionStore;
  attachmentStore: AttachmentStore;
  getProjection: (sessionId?: string) => StoreState;
  updateProjection: (frameOrAction: any, sessionId?: string) => void;
}

export function setupWebSocket(
  server: FastifyInstance,
  ctx: WebSocketContext
): void {
  const activeSockets = new Set<WebSocket>();
  const socketSessionMap = new Map<WebSocket, string>();
  const runIdToSessionId = new Map<string, string>();

  // Heartbeat ping interval
  const pingInterval = setInterval(() => {
    for (const ws of activeSockets) {
      if (ws.readyState === ws.OPEN) {
        try {
          ws.ping();
        } catch {
          // Ignore
        }
      }
    }
  }, 20_000);
  pingInterval.unref();

  // S2-3: Broadcast frame with session isolation
  function broadcastFrame(frame: ServerFrame, sessionId?: string) {
    const str = JSON.stringify(frame);
    for (const ws of activeSockets) {
      if (ws.readyState === ws.OPEN) {
        const sockSession = socketSessionMap.get(ws);
        // Seat frames are global to all sessions
        // Other frames (task, chat, event) are routed strictly to subscribed session
        if (
          frame.type === "seat" ||
          !sessionId ||
          sockSession === sessionId
        ) {
          try {
            ws.send(str);
          } catch {
            // Ignore
          }
        }
      }
    }
  }

  // B2: Central handler for all authoritative server frames
  function handleAuthoritativeFrame(frame: ServerFrame, sessionId?: string) {
    const resolvedSessionId = sessionId || frame.sessionId || ctx.sessionStore.getActive().id;
    const frameWithSession = { ...frame, sessionId: resolvedSessionId };

    // 1. Update session-specific message and state projection
    ctx.updateProjection(frameWithSession, resolvedSessionId);

    // 2. Append to crash-consistent journal ledger with sessionId (B2 & S2-1)
    if (ctx.journal) {
      ctx.journal.appendFrame(frame.seq, frameWithSession, resolvedSessionId);
    }

    // 3. Touch session metadata (lastSeq, message count, updatedAt)
    ctx.sessionStore.touch(resolvedSessionId, frame.seq, frame.type === "chat");

    // 4. Broadcast to active sockets matching session
    broadcastFrame(frameWithSession, resolvedSessionId);
  }

  // P1-2: Single broadcast path for events to activeSockets
  ctx.bus.subscribe((event: AgentEvent, seq: number) => {
    let sessId = ctx.sessionStore.getActive().id;
    if ("runId" in event && event.runId) {
      sessId = runIdToSessionId.get(event.runId) || sessId;
    }
    const frame: ServerFrame = {
      v: 1,
      seq,
      sessionId: sessId,
      type: "event",
      payload: event,
    };
    handleAuthoritativeFrame(frame, sessId);
  });

  // B2 Fix: Monotonically allocate unique seq for task frames
  ctx.dispatcher.onTaskStateChange = (task: TaskRecord) => {
    const seq = ctx.bus.nextSeq();
    const sessId = task.envelope.sessionId || ctx.sessionStore.getActive().id;
    if (task.runId) {
      runIdToSessionId.set(task.runId, sessId);
    }
    const frame: ServerFrame = {
      v: 1,
      seq,
      sessionId: sessId,
      type: "task",
      payload: toTaskView(task),
    };
    handleAuthoritativeFrame(frame, sessId);
  };

  // B2 Fix: Monotonically allocate unique seq for seat frames (seats are global)
  ctx.registry.onSeatChange = (seat: SeatEntry) => {
    const seq = ctx.bus.nextSeq();
    const frame: ServerFrame = {
      v: 1,
      seq,
      type: "seat",
      payload: toSeatView(seat),
    };
    handleAuthoritativeFrame(frame);
  };

  server.get("/ws", { websocket: true }, (socket, req) => {
    // 1. Token validation
    const query = req.query as { t?: string; session?: string };
    const authHeader = req.headers["x-orbit-token"] || req.headers.authorization;
    const providedToken =
      query?.t ||
      (typeof authHeader === "string"
        ? authHeader.replace(/^Bearer\s+/i, "")
        : undefined);

    if (providedToken !== ctx.token) {
      socket.close(1008, "Invalid token");
      return;
    }

    // S2-3: Determine subscribed session ID
    const targetSessionId = query?.session || ctx.sessionStore.getActive().id;
    socketSessionMap.set(socket, targetSessionId);

    // 2. Race-free subscription: buffer events before snapshot is sent
    const pendingBuffer: ServerFrame[] = [];

    const unsubBuffer = ctx.bus.subscribe((event: AgentEvent, seq: number) => {
      const sessId = ("runId" in event && event.runId ? runIdToSessionId.get(event.runId) : undefined) || targetSessionId;
      if (sessId === targetSessionId) {
        pendingBuffer.push({
          v: 1,
          seq,
          sessionId: sessId,
          type: "event",
          payload: event,
        });
      }
    });

    const sendFrame = (f: ServerFrame) => {
      if (socket.readyState === socket.OPEN) {
        socket.send(JSON.stringify(f));
      }
    };

    const serverId = "orbit-mesh-server";
    const initialLastSeq = ctx.bus.lastSeq;

    sendFrame({
      v: 1,
      seq: initialLastSeq,
      sessionId: targetSessionId,
      type: "hello",
      payload: { serverId, resumed: false },
    });

    // P1-3 & S1 & S2-3: Snapshot scoped strictly to targetSessionId
    const sessionMeta = ctx.sessionStore.get(targetSessionId);
    const seats = ctx.registry.list().map(toSeatView);
    const tasks = ctx.dispatcher.listTasks()
      .filter((t) => !t.envelope.sessionId || t.envelope.sessionId === targetSessionId)
      .map(toTaskView);
    const projection = ctx.getProjection(targetSessionId);

    // S1: Cap messages in snapshot to recent 100 + hasMore
    const allMsgs = projection.messages;
    const maxSnapshotMessages = 100;
    const hasMore = allMsgs.length > maxSnapshotMessages;
    const recentMessages = hasMore
      ? allMsgs.slice(-maxSnapshotMessages)
      : allMsgs;

    sendFrame({
      v: 1,
      seq: initialLastSeq,
      sessionId: targetSessionId,
      type: "snapshot",
      payload: {
        sessionId: targetSessionId,
        workspace: sessionMeta?.workspace || process.cwd(),
        seats,
        tasks,
        lastSeq: sessionMeta?.lastSeq || initialLastSeq,
        messages: recentMessages,
        subThreads: projection.subThreads,
        hasMore,
      },
    });

    // 4. Send any events that arrived during snapshot generation
    for (const buffered of pendingBuffer) {
      if (buffered.seq > initialLastSeq) {
        sendFrame(buffered);
      }
    }
    pendingBuffer.length = 0;

    // Disconnect temporary buffer listener, and add socket to activeSockets
    unsubBuffer();
    activeSockets.add(socket);

    // 5. Incoming client messages
    socket.on("message", async (data: Buffer | string) => {
      let raw: unknown;
      try {
        raw = JSON.parse(data.toString());
      } catch {
        return;
      }

      const parsed = ClientFrameSchema.safeParse(raw);
      if (!parsed.success) {
        return;
      }

      const frame: ClientFrame = parsed.data;

      if (frame.type === "resume") {
        // P2-3: Handle resume replay without sequence inversion
        const replay = ctx.bus.replayFrom(frame.payload.lastSeq);
        if (!replay.truncated) {
          sendFrame({
            v: 1,
            seq: frame.payload.lastSeq,
            sessionId: targetSessionId,
            type: "hello",
            payload: { serverId, resumed: true },
          });
          for (const ev of replay.events) {
            sendFrame({
              v: 1,
              seq: (ev as any).seq ?? ctx.bus.lastSeq,
              sessionId: targetSessionId,
              type: "event",
              payload: ev,
            });
          }
        } else {
          // Truncated: send snapshot instead
          sendFrame({
            v: 1,
            seq: ctx.bus.lastSeq,
            sessionId: targetSessionId,
            type: "hello",
            payload: { serverId, resumed: false },
          });
          sendFrame({
            v: 1,
            seq: ctx.bus.lastSeq,
            sessionId: targetSessionId,
            type: "snapshot",
            payload: {
              sessionId: targetSessionId,
              workspace: sessionMeta?.workspace || process.cwd(),
              seats: ctx.registry.list().map(toSeatView),
              tasks,
              lastSeq: ctx.bus.lastSeq,
              messages: recentMessages,
              subThreads: projection.subThreads,
              hasMore,
            },
          });
        }
      } else if (frame.type === "history.before") {
        // S1: Pagination for older messages
        const { limit = 50 } = frame.payload;
        const currentMsgs = ctx.getProjection(targetSessionId).messages;
        const older = currentMsgs.slice(0, Math.min(limit, currentMsgs.length));
        sendFrame({
          v: 1,
          seq: ctx.bus.lastSeq,
          sessionId: targetSessionId,
          type: "history",
          payload: {
            messages: older,
            hasMore: false,
          },
        });
      } else if (frame.type === "send") {
        // User message from agent://user/console -> lead
        const leadSeat = ctx.registry
          .list()
          .find((s) => s.role === "lead");

        if (!leadSeat) {
          sendFrame({
            v: 1,
            seq: ctx.bus.lastSeq,
            sessionId: targetSessionId,
            type: "event",
            payload: {
              type: "adapter.warn",
              code: "lead.not_found",
              message: "No lead seat available to receive user message",
            },
          });
          return;
        }

        const userSessionId = frame.payload.sessionId || socketSessionMap.get(socket) || targetSessionId;
        const attIds = frame.payload.attachments || [];
        const attachments: Attachment[] = attIds
          .map((id) => ctx.attachmentStore.getAttachment(id)?.meta)
          .filter(Boolean) as Attachment[];

        // P1: Authoritative chat message frame with unified seq, journaled and broadcast
        const seq = ctx.bus.nextSeq();
        const userMsg: ChatMessage = {
          id: `usr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          sessionId: userSessionId,
          clientMsgId: frame.payload.clientMsgId,
          sender: "You",
          channel: "user" as const,
          text: frame.payload.text || "",
          attachments: attachments.length > 0 ? attachments : undefined,
          timestamp: new Date().toISOString().slice(11, 19),
        };

        const chatFrame: ServerFrame = {
          v: 1,
          seq,
          sessionId: userSessionId,
          type: "chat",
          payload: userMsg,
        };

        handleAuthoritativeFrame(chatFrame, userSessionId);

        // Auto-title session if still "新会话"
        const sessObj = ctx.sessionStore.get(userSessionId);
        if (sessObj && sessObj.title === "新会话" && frame.payload.text) {
          const cleanTitle = frame.payload.text.slice(0, 40).trim();
          if (cleanTitle) {
            ctx.sessionStore.update(userSessionId, { title: cleanTitle });
          }
        }

        try {
          const taskGoal = frame.payload.text || (attachments.length > 0 ? `[User sent ${attachments.length} attachment(s)]` : "Task");
          const envelope = ctx.router.createTask({
            from: "agent://user/console",
            to: leadSeat.seatId,
            intent: "ask",
            goal: taskGoal,
            parentTaskId: null,
            sessionId: userSessionId,
            attachments: attachments.length > 0 ? attachments : undefined,
          });

          const record: TaskRecord = {
            envelope,
            parentTaskId: null,
            state: "queued",
            createdAt: envelope.createdAt,
          };
          ctx.router.registerTaskRecord(record);

          await ctx.dispatcher.submit(record);
        } catch (err: any) {
          sendFrame({
            v: 1,
            seq: ctx.bus.lastSeq,
            sessionId: userSessionId,
            type: "event",
            payload: {
              type: "adapter.warn",
              code: "task.submit_error",
              message: err.message,
            },
          });
        }
      } else if (frame.type === "approval") {
        const optionId =
          frame.payload.optionId === "allow" ? "allow" : "reject";
        (ctx.dispatcher as any).respondApproval?.(frame.payload.approvalId, optionId);
      }
    });

    socket.on("close", () => {
      socketSessionMap.delete(socket);
      activeSockets.delete(socket);
    });

    socket.on("error", () => {
      socketSessionMap.delete(socket);
      activeSockets.delete(socket);
    });
  });
}
