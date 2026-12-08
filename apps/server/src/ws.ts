import type { FastifyInstance } from "fastify";
import type { WebSocket } from "ws";
import {
  ClientFrameSchema,
  redactSensitiveText,
  redactSensitiveValue,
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
import { hasA2uiExpressTags } from "@orbit/a2ui";
import { compileAgentA2uiContent } from "@orbit/a2ui/agent";
import type { JournalStore } from "./journal.js";
import type { SessionStore } from "./session-store.js";
import type { AttachmentStore } from "./attachment-store.js";
import type { OrbitLogger } from "./logger.js";
import { toSeatView, toTaskView } from "./views.js";
import {
  formatAvailableWorkers,
  formatGroupRoster,
  GroupContextTracker,
  resolveMentionTargets,
} from "./group-chat.js";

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
  getSecrets?: () => string[];
  compactSessionNotes?: Map<string, string>;
  groupContext?: GroupContextTracker;
  seatWorktrees?: Map<string, string>;
  orbitLogger?: OrbitLogger;
  onAuthoritativeSinkReady?: (emit: (frame: ServerFrame, sessionId?: string) => void) => void;
}

export function setupWebSocket(
  server: FastifyInstance,
  ctx: WebSocketContext
): void {
  const activeSockets = new Set<WebSocket>();
  const socketSessionMap = new Map<WebSocket, string>();
  const runIdToSessionId = new Map<string, string>();
  const runTextBuffers = new Map<string, string>();
  const runEmittedSurfaces = new Map<string, Set<string>>();
  const runSeatLookup = new Map<string, { seatId?: string; taskId?: string }>();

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

  // Redact sensitive tokens/keys/paths before projecting, journaling, or broadcasting.
  function redactFrame<T extends ServerFrame>(frame: T): T {
    const extraSecrets = ctx.getSecrets ? ctx.getSecrets() : [ctx.token];
    return redactSensitiveValue(frame, { extraSecrets });
  }

  // S2-3: Broadcast frame with session isolation
  function broadcastFrame(frame: ServerFrame, sessionId?: string) {
    const str = JSON.stringify(redactFrame(frame));
    for (const ws of activeSockets) {
      if (ws.readyState === ws.OPEN) {
        const sockSession = socketSessionMap.get(ws);
        // Seat frames are global to all sessions
        // Other frames (task, chat, event) are routed strictly to subscribed session
        if (
          frame.type === "seat" ||
          frame.type === "seat.removed" ||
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
    const redactedFrame = redactFrame({ ...frame, sessionId: resolvedSessionId });

    // 1. Update session-specific message and state projection
    ctx.updateProjection(redactedFrame, resolvedSessionId);

    // 2. Append to crash-consistent journal ledger with sessionId (B2 & S2-1)
    if (ctx.journal) {
      ctx.journal.appendFrame(redactedFrame.seq, redactedFrame, resolvedSessionId);
    }

    // 3. Touch session metadata (lastSeq, message count, updatedAt)
    ctx.sessionStore.touch(resolvedSessionId, redactedFrame.seq, redactedFrame.type === "chat");

    // 4. Broadcast to active sockets matching session
    broadcastFrame(redactedFrame, resolvedSessionId);
  }

  ctx.onAuthoritativeSinkReady?.(handleAuthoritativeFrame);

  // P1-2: Single broadcast path for events to activeSockets
  ctx.bus.subscribe((event: AgentEvent, seq: number) => {
    let sessId = ctx.sessionStore.getActive().id;
    if ("runId" in event && event.runId) {
      sessId = runIdToSessionId.get(event.runId) || sessId;
    }
    if ("taskId" in event && event.taskId) {
      const rec = ctx.router.getTaskRecord(event.taskId);
      if (rec?.envelope.sessionId) {
        sessId = rec.envelope.sessionId;
      }
      if ("runId" in event && event.runId) {
        runIdToSessionId.set(event.runId, sessId);
      }
    }

    if (event.type === "run.started") {
      runSeatLookup.set(event.runId, {
        seatId: event.seatId,
        taskId: event.taskId,
      });
    } else if (
      event.type === "text.delta" &&
      event.channel !== "thought" &&
      event.text
    ) {
      const nextText = (runTextBuffers.get(event.runId) ?? "") + event.text;
      runTextBuffers.set(event.runId, nextText);
      if (hasA2uiExpressTags(nextText)) {
        const compiled = compileAgentA2uiContent({
          text: nextText,
          defaultSurfacePrefix: `run_${event.runId}`,
        });
        let emittedSet = runEmittedSurfaces.get(event.runId);
        if (!emittedSet) {
          emittedSet = new Set();
          runEmittedSurfaces.set(event.runId, emittedSet);
        }
        const meta = runSeatLookup.get(event.runId);
        for (const surf of compiled.surfaces) {
          const sig = `${surf.surfaceId}:${surf.messages.length}`;
          if (emittedSet.has(sig)) continue;
          emittedSet.add(sig);
          queueMicrotask(() => {
            ctx.bus.emit({
              type: "a2ui.messages",
              runId: event.runId,
              taskId: meta?.taskId,
              seatId: meta?.seatId as any,
              surfaceId: surf.surfaceId,
              messages: surf.messages,
            });
          });
        }
      }
    } else if (event.type === "run.finished") {
      runTextBuffers.delete(event.runId);
      runEmittedSurfaces.delete(event.runId);
      runSeatLookup.delete(event.runId);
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

  ctx.registry.onSeatRemove = (seatId: string) => {
    const seq = ctx.bus.nextSeq();
    const frame: ServerFrame = {
      v: 1,
      seq,
      type: "seat.removed",
      payload: { seatId },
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
      ctx.orbitLogger?.warn("ws", "WebSocket connection rejected: unauthorized token", {
        source: "/ws",
      });
      socket.close(1008, "Invalid token");
      return;
    }

    // S2-3: Determine subscribed session ID
    const targetSessionId = query?.session || ctx.sessionStore.getActive().id;
    socketSessionMap.set(socket, targetSessionId);
    ctx.orbitLogger?.info("ws", "WebSocket client connected", {
      source: "/ws",
      sessionId: targetSessionId,
    });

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
        socket.send(JSON.stringify(redactFrame(f)));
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

    const hasRunningTasks = tasks.some((t) => t.state === "running" || t.state === "queued");

    const buildSnapshotPayload = (seqOverride?: number) => {
      const currentProjection = ctx.getProjection(targetSessionId);
      const currentTasks = ctx.dispatcher
        .listTasks()
        .filter((t) => !t.envelope.sessionId || t.envelope.sessionId === targetSessionId)
        .map(toTaskView);
      const allSnapshotMsgs = currentProjection.messages;
      const truncatedMore = allSnapshotMsgs.length > maxSnapshotMessages;
      const sliceMsgs = truncatedMore
        ? allSnapshotMsgs.slice(-maxSnapshotMessages)
        : allSnapshotMsgs;
      const running = currentTasks.some(
        (t) => t.state === "running" || t.state === "queued",
      );
      return {
        sessionId: targetSessionId,
        workspace: sessionMeta?.workspace || process.cwd(),
        seats: ctx.registry.list().map(toSeatView),
        tasks: currentTasks,
        lastSeq: seqOverride ?? initialLastSeq,
        messages: sliceMsgs,
        subThreads: currentProjection.subThreads,
        a2uiSurfaces: currentProjection.a2uiSurfaces,
        runSeatMap: currentProjection.runSeatMap,
        runTaskMap: currentProjection.runTaskMap,
        sessionMetrics: currentProjection.sessionMetrics,
        hasMore: truncatedMore,
        isSubmitting: running || Boolean(currentProjection.isSubmitting),
        activeRunStartedAt: running
          ? currentProjection.activeRunStartedAt || Date.now()
          : null,
      };
    };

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
        lastSeq: initialLastSeq,
        messages: recentMessages,
        subThreads: projection.subThreads,
        a2uiSurfaces: projection.a2uiSurfaces,
        runSeatMap: projection.runSeatMap,
        runTaskMap: projection.runTaskMap,
        sessionMetrics: projection.sessionMetrics,
        hasMore,
        isSubmitting: hasRunningTasks || Boolean(projection.isSubmitting),
        activeRunStartedAt: hasRunningTasks ? (projection.activeRunStartedAt || Date.now()) : null,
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
            payload: buildSnapshotPayload(ctx.bus.lastSeq),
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
      } else if (frame.type === "send" || frame.type === "a2ui.action") {
        const userSessionId =
          frame.payload.sessionId || socketSessionMap.get(socket) || targetSessionId;

        const emitSystemNotice = (text: string) => {
          const seq = ctx.bus.nextSeq();
          const sysMsg: ChatMessage = {
            id: `sys_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            sessionId: userSessionId,
            sender: "System",
            channel: "system",
            text,
            timestamp: new Date().toISOString().slice(11, 19),
          };
          handleAuthoritativeFrame(
            {
              v: 1,
              seq,
              sessionId: userSessionId,
              type: "chat",
              payload: sysMsg,
            },
            userSessionId
          );
        };

        const emitDispatchError = (text: string, code: string, warnMessage: string) => {
          emitSystemNotice(text);
          sendFrame({
            v: 1,
            seq: ctx.bus.lastSeq,
            sessionId: userSessionId,
            type: "event",
            payload: {
              type: "adapter.warn",
              code,
              message: warnMessage,
            },
          });
        };

        const isA2uiAction = frame.type === "a2ui.action";
        const attIds = !isA2uiAction ? (frame.payload.attachments || []) : [];
        const attachments: Attachment[] = attIds
          .map((id) => ctx.attachmentStore.getAttachment(id)?.meta)
          .filter(Boolean) as Attachment[];

        if (isA2uiAction) {
          const requestedSeat = frame.payload.targetSeatId
            ? ctx.registry.get(frame.payload.targetSeatId)
            : undefined;
          const leadSeat = ctx.registry.list().find((s) => s.role === "lead");
          const targetSeat =
            requestedSeat && !requestedSeat.disabled && requestedSeat.status !== "offline"
              ? requestedSeat
              : leadSeat;

          if (!targetSeat) {
            emitDispatchError(
              "发送失败: 未找到可用的主 Agent (Lead Seat)，请先在右侧群成员中配置或启动 Agent 座位。",
              "lead.not_found",
              "未找到主 Agent (Lead Seat)"
            );
            return;
          }
          if (targetSeat.disabled) {
            emitDispatchError(
              `发送失败: 主 Agent (${targetSeat.seatId}) 当前已被禁用，请先在设置中启用后再发送指令。`,
              "lead.disabled",
              `主 Agent (${targetSeat.seatId}) 已被禁用`
            );
            return;
          }

          const seq = ctx.bus.nextSeq();
          const userMsg: ChatMessage = {
            id: `act_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            sessionId: userSessionId,
            clientMsgId: frame.payload.clientMsgId,
            sender: "You",
            channel: "user",
            text: `交互动作: ${frame.payload.name}`,
            a2uiAction: {
              surfaceId: frame.payload.surfaceId,
              actionName: frame.payload.name,
              sourceComponentId: frame.payload.sourceComponentId,
              context: frame.payload.context,
            },
            timestamp: new Date().toISOString().slice(11, 19),
          };
          handleAuthoritativeFrame(
            {
              v: 1,
              seq,
              sessionId: userSessionId,
              type: "chat",
              payload: userMsg,
            },
            userSessionId
          );

          try {
            const baseGoal = `[A2UI Action] 用户在界面 Surface "${frame.payload.surfaceId}" 点击/提交了动作 "${frame.payload.name}" (source="${frame.payload.sourceComponentId}")。\n动作上下文: ${JSON.stringify(frame.payload.context)}`;
            const boundWorktree = ctx.seatWorktrees?.get(targetSeat.seatId);
            const envelope = ctx.router.createTask({
              from: "agent://user/console",
              to: targetSeat.seatId,
              intent: "ask",
              goal: baseGoal,
              clientMsgId: frame.payload.clientMsgId,
              ...(boundWorktree ? { constraints: { cwd: boundWorktree } } : {}),
              context: {
                a2uiAction: {
                  surfaceId: frame.payload.surfaceId,
                  name: frame.payload.name,
                  sourceComponentId: frame.payload.sourceComponentId,
                  context: frame.payload.context,
                },
              },
              parentTaskId: null,
              sessionId: userSessionId,
            });
            const record: TaskRecord = {
              envelope,
              parentTaskId: null,
              state: "queued",
              createdAt: envelope.createdAt,
            };
            ctx.router.registerTaskRecord(record);
            ctx.groupContext?.markSeen(userSessionId, targetSeat.seatId, userMsg.id);
            await ctx.dispatcher.submit(record);
          } catch (err: any) {
            emitDispatchError(
              `提交任务失败: ${err.message}`,
              "task.submit_error",
              err.message
            );
          }
          return;
        }

        // Standard group chat user message (with optional @mentions)
        const text = frame.payload.text || "";
        const resolution = resolveMentionTargets({
          text,
          explicitMentions: frame.payload.mentions,
          seats: ctx.registry.list(),
        });

        if (resolution.usedDefaultLead) {
          const leadSeat = resolution.mentionedSeats[0];
          if (!leadSeat) {
            emitDispatchError(
              "发送失败: 未找到可用的主 Agent (Lead Seat)，请先在右侧群成员中配置或启动 Agent 座位。",
              "lead.not_found",
              "未找到主 Agent (Lead Seat)"
            );
            return;
          }
          if (leadSeat.disabled) {
            emitDispatchError(
              `发送失败: 主 Agent (${leadSeat.seatId}) 当前已被禁用，请先在设置中启用后再发送指令。`,
              "lead.disabled",
              `主 Agent (${leadSeat.seatId}) 已被禁用`
            );
            return;
          }
          if (leadSeat.status === "offline") {
            emitDispatchError(
              `发送失败: 主 Agent (${leadSeat.seatId}) 当前处于离线状态。`,
              "lead.offline",
              `主 Agent (${leadSeat.seatId}) 离线`
            );
            return;
          }
        } else if (resolution.mentionedSeats.length === 0) {
          const detail =
            resolution.unavailableMentions.length > 0
              ? resolution.unavailableMentions
                  .map(
                    (u) =>
                      `${u.seat.label || u.seat.seatId.split("/").pop()} (${
                        u.reason === "disabled" ? "已禁用" : "离线"
                      })`
                  )
                  .join("、")
              : "没有可用的目标群成员";
          emitDispatchError(
            `发送失败: 目标成员不可用 — ${detail}。`,
            "mention.unavailable",
            `目标成员不可用: ${detail}`
          );
          return;
        }

        const seq = ctx.bus.nextSeq();
        const userMsg: ChatMessage = {
          id: `usr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          sessionId: userSessionId,
          clientMsgId: frame.payload.clientMsgId,
          sender: "You",
          channel: "user",
          text,
          mentions: !resolution.usedDefaultLead
            ? resolution.mentionedSeats.map((s) => s.seatId)
            : undefined,
          attachments: attachments.length > 0 ? attachments : undefined,
          timestamp: new Date().toISOString().slice(11, 19),
        };

        handleAuthoritativeFrame(
          {
            v: 1,
            seq,
            sessionId: userSessionId,
            type: "chat",
            payload: userMsg,
          },
          userSessionId
        );

        if (resolution.unavailableMentions.length > 0) {
          const skipped = resolution.unavailableMentions
            .map(
              (u) =>
                `${u.seat.label || u.seat.seatId.split("/").pop()} (${
                  u.reason === "disabled" ? "已禁用" : "离线"
                })`
            )
            .join("、");
          emitSystemNotice(`已跳过不可用群成员: ${skipped}`);
        }

        const sessObj = ctx.sessionStore.get(userSessionId);
        if (sessObj && sessObj.title === "新会话" && text.trim()) {
          const cleanTitle = text.slice(0, 40).trim();
          if (cleanTitle) {
            ctx.sessionStore.update(userSessionId, { title: cleanTitle });
          }
        }

        const baseGoal =
          text ||
          (attachments.length > 0
            ? `[User sent ${attachments.length} attachment(s)]`
            : "Task");
        const compactDigest = ctx.compactSessionNotes?.get(userSessionId);
        if (compactDigest) {
          ctx.compactSessionNotes?.delete(userSessionId);
        }
        const extraSecrets = ctx.getSecrets ? ctx.getSecrets() : [ctx.token];
        const sessionMessages = ctx.getProjection(userSessionId).messages;
        const allSeats = ctx.registry.list();
        const roster = formatGroupRoster(allSeats);
        const availableWorkers = formatAvailableWorkers(allSeats);

        await Promise.all(
          resolution.mentionedSeats.map(async (targetSeat) => {
            try {
              const groupDigest = ctx.groupContext?.buildIncrementalContext({
                sessionId: userSessionId,
                targetSeatId: targetSeat.seatId,
                messages: sessionMessages,
                excludeMessageId: userMsg.id,
                extraSecrets,
              });
              const goalSections: string[] = [];
              if (compactDigest) {
                goalSections.push(`[已压缩的历史对话上下文]\n${compactDigest}`);
              }
              if (groupDigest) {
                goalSections.push(groupDigest);
              }
              const taskGoal =
                goalSections.length > 0
                  ? `${goalSections.join("\n\n")}\n\n[当前群聊指令]\n${baseGoal}`
                  : baseGoal;

              const turnIdempotencyKey = frame.payload.clientMsgId
                ? `${frame.payload.clientMsgId}:${targetSeat.seatId}`
                : undefined;

              const boundWorktree = ctx.seatWorktrees?.get(targetSeat.seatId);
              const envelope = ctx.router.createTask({
                from: "agent://user/console",
                to: targetSeat.seatId,
                intent: "ask",
                goal: taskGoal,
                clientMsgId: frame.payload.clientMsgId,
                idempotencyKey: turnIdempotencyKey,
                ...(boundWorktree ? { constraints: { cwd: boundWorktree } } : {}),
                context:
                  targetSeat.role === "lead"
                    ? { groupMembers: roster, availableWorkers }
                    : undefined,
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
              ctx.groupContext?.markSeen(userSessionId, targetSeat.seatId, userMsg.id);
              await ctx.dispatcher.submit(record);
            } catch (err: any) {
              emitDispatchError(
                `向 ${targetSeat.label || targetSeat.seatId} 提交任务失败: ${err.message}`,
                "task.submit_error",
                err.message
              );
            }
          })
        );
      } else if (frame.type === "message.recall" || frame.type === "message.edit") {
        const userSessionId =
          frame.payload.sessionId || socketSessionMap.get(socket) || targetSessionId;
        const currentProj = ctx.getProjection(userSessionId);
        const targetIdx = currentProj.messages.findIndex(
          (m) =>
            m.channel === "user" &&
            (m.id === frame.payload.messageId ||
              (Boolean(frame.payload.clientMsgId) &&
                m.clientMsgId === frame.payload.clientMsgId))
        );

        if (targetIdx === -1) {
          return;
        }
        const targetMsg = currentProj.messages[targetIdx]!;

        const isEdit = frame.type === "message.edit";
        const editedText = isEdit ? frame.payload.text.trim() : "";
        const preservedAttachments = targetMsg.attachments ?? [];

        if (isEdit && !editedText && preservedAttachments.length === 0) {
          return;
        }

        const editResolution = isEdit
          ? resolveMentionTargets({
              text: editedText,
              explicitMentions: frame.payload.mentions,
              seats: ctx.registry.list(),
            })
          : null;

        if (isEdit && editResolution) {
          if (editResolution.usedDefaultLead) {
            const leadSeat = editResolution.mentionedSeats[0];
            if (!leadSeat || leadSeat.disabled || leadSeat.status === "offline") {
              const errSeq = ctx.bus.nextSeq();
              const errMsg: ChatMessage = {
                id: `sys_err_${Date.now()}`,
                sessionId: userSessionId,
                sender: "System",
                channel: "system",
                text: !leadSeat
                  ? "重新发送失败: 未找到可用的主 Agent (Lead Seat)。"
                  : `重新发送失败: 主 Agent (${leadSeat.seatId}) 当前不可用，请检查启用与在线状态后再发送。`,
                timestamp: new Date().toISOString().slice(11, 19),
              };
              handleAuthoritativeFrame(
                {
                  v: 1,
                  seq: errSeq,
                  sessionId: userSessionId,
                  type: "chat",
                  payload: errMsg,
                },
                userSessionId
              );
              return;
            }
          } else if (editResolution.mentionedSeats.length === 0) {
            const errSeq = ctx.bus.nextSeq();
            handleAuthoritativeFrame(
              {
                v: 1,
                seq: errSeq,
                sessionId: userSessionId,
                type: "chat",
                payload: {
                  id: `sys_err_${Date.now()}`,
                  sessionId: userSessionId,
                  sender: "System",
                  channel: "system",
                  text: "重新发送失败: 被 @ 的目标群成员当前不可用。",
                  timestamp: new Date().toISOString().slice(11, 19),
                },
              },
              userSessionId
            );
            return;
          }
        }

        // Cancel any running/queued tasks for this session first so aborted output settles before rewind
        const cancelReason = isEdit ? "用户重新编辑消息" : "用户撤回消息";
        const activeTasks = ctx.dispatcher
          .listTasks()
          .filter(
            (t) =>
              (!t.envelope.sessionId || t.envelope.sessionId === userSessionId) &&
              (t.state === "running" || t.state === "queued")
          );
        for (const task of activeTasks) {
          await ctx.dispatcher.cancel(task.envelope.taskId, cancelReason).catch(() => {});
        }
        for (const seat of ctx.registry.list()) {
          const seatTaskId = ctx.dispatcher.currentTaskOfSeat(seat.seatId);
          const seatTask = seatTaskId ? ctx.dispatcher.getTask(seatTaskId) : undefined;
          if (
            seatTaskId &&
            (!seatTask?.envelope.sessionId || seatTask.envelope.sessionId === userSessionId)
          ) {
            await ctx.dispatcher.cancel(seatTaskId, cancelReason).catch(() => {});
          }
        }

        // Preserve lightweight context digest for turns strictly before the rewound message
        // and reset CLI harness contexts & group context watermarks so agents forget the rewound turn.
        const extraSecrets = ctx.getSecrets ? ctx.getSecrets() : [ctx.token];
        const priorMsgs = currentProj.messages
          .slice(0, targetIdx)
          .filter(
            (m) =>
              (m.channel === "user" || m.channel === "assistant") &&
              Boolean(m.text?.trim())
          )
          .slice(-8);

        if (priorMsgs.length > 0) {
          const digest = priorMsgs
            .map((m) => {
              const role = m.channel === "user" ? "用户" : m.sender || "Agent";
              const clean = redactSensitiveText(
                (m.text || "").replace(/\s+/g, " ").trim(),
                { extraSecrets }
              ).slice(0, 180);
              return `- ${role}: ${clean}`;
            })
            .join("\n");
          ctx.compactSessionNotes?.set(userSessionId, digest);
        } else {
          ctx.compactSessionNotes?.delete(userSessionId);
        }

        ctx.groupContext?.resetSession(userSessionId);
        await ctx.registry.resetAllSeats().catch(() => {});

        // Broadcast authoritative chat.rewind frame
        const rewindSeq = ctx.bus.nextSeq();
        const rewindTs = new Date().toISOString().slice(11, 19);
        handleAuthoritativeFrame(
          {
            v: 1,
            seq: rewindSeq,
            sessionId: userSessionId,
            type: "chat.rewind",
            payload: {
              targetMessageId: targetMsg.id,
              targetClientMsgId: targetMsg.clientMsgId,
              action: isEdit ? "edit" : "recall",
              recalledText: isEdit ? undefined : targetMsg.text,
              timestamp: rewindTs,
            },
          },
          userSessionId
        );

        const afterRewindCount = ctx
          .getProjection(userSessionId)
          .messages.filter((m) => m.channel === "user").length;
        ctx.sessionStore.update(userSessionId, { messageCount: afterRewindCount });

        if (!isEdit || !editResolution || editResolution.mentionedSeats.length === 0) {
          return;
        }

        // Emit newly edited user message and dispatch to resolved targets
        const editSeq = ctx.bus.nextSeq();
        const editedUserMsg: ChatMessage = {
          id: `usr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          sessionId: userSessionId,
          clientMsgId: frame.payload.newClientMsgId,
          sender: "You",
          channel: "user",
          text: editedText,
          mentions: !editResolution.usedDefaultLead
            ? editResolution.mentionedSeats.map((s) => s.seatId)
            : undefined,
          edited: true,
          attachments: preservedAttachments.length > 0 ? preservedAttachments : undefined,
          timestamp: new Date().toISOString().slice(11, 19),
        };
        handleAuthoritativeFrame(
          {
            v: 1,
            seq: editSeq,
            sessionId: userSessionId,
            type: "chat",
            payload: editedUserMsg,
          },
          userSessionId
        );

        const baseGoal =
          editedText ||
          (preservedAttachments.length > 0
            ? `[User sent ${preservedAttachments.length} attachment(s)]`
            : "Task");
        const compactDigest = ctx.compactSessionNotes?.get(userSessionId);
        if (compactDigest) {
          ctx.compactSessionNotes?.delete(userSessionId);
        }
        const allSeats = ctx.registry.list();
        const roster = formatGroupRoster(allSeats);
        const availableWorkers = formatAvailableWorkers(allSeats);

        await Promise.all(
          editResolution.mentionedSeats.map(async (targetSeat) => {
            try {
              const taskGoal = compactDigest
                ? `[已压缩的历史对话上下文]\n${compactDigest}\n\n[当前群聊指令]\n${baseGoal}`
                : baseGoal;
              const baseKey = frame.payload.newClientMsgId || editedUserMsg.id;
              const envelope = ctx.router.createTask({
                from: "agent://user/console",
                to: targetSeat.seatId,
                intent: "ask",
                goal: taskGoal,
                clientMsgId: frame.payload.newClientMsgId || editedUserMsg.id,
                idempotencyKey: `${baseKey}:${targetSeat.seatId}`,
                context:
                  targetSeat.role === "lead"
                    ? { groupMembers: roster, availableWorkers }
                    : undefined,
                parentTaskId: null,
                sessionId: userSessionId,
                attachments: preservedAttachments.length > 0 ? preservedAttachments : undefined,
              });
              const record: TaskRecord = {
                envelope,
                parentTaskId: null,
                state: "queued",
                createdAt: envelope.createdAt,
              };
              ctx.router.registerTaskRecord(record);
              ctx.groupContext?.markSeen(userSessionId, targetSeat.seatId, editedUserMsg.id);
              await ctx.dispatcher.submit(record);
            } catch (err: any) {
              const errSeq = ctx.bus.nextSeq();
              handleAuthoritativeFrame(
                {
                  v: 1,
                  seq: errSeq,
                  sessionId: userSessionId,
                  type: "chat",
                  payload: {
                    id: `sys_err_${Date.now()}`,
                    sessionId: userSessionId,
                    sender: "System",
                    channel: "system",
                    text: `重新提交任务失败: ${err.message}`,
                    timestamp: new Date().toISOString().slice(11, 19),
                  },
                },
                userSessionId
              );
            }
          })
        );
      } else if (frame.type === "cancel") {
        const targetSess = frame.payload.sessionId || socketSessionMap.get(socket) || targetSessionId;
        const reason = frame.payload.reason || "用户手动暂停思考";
        const targetSeatId = frame.payload.seatId;
        const targetTaskId = frame.payload.taskId;

        if (targetTaskId) {
          await ctx.dispatcher.cancel(targetTaskId, reason).catch(() => {});
        } else if (targetSeatId) {
          const seatTasks = ctx.dispatcher
            .listTasks()
            .filter(
              (t) =>
                t.envelope.to === targetSeatId &&
                (!t.envelope.sessionId || t.envelope.sessionId === targetSess) &&
                (t.state === "running" || t.state === "queued")
            );
          for (const task of seatTasks) {
            await ctx.dispatcher.cancel(task.envelope.taskId, reason).catch(() => {});
          }
          const activeSeatTaskId = ctx.dispatcher.currentTaskOfSeat(targetSeatId);
          const activeSeatTask = activeSeatTaskId
            ? ctx.dispatcher.getTask(activeSeatTaskId)
            : undefined;
          if (
            activeSeatTaskId &&
            (!activeSeatTask?.envelope.sessionId || activeSeatTask.envelope.sessionId === targetSess)
          ) {
            await ctx.dispatcher.cancel(activeSeatTaskId, reason).catch(() => {});
          }
        } else {
          // Cancel running or queued tasks for this session
          const activeTasks = ctx.dispatcher
            .listTasks()
            .filter(
              (t) =>
                (!t.envelope.sessionId || t.envelope.sessionId === targetSess) &&
                (t.state === "running" || t.state === "queued")
            );

          for (const task of activeTasks) {
            await ctx.dispatcher.cancel(task.envelope.taskId, reason);
          }

          // Also check any seat running a task in this session
          for (const seat of ctx.registry.list()) {
            const seatTaskId = ctx.dispatcher.currentTaskOfSeat(seat.seatId);
            const seatTask = seatTaskId ? ctx.dispatcher.getTask(seatTaskId) : undefined;
            if (
              seatTaskId &&
              (!seatTask?.envelope.sessionId || seatTask.envelope.sessionId === targetSess)
            ) {
              await ctx.dispatcher.cancel(seatTaskId, reason);
            }
          }
        }

        const seatLabel = targetSeatId
          ? ctx.registry.get(targetSeatId)?.label || targetSeatId.split("/").pop()
          : undefined;
        // Authoritative broadcast of cancellation chat frame
        const seq = ctx.bus.nextSeq();
        const cancelMsg: ChatMessage = {
          id: `cancel_${Date.now()}`,
          sessionId: targetSess,
          sender: "System",
          channel: "system",
          text: seatLabel
            ? `已暂停 ${seatLabel} 的执行 (${reason})`
            : `已暂停思考 (${reason})`,
          timestamp: new Date().toISOString().slice(11, 19),
        };
        const chatFrame: ServerFrame = {
          v: 1,
          seq,
          sessionId: targetSess,
          type: "chat",
          payload: cancelMsg,
        };
        handleAuthoritativeFrame(chatFrame, targetSess);
      } else if (frame.type === "approval") {
        const optionId =
          frame.payload.optionId === "allow" ? "allow" : "reject";
        (ctx.dispatcher as any).respondApproval?.(frame.payload.approvalId, optionId);
      }
    });

    socket.on("close", () => {
      const closedSess = socketSessionMap.get(socket);
      socketSessionMap.delete(socket);
      activeSockets.delete(socket);
      ctx.orbitLogger?.debug("ws", "WebSocket client disconnected", {
        source: "/ws",
        sessionId: closedSess,
      });
    });

    socket.on("error", () => {
      socketSessionMap.delete(socket);
      activeSockets.delete(socket);
    });
  });
}
