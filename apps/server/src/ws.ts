import type { FastifyInstance } from "fastify";
import type { WebSocket } from "ws";
import {
  ClientFrameSchema,
  type AgentEvent,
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
import { toSeatView, toTaskView } from "./views.js";

export interface WebSocketContext {
  bus: EventBus;
  registry: SeatRegistry;
  router: TaskRouter;
  dispatcher: Dispatcher;
  token: string;
  journal?: JournalStore;
  getProjection: () => StoreState;
  updateProjection: (frameOrAction: any) => void;
}

export function setupWebSocket(
  server: FastifyInstance,
  ctx: WebSocketContext
): void {
  const activeSockets = new Set<WebSocket>();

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

  function broadcastFrame(frame: ServerFrame) {
    const str = JSON.stringify(frame);
    for (const ws of activeSockets) {
      if (ws.readyState === ws.OPEN) {
        try {
          ws.send(str);
        } catch {
          // Ignore
        }
      }
    }
  }

  // B2: Central handler for all authoritative server frames
  function handleAuthoritativeFrame(frame: ServerFrame) {
    // 1. Update server-side message and state projection
    ctx.updateProjection(frame);

    // 2. Append to crash-consistent journal ledger (B2)
    if (ctx.journal) {
      ctx.journal.appendFrame(frame.seq, frame);
    }

    // 3. Broadcast to all active sockets
    broadcastFrame(frame);
  }

  // P1-2: Single broadcast path for events to activeSockets
  ctx.bus.subscribe((event: AgentEvent, seq: number) => {
    const frame: ServerFrame = {
      v: 1,
      seq,
      type: "event",
      payload: event,
    };
    handleAuthoritativeFrame(frame);
  });

  // B2 Fix: Monotonically allocate unique seq for task frames
  ctx.dispatcher.onTaskStateChange = (task: TaskRecord) => {
    const seq = ctx.bus.nextSeq();
    const frame: ServerFrame = {
      v: 1,
      seq,
      type: "task",
      payload: toTaskView(task),
    };
    handleAuthoritativeFrame(frame);
  };

  // B2 Fix: Monotonically allocate unique seq for seat frames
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
    const query = req.query as { t?: string };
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

    // 2. Race-free subscription: buffer events before snapshot is sent
    const pendingBuffer: ServerFrame[] = [];

    const unsubBuffer = ctx.bus.subscribe((event: AgentEvent, seq: number) => {
      pendingBuffer.push({
        v: 1,
        seq,
        type: "event",
        payload: event,
      });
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
      type: "hello",
      payload: { serverId, resumed: false },
    });

    // P1-3 & S1: Include current tasks, seats, and messages in snapshot
    const seats = ctx.registry.list().map(toSeatView);
    const tasks = ctx.dispatcher.listTasks().map(toTaskView);
    const projection = ctx.getProjection();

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
      type: "snapshot",
      payload: {
        seats,
        tasks,
        lastSeq: initialLastSeq,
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
            type: "hello",
            payload: { serverId, resumed: true },
          });
          for (const ev of replay.events) {
            sendFrame({
              v: 1,
              seq: (ev as any).seq ?? ctx.bus.lastSeq,
              type: "event",
              payload: ev,
            });
          }
        } else {
          // Truncated: send snapshot instead
          sendFrame({
            v: 1,
            seq: ctx.bus.lastSeq,
            type: "hello",
            payload: { serverId, resumed: false },
          });
          sendFrame({
            v: 1,
            seq: ctx.bus.lastSeq,
            type: "snapshot",
            payload: {
              seats: ctx.registry.list().map(toSeatView),
              tasks: ctx.dispatcher.listTasks().map(toTaskView),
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
        const currentMsgs = ctx.getProjection().messages;
        const older = currentMsgs.slice(0, Math.min(limit, currentMsgs.length));
        sendFrame({
          v: 1,
          seq: ctx.bus.lastSeq,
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
            type: "event",
            payload: {
              type: "adapter.warn",
              code: "lead.not_found",
              message: "No lead seat available to receive user message",
            },
          });
          return;
        }

        // P1: Authoritative chat message frame with unified seq, journaled and broadcast
        const seq = ctx.bus.nextSeq();
        const userMsg = {
          id: `usr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          clientMsgId: frame.payload.clientMsgId,
          sender: "You",
          channel: "user" as const,
          text: frame.payload.text,
          timestamp: new Date().toISOString().slice(11, 19),
        };

        const chatFrame: ServerFrame = {
          v: 1,
          seq,
          type: "chat",
          payload: userMsg,
        };

        handleAuthoritativeFrame(chatFrame);

        try {
          const envelope = ctx.router.createTask({
            from: "agent://user/console",
            to: leadSeat.seatId,
            intent: "ask",
            goal: frame.payload.text,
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
        } catch (err: any) {
          sendFrame({
            v: 1,
            seq: ctx.bus.lastSeq,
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
      activeSockets.delete(socket);
    });

    socket.on("error", () => {
      activeSockets.delete(socket);
    });
  });
}
