import type {
  A2uiSurfaceState,
  AgentEvent,
  ChatMessage,
  SeatView,
  SessionTelemetry,
  TaskView,
  ServerFrame,
} from "@orbit/protocol";
import {
  createEmptySessionMetrics,
  type MeshLinkFlow,
  type StoreState,
  type UiAction,
} from "./types.js";

function isCrossHarnessEdge(
  fromSeatId: string,
  toSeatId: string,
  seats: Record<string, SeatView>,
): boolean {
  const fromSeat = seats[fromSeatId];
  const toSeat = seats[toSeatId];
  if (!fromSeat || !toSeat) return true;
  return fromSeat.harness !== toSeat.harness;
}

function upsertFlow(
  flows: MeshLinkFlow[],
  flow: MeshLinkFlow,
): MeshLinkFlow[] {
  const idx = flows.findIndex((f) => f.id === flow.id);
  const next = [...flows];
  if (idx !== -1) {
    next[idx] = flow;
  } else {
    next.push(flow);
  }
  return next.slice(-16);
}

function finalizeDispatchFlows(
  flows: MeshLinkFlow[],
  taskId: string,
  outcome: "completed" | "failed",
): MeshLinkFlow[] {
  return flows.map((f) =>
    f.taskId === taskId && f.direction === "dispatch" && f.status === "active"
      ? { ...f, status: outcome }
      : f,
  );
}

function resolveSeatDisplayName(
  seat?: SeatView,
  seatId?: string,
  fallback = "Agent",
): string {
  if (seat?.label && seat.label.trim()) return seat.label.trim();
  if (seatId) {
    const tail = seatId.split("/").pop();
    if (tail) return tail;
  }
  return fallback;
}

function hasActiveTasks(tasks: Record<string, TaskView>): boolean {
  return Object.values(tasks).some(
    (t) => t.state === "running" || t.state === "queued",
  );
}

function findStreamTargetIndex(
  messages: ChatMessage[],
  runId: string,
  channel: "assistant" | "thought",
): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.runId !== runId) continue;
    if (m.toolCall || m.approval || m.delegation || m.report) {
      return -1;
    }
    if (m.channel === channel) {
      return i;
    }
    return -1;
  }
  return -1;
}

function attachSurfaceToList(
  list: ChatMessage[],
  surfaceId: string,
  runId: string | undefined,
  sender: string,
  taskId: string | undefined,
  ts: string,
  meta?: {
    senderSeatId?: string;
    senderRole?: SeatView["role"];
    senderHarness?: SeatView["harness"];
    replyToTaskId?: string;
  },
): ChatMessage[] {
  const next = [...list];
  const existingIdx = next.findLastIndex(
    (m) =>
      m.channel === "assistant" &&
      !m.toolCall &&
      !m.approval &&
      !m.delegation &&
      (runId ? m.runId === runId : false),
  );
  if (existingIdx !== -1) {
    const existing = next[existingIdx]!;
    const currentSurfaces = existing.a2uiSurfaces ?? [];
    if (!currentSurfaces.includes(surfaceId)) {
      next[existingIdx] = {
        ...existing,
        a2uiSurfaces: [...currentSurfaces, surfaceId],
      };
    }
    return next;
  }

  next.push({
    id: `a2ui_${runId ?? "session"}_${surfaceId}`,
    runId,
    taskId,
    sender,
    senderSeatId: meta?.senderSeatId,
    senderRole: meta?.senderRole,
    senderHarness: meta?.senderHarness,
    replyToTaskId: meta?.replyToTaskId,
    channel: "assistant",
    a2uiSurfaces: [surfaceId],
    timestamp: ts,
  });
  return next;
}

export function formatTimestamp(ts?: string | number): string {
  if (!ts) return new Date().toISOString().slice(11, 19);
  if (typeof ts === "string") {
    if (ts.includes("T")) {
      return ts.slice(11, 19);
    }
    return ts;
  }
  return new Date(ts).toISOString().slice(11, 19);
}

const REPORT_STATUS_SET = new Set(["done", "partial", "blocked", "failed"]);

function isOrbitReportPayload(val: unknown): boolean {
  if (!val || typeof val !== "object" || Array.isArray(val)) return false;
  const obj = val as Record<string, unknown>;
  if (typeof obj.status !== "string" || !REPORT_STATUS_SET.has(obj.status)) {
    return false;
  }
  if (typeof obj.summary !== "string") return false;
  return (
    Array.isArray(obj.evidence) ||
    Array.isArray(obj.artifacts) ||
    Array.isArray(obj.openQuestions) ||
    Array.isArray(obj.nextSuggestions)
  );
}

export function parseReportFromText(text: string): { cleanText: string; report?: any } {
  const reportMatch = text.match(/\`\`\`report\s*([\s\S]*?)\s*\`\`\`/);
  if (reportMatch && reportMatch[1]) {
    try {
      const report = JSON.parse(reportMatch[1]);
      const cleanText = text
        .replace(reportMatch[0], "")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
      return { cleanText, report };
    } catch {
      return { cleanText: text };
    }
  }

  // Fallback: detect Orbit structured report emitted inside ```json ... ``` or ``` ... ```
  const fenceRegex = /\`\`\`(?:json)?\s*([\s\S]*?)\s*\`\`\`/gi;
  let lastMatchedBlock: { full: string; parsed: any } | null = null;
  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(text)) !== null) {
    const body = match[1]?.trim();
    if (!body || !body.startsWith("{")) continue;
    try {
      const parsed = JSON.parse(body);
      if (isOrbitReportPayload(parsed)) {
        lastMatchedBlock = { full: match[0], parsed };
      }
    } catch {
      // Ignore non-JSON or incomplete fenced blocks while streaming
    }
  }

  if (lastMatchedBlock) {
    const cleanText = text
      .replace(lastMatchedBlock.full, "")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    return { cleanText, report: lastMatchedBlock.parsed };
  }

  return { cleanText: text };
}

function resolveRunContext(
  runId: string,
  runSeatMap: Record<string, string>,
  runTaskMap: Record<string, string>,
  tasks: Record<string, TaskView>,
  seats: Record<string, SeatView>,
): { seatId?: string; taskId?: string; seat?: SeatView; isLead: boolean } {
  let seatId = runSeatMap[runId];
  let taskId = runTaskMap[runId];

  // Fallback for reconnects/snapshots where runSeatMap/runTaskMap may not yet have this runId:
  // Adapter runIds follow `${taskId}_${timestamp}` format.
  if (!taskId || !seatId) {
    for (const task of Object.values(tasks)) {
      if (runId === task.taskId || runId.startsWith(`${task.taskId}_`)) {
        taskId = taskId ?? task.taskId;
        seatId = seatId ?? task.to;
        break;
      }
    }
  }

  const seat = seatId ? seats[seatId] : undefined;
  const isLead = seat
    ? seat.role === "lead"
    : seatId
    ? seatId.includes("/lead")
    : runId.includes("lead");

  return { seatId, taskId, seat, isLead };
}

export function reduceAction(state: StoreState, action: UiAction): StoreState {
  if (action.kind === "local") {
    const nextSeats = { ...state.seats };
    if (action.targetSeatIds && action.targetSeatIds.length > 0) {
      for (const sid of action.targetSeatIds) {
        const target = nextSeats[sid];
        if (target && !target.disabled && target.status !== "offline") {
          nextSeats[sid] = { ...target, status: "working" };
        }
      }
    } else {
      const leadSeat = Object.values(nextSeats).find((s) => s.role === "lead");
      if (leadSeat) {
        nextSeats[leadSeat.seatId] = {
          ...leadSeat,
          status: "working",
        };
      }
    }

    return {
      ...state,
      seats: nextSeats,
      messages: [...state.messages, action.message],
      activeFlows: state.activeFlows,
      isSubmitting: true,
      activeRunStartedAt: state.activeRunStartedAt ?? Date.now(),
      lastWarning: null,
    };
  }

  if (action.kind === "submit_start") {
    return {
      ...state,
      isSubmitting: true,
      activeRunStartedAt: state.activeRunStartedAt ?? Date.now(),
      lastWarning: null,
    };
  }

  if (action.kind === "switch_session") {
    return {
      ...state,
      sessionId: action.sessionId,
      isSubmitting: false,
      activeRunStartedAt: null,
      lastWarning: null,
      a2uiSurfaces: {},
      activeFlows: [],
      sessionMetrics: createEmptySessionMetrics(),
    };
  }

  if (action.kind === "cancel") {
    const nextSeats = { ...state.seats };
    if (action.seatId) {
      const target = nextSeats[action.seatId];
      if (target && (target.status === "working" || target.status === "waiting")) {
        nextSeats[action.seatId] = { ...target, status: "idle" };
      }
    } else {
      for (const [sid, seat] of Object.entries(nextSeats)) {
        if (seat.status === "working" || seat.status === "waiting") {
          nextSeats[sid] = { ...seat, status: "idle" };
        }
      }
    }
    const stillBusy = Object.values(nextSeats).some(
      (s) => s.status === "working" || s.status === "waiting",
    );
    const cancelMsg: ChatMessage = {
      id: `cancel_${Date.now()}`,
      sender: "System",
      channel: "system",
      text: `已暂停思考 (${action.reason || "用户手动暂停"})`,
      timestamp: formatTimestamp(),
    };
    return {
      ...state,
      seats: nextSeats,
      isSubmitting: stillBusy,
      activeRunStartedAt: stillBusy ? state.activeRunStartedAt : null,
      lastWarning: null,
      messages: [...state.messages, cancelMsg],
    };
  }

  if (action.kind === "rewind") {
    return reduceChatRewind(state, {
      targetMessageId: action.targetMessageId,
      targetClientMsgId: action.targetClientMsgId,
      action: action.action,
      recalledText: action.recalledText,
      timestamp: action.timestamp,
    });
  }

  const f = action.frame;
  switch (f.type) {
    case "event":
      return reduceEvent(state, { ...f.payload, seq: f.seq });
    case "task":
      return reduceTask(state, f.payload);
    case "seat":
      return reduceSeat(state, f.payload);
    case "seat.removed":
      return reduceSeatRemoved(
        { ...state, lastSeq: Math.max(state.lastSeq, f.seq) },
        f.payload.seatId,
      );
    case "snapshot":
      return applySnapshot(state, f.payload);
    case "chat":
      return reduceChat(state, f.payload);
    case "chat.rewind":
      return reduceChatRewind(
        { ...state, lastSeq: Math.max(state.lastSeq, f.seq) },
        f.payload,
      );
    case "hello":
      return { ...state, lastSeq: f.seq };
    default:
      return state;
  }
}

export function applySnapshot(
  state: StoreState,
  snapshot: {
    sessionId?: string;
    workspace?: string;
    seats: SeatView[];
    tasks: TaskView[];
    lastSeq?: number;
    messages?: ChatMessage[];
    subThreads?: Record<string, ChatMessage[]>;
    a2uiSurfaces?: Record<string, A2uiSurfaceState>;
    runSeatMap?: Record<string, string>;
    runTaskMap?: Record<string, string>;
    sessionMetrics?: SessionTelemetry;
    hasMore?: boolean;
    isSubmitting?: boolean;
    activeRunStartedAt?: number | null;
  }
): StoreState {
  const seatsMap = Object.fromEntries(snapshot.seats.map((s) => [s.seatId, s]));
  const tasksMap = Object.fromEntries(snapshot.tasks.map((t) => [t.taskId, t]));

  // S7 & F4-#1: Deduplicate server snapshot messages with local unconfirmed messages
  const isDifferentSession = Boolean(
    snapshot.sessionId && state.sessionId && snapshot.sessionId !== state.sessionId
  );

  let mergedMessages: ChatMessage[] = [];
  if (snapshot.messages !== undefined) {
    const serverMsgs = snapshot.messages;
    const serverClientMsgIds = new Set(
      serverMsgs.map((m) => m.clientMsgId).filter(Boolean)
    );
    const serverIds = new Set(serverMsgs.map((m) => m.id));

    // Only keep pending local messages if in the same session
    const pendingLocal = isDifferentSession
      ? []
      : state.messages.filter(
          (m) =>
            m.channel === "user" &&
            !serverIds.has(m.id) &&
            (!m.clientMsgId || !serverClientMsgIds.has(m.clientMsgId))
        );

    mergedMessages = [...serverMsgs, ...pendingLocal];
  } else {
    mergedMessages = isDifferentSession ? [] : state.messages;
  }

  // Requirement 2: Do not leak isSubmitting to another session!
  const hasRunningTask = snapshot.tasks.some(
    (t) => t.state === "running" || t.state === "queued"
  );
  const resolvedIsSubmitting =
    snapshot.isSubmitting !== undefined
      ? snapshot.isSubmitting
      : isDifferentSession
      ? hasRunningTask
      : hasRunningTask || Boolean(state.isSubmitting);

  const resolvedRunStartedAt =
    snapshot.activeRunStartedAt !== undefined
      ? snapshot.activeRunStartedAt
      : isDifferentSession
      ? (hasRunningTask ? Date.now() : null)
      : (hasRunningTask ? (state.activeRunStartedAt || Date.now()) : null);

  return {
    ...state,
    sessionId: snapshot.sessionId ?? state.sessionId,
    workspace: snapshot.workspace ?? state.workspace,
    seats: seatsMap,
    tasks: tasksMap,
    messages: mergedMessages,
    subThreads: isDifferentSession ? (snapshot.subThreads ?? {}) : (snapshot.subThreads ?? state.subThreads),
    a2uiSurfaces: isDifferentSession
      ? (snapshot.a2uiSurfaces ?? {})
      : (snapshot.a2uiSurfaces ?? state.a2uiSurfaces),
    activeFlows: isDifferentSession ? [] : state.activeFlows,
    sessionMetrics:
      snapshot.sessionMetrics ??
      (isDifferentSession
        ? createEmptySessionMetrics()
        : state.sessionMetrics ?? createEmptySessionMetrics()),
    activeApproval: isDifferentSession ? null : state.activeApproval,
    runSeatMap:
      snapshot.runSeatMap ?? (isDifferentSession ? {} : state.runSeatMap),
    runTaskMap:
      snapshot.runTaskMap ?? (isDifferentSession ? {} : state.runTaskMap),
    lastSeq: snapshot.lastSeq ?? state.lastSeq,
    isSubmitting: resolvedIsSubmitting,
    activeRunStartedAt: resolvedRunStartedAt,
    lastWarning: isDifferentSession ? null : (state.lastWarning ?? null),
  };
}

export function reduceEvent(
  state: StoreState,
  event: AgentEvent & { seq?: number }
): StoreState {
  const nextSeats = { ...state.seats };
  const nextTasks = { ...state.tasks };
  let nextMessages = [...state.messages];
  const nextSubThreads = { ...state.subThreads };
  const nextA2uiSurfaces: Record<string, A2uiSurfaceState> = {
    ...state.a2uiSurfaces,
  };
  const nextRunSeatMap = { ...state.runSeatMap };
  const nextRunTaskMap = { ...state.runTaskMap };
  let nextActiveApproval = state.activeApproval;
  let nextActiveFlows = [...state.activeFlows];
  let nextSessionMetrics = state.sessionMetrics ?? createEmptySessionMetrics();
  const nextSeq = event.seq ?? state.lastSeq;
  let nextIsSubmitting = state.isSubmitting;
  let nextActiveRunStartedAt = state.activeRunStartedAt;
  let nextLastWarning = state.lastWarning ?? null;

  switch (event.type) {
    case "seat.ready": {
      const existing = nextSeats[event.seatId];
      if (existing) {
        nextSeats[event.seatId] = {
          ...existing,
          status: "idle",
        };
      }
      break;
    }

    case "run.started": {
      // F2-1: Map runId to seatId and taskId
      const task = nextTasks[event.taskId];
      const seatId =
        event.seatId ||
        task?.to ||
        Object.values(nextSeats).find((s) => s.role === "lead")?.seatId ||
        "unknown";

      nextRunSeatMap[event.runId] = seatId;
      nextRunTaskMap[event.runId] = event.taskId;

      const seat = nextSeats[seatId];
      const isLead = seat
        ? seat.role === "lead"
        : seatId
        ? seatId.includes("/lead")
        : event.runId.includes("lead");

      nextLastWarning = null;
      nextIsSubmitting = true;
      if (!nextActiveRunStartedAt) {
        nextActiveRunStartedAt = Date.now();
      }

      const isDelegation =
        Boolean(task?.parentTaskId) ||
        Boolean(
          task &&
            task.from !== "agent://user/console" &&
            !task.from.includes("console"),
        );

      if (isDelegation && task) {
        const delIdx = nextMessages.findIndex(
          (m) => m.delegation && m.delegation.taskId === event.taskId,
        );
        if (delIdx === -1) {
          const fromSeat = nextSeats[task.from];
          nextMessages.push({
            id: `del_${event.taskId}`,
            taskId: event.taskId,
            runId: event.runId,
            sender: resolveSeatDisplayName(fromSeat, task.from, "Leader"),
            senderSeatId: task.from,
            senderRole: fromSeat?.role,
            senderHarness: fromSeat?.harness,
            channel: "system",
            delegation: {
              taskId: event.taskId,
              fromSeatId: task.from,
              toSeatId: seatId,
              goal: task.goal,
              status: "running",
              startedAt: event.seq ?? 0,
            },
            timestamp: formatTimestamp((event as any).ts),
          });
        }
      }

      if (task) {
        nextTasks[event.taskId] = {
          ...task,
          state: "running",
          startedAt: "2026-11-02T12:00:00.000Z",
        };

        const targetSeat = nextSeats[task.to];
        if (targetSeat) {
          nextSeats[task.to] = {
            ...targetSeat,
            status: "working",
          };

          const isFromConsole =
            task.from === "agent://user/console" || task.from.includes("console");
          const isToLead = targetSeat.role === "lead" || task.to.includes("lead");
          if (!isFromConsole && !isToLead) {
            nextActiveFlows = upsertFlow(nextActiveFlows, {
              id: `dispatch_${task.taskId}`,
              taskId: task.taskId,
              runId: event.runId,
              fromSeatId: task.from,
              toSeatId: task.to,
              isCrossHarness: isCrossHarnessEdge(task.from, task.to, nextSeats),
              direction: "dispatch",
              status: "active",
              seq: nextSeq,
            });
          }
        }
      } else if (seat && !isLead) {
        nextSeats[seatId] = { ...seat, status: "working" };
      }
      break;
    }

    case "text.delta": {
      const { seatId, taskId, seat } = resolveRunContext(
        event.runId,
        nextRunSeatMap,
        nextRunTaskMap,
        nextTasks,
        nextSeats,
      );
      const task = taskId ? nextTasks[taskId] : undefined;

      if (event.channel !== "thought") {
        nextLastWarning = null;
        if (!hasActiveTasks(nextTasks)) {
          nextIsSubmitting = false;
          nextActiveRunStartedAt = null;
        }
      }

      const channel: "assistant" | "thought" = event.channel ?? "assistant";
      const targetIdx = findStreamTargetIndex(nextMessages, event.runId, channel);

      if (targetIdx !== -1) {
        const lastMsg = nextMessages[targetIdx]!;
        const combinedText = (lastMsg.text ?? "") + event.text;
        const { cleanText, report } = parseReportFromText(combinedText);
        nextMessages[targetIdx] = {
          ...lastMsg,
          text: cleanText,
          report: report ?? lastMsg.report,
        };
      } else {
        const { cleanText, report } = parseReportFromText(event.text);
        const msgId = event.seq
          ? `msg_seq_${event.seq}`
          : `msg_${event.runId}_${nextMessages.length}`;
        nextMessages.push({
          id: msgId,
          runId: event.runId,
          taskId,
          sender: resolveSeatDisplayName(seat, seatId),
          senderSeatId: seatId,
          senderRole: seat?.role,
          senderHarness: seat?.harness,
          replyToTaskId: task?.parentTaskId ?? undefined,
          channel,
          text: cleanText,
          report,
          timestamp: formatTimestamp((event as any).ts),
        });
      }
      break;
    }

    case "tool.call": {
      const { seatId, taskId, seat } = resolveRunContext(
        event.runId,
        nextRunSeatMap,
        nextRunTaskMap,
        nextTasks,
        nextSeats,
      );
      const task = taskId ? nextTasks[taskId] : undefined;

      const toolMsg: ChatMessage = {
        id: event.toolCallId
          ? `tool_${event.toolCallId}`
          : `tool_${event.runId}_${event.name}_${nextMessages.length}`,
        runId: event.runId,
        taskId,
        sender: resolveSeatDisplayName(seat, seatId, "Tool"),
        senderSeatId: seatId,
        senderRole: seat?.role,
        senderHarness: seat?.harness,
        replyToTaskId: task?.parentTaskId ?? undefined,
        channel: "system",
        toolCall: {
          toolCallId: event.toolCallId,
          name: event.name,
          input: event.input,
        },
        timestamp: formatTimestamp((event as any).ts),
      };

      const existingIdx = event.toolCallId
        ? nextMessages.findIndex((m) => m.toolCall?.toolCallId === event.toolCallId)
        : -1;
      if (existingIdx !== -1) {
        const prev = nextMessages[existingIdx]!;
        nextMessages[existingIdx] = {
          ...prev,
          toolCall: {
            ...prev.toolCall!,
            name: event.name || prev.toolCall!.name,
            input:
              event.input && Object.keys(event.input).length > 0
                ? event.input
                : prev.toolCall!.input,
          },
        };
      } else {
        nextMessages.push(toolMsg);
      }
      break;
    }

    case "tool.result": {
      const idx = nextMessages.findLastIndex(
        (m: ChatMessage) =>
          m.toolCall &&
          ((event.toolCallId && m.toolCall.toolCallId === event.toolCallId) ||
            (!event.toolCallId &&
              m.runId === event.runId &&
              m.toolCall.name === event.name) ||
            (!event.toolCallId && m.toolCall.name === event.name)),
      );
      if (idx !== -1) {
        const msg = nextMessages[idx]!;
        nextMessages[idx] = {
          ...msg,
          toolCall: {
            ...msg.toolCall!,
            ok: event.ok,
            output: event.output,
          },
        };
      }
      break;
    }

    case "approval.requested": {
      nextActiveApproval = {
        approvalId: event.approvalId,
        runId: event.runId,
        title: event.title,
        detail: event.detail,
      };

      for (const [sid, seat] of Object.entries(nextSeats)) {
        if (seat.status === "working") {
          nextSeats[sid] = { ...seat, status: "waiting" };
        }
      }

      nextMessages.push({
        id: `approval_${event.approvalId}`,
        runId: event.runId,
        sender: "System",
        channel: "system",
        approval: {
          approvalId: event.approvalId,
          title: event.title,
          detail: event.detail,
        },
        timestamp: formatTimestamp((event as any).ts),
      });
      break;
    }

    case "report": {
      const { seatId, taskId, seat } = resolveRunContext(
        event.runId,
        nextRunSeatMap,
        nextRunTaskMap,
        nextTasks,
        nextSeats,
      );
      const task = taskId ? nextTasks[taskId] : undefined;

      nextMessages.push({
        id: `rep_${event.runId}_${nextSeq}`,
        runId: event.runId,
        taskId,
        sender: resolveSeatDisplayName(seat, seatId, "Report"),
        senderSeatId: seatId,
        senderRole: seat?.role,
        senderHarness: seat?.harness,
        replyToTaskId: task?.parentTaskId ?? undefined,
        channel: "assistant",
        report: event.report,
        timestamp: formatTimestamp((event as any).ts),
      });

      if (taskId) {
        const delIdx = nextMessages.findIndex(
          (m) => m.delegation && m.delegation.taskId === taskId,
        );
        if (delIdx !== -1) {
          const delMsg = nextMessages[delIdx]!;
          nextMessages[delIdx] = {
            ...delMsg,
            delegation: {
              ...delMsg.delegation!,
              summary: event.report.summary,
            },
          };
        }
      }
      break;
    }

    case "a2ui.messages": {
      const resolved = event.runId
        ? resolveRunContext(
            event.runId,
            nextRunSeatMap,
            nextRunTaskMap,
            nextTasks,
            nextSeats,
          )
        : undefined;
      const seatId = event.seatId ?? resolved?.seatId;
      const seat = seatId ? nextSeats[seatId] : undefined;
      const taskId = event.taskId ?? resolved?.taskId;
      const task = taskId ? nextTasks[taskId] : undefined;

      const ts = formatTimestamp((event as any).ts);
      const hasDelete = event.messages.some(
        (m) => m && typeof m === "object" && "deleteSurface" in m,
      );
      if (hasDelete) {
        delete nextA2uiSurfaces[event.surfaceId];
      } else {
        const createMsg = event.messages.find(
          (m) => m && typeof m === "object" && "createSurface" in m,
        ) as { createSurface?: { catalogId?: string } } | undefined;
        const existing = nextA2uiSurfaces[event.surfaceId];
        nextA2uiSurfaces[event.surfaceId] = {
          surfaceId: event.surfaceId,
          catalogId:
            createMsg?.createSurface?.catalogId ?? existing?.catalogId,
          title: event.title ?? existing?.title,
          sourceSeatId: seatId ?? existing?.sourceSeatId,
          taskId: taskId ?? existing?.taskId,
          runId: event.runId ?? existing?.runId,
          messages: createMsg
            ? [...event.messages]
            : [...(existing?.messages ?? []), ...event.messages],
          updatedAt: ts,
        };

        const senderName = resolveSeatDisplayName(seat, seatId);
        nextMessages = attachSurfaceToList(
          nextMessages,
          event.surfaceId,
          event.runId,
          senderName,
          taskId,
          ts,
          {
            senderSeatId: seatId,
            senderRole: seat?.role,
            senderHarness: seat?.harness,
            replyToTaskId: task?.parentTaskId ?? undefined,
          },
        );
      }
      break;
    }

    case "run.finished": {
      nextLastWarning = null;

      const { seatId, taskId, seat, isLead } = resolveRunContext(
        event.runId,
        nextRunSeatMap,
        nextRunTaskMap,
        nextTasks,
        nextSeats,
      );

      const existingTask = taskId ? nextTasks[taskId] : undefined;
      const isTimeoutStop =
        event.status === "timeout" || existingTask?.state === "timeout";

      // Update task first so hasActiveTasks(nextTasks) reflects completion accurately
      let finishedTask: TaskView | undefined;
      if (taskId && nextTasks[taskId]) {
        const curTask = nextTasks[taskId]!;
        const outcomeState =
          curTask.state === "timeout" && event.status === "cancelled"
            ? "timeout"
            : event.status === "ok"
            ? "done"
            : event.status === "timeout"
            ? "timeout"
            : event.status === "cancelled" || event.status === "interrupted"
            ? "cancelled"
            : "failed";
        nextTasks[taskId] = {
          ...curTask,
          state: outcomeState,
          finishedAt: curTask.finishedAt || "2026-11-02T12:00:00.000Z",
        };
        finishedTask = nextTasks[taskId];
      } else {
        for (const [tid, task] of Object.entries(nextTasks)) {
          if (task.state === "running") {
            const outcomeState =
              event.status === "ok"
                ? "done"
                : event.status === "timeout"
                ? "timeout"
                : event.status === "cancelled" || event.status === "interrupted"
                ? "cancelled"
                : "failed";
            nextTasks[tid] = {
              ...task,
              state: outcomeState,
              finishedAt: "2026-11-02T12:00:00.000Z",
            };
            finishedTask = nextTasks[tid];
            break;
          }
        }
      }

      if (taskId) {
        const delIdx = nextMessages.findIndex(
          (m) => m.delegation && m.delegation.taskId === taskId,
        );
        if (delIdx !== -1) {
          const delMsg = nextMessages[delIdx]!;
          nextMessages[delIdx] = {
            ...delMsg,
            delegation: {
              ...delMsg.delegation!,
              status: event.status === "ok" ? "done" : "failed",
              ...(event.error ? { error: event.error } : {}),
            },
          };
        }
      }

      const memberName =
        seat || seatId
          ? resolveSeatDisplayName(seat, seatId)
          : isLead
          ? "主 Agent"
          : "Agent";
      const producedContent = nextMessages.some(
        (m) =>
          m.runId === event.runId &&
          m.channel === "assistant" &&
          (Boolean(m.text) ||
            Boolean(m.a2uiSurfaces?.length) ||
            Boolean(m.report)),
      );
      const isFailureStop = event.status === "failed";
      const isInterruptStop =
        event.status === "cancelled" || event.status === "interrupted";
      const prevMsg = nextMessages[nextMessages.length - 1];
      const alreadyHasCancelNotice = Boolean(
        prevMsg && prevMsg.channel === "system" && prevMsg.id.startsWith("cancel_"),
      );

      let noticeText: string | null = null;
      if (isTimeoutStop) {
        noticeText = `${memberName} 执行超时，当前轮次已自动中止。请精简任务范围或点击「压缩上下文」后重试。`;
      } else if (isFailureStop) {
        const errStr = event.error || "";
        if (/auth|unauthori|credential|token/i.test(errStr)) {
          noticeText = `${memberName} 运行失败: 认证未通过 (${event.error})。请检查 API Key、凭据配置或本地代理。`;
        } else {
          noticeText = `${memberName} 运行失败: ${event.error || "执行异常"}`;
        }
      } else if (isInterruptStop) {
        if (!alreadyHasCancelNotice) {
          noticeText = event.error
            ? `${memberName} 执行已中断: ${event.error}`
            : `${memberName} 已停止，未生成最终答复。`;
        }
      } else if (!producedContent && !existingTask?.parentTaskId) {
        noticeText = `${memberName} 未给出回复内容。`;
      }

      if (noticeText) {
        nextMessages.push({
          id: `fb_${event.runId}_${nextSeq}`,
          runId: event.runId,
          taskId,
          sender: "System",
          channel: "system",
          text: noticeText,
          timestamp: formatTimestamp((event as any).ts),
        });
      }

      if (event.usage) {
        if (seatId && nextSeats[seatId]) {
          nextSeats[seatId] = {
            ...nextSeats[seatId]!,
            contextUsed: event.usage.contextUsed ?? nextSeats[seatId]!.contextUsed,
            contextSize: event.usage.contextSize ?? nextSeats[seatId]!.contextSize,
          };
        }

        const incInput = event.usage.inputTokens ?? 0;
        const incOutput = event.usage.outputTokens ?? 0;
        const incCacheRead = event.usage.cacheReadTokens ?? 0;
        const incCacheCreation = event.usage.cacheCreationTokens ?? 0;
        const incTotal =
          event.usage.totalTokens ??
          incInput + incOutput + incCacheRead + incCacheCreation;
        const incDurationMs =
          incOutput > 0 ? (event.usage.durationMs ?? 0) : 0;
        const incCost = event.usage.costUsd ?? 0;

        if (incTotal > 0 || incCost > 0) {
          nextSessionMetrics = {
            totalInputTokens: nextSessionMetrics.totalInputTokens + incInput,
            totalOutputTokens: nextSessionMetrics.totalOutputTokens + incOutput,
            cacheReadTokens: nextSessionMetrics.cacheReadTokens + incCacheRead,
            cacheCreationTokens:
              nextSessionMetrics.cacheCreationTokens + incCacheCreation,
            totalTokens: nextSessionMetrics.totalTokens + incTotal,
            outputDurationMs:
              nextSessionMetrics.outputDurationMs + incDurationMs,
            costUsd: nextSessionMetrics.costUsd + incCost,
            runCount: nextSessionMetrics.runCount + 1,
          };
        }
      }

      if (nextActiveApproval && nextActiveApproval.runId === event.runId) {
        nextActiveApproval = null;
      }

      // Update seat
      if (finishedTask) {
        const targetSeat = nextSeats[finishedTask.to];
        if (targetSeat) {
          const nextStatus =
            event.status === "ok"
              ? "idle"
              : event.status === "failed" && !targetSeat.disabled
              ? "error"
              : targetSeat.disabled && targetSeat.status !== "working"
              ? targetSeat.status
              : "idle";
          nextSeats[finishedTask.to] = {
            ...targetSeat,
            status: nextStatus,
          };

          const isToConsole =
            finishedTask.from === "agent://user/console" || finishedTask.from.includes("console");
          if (!isToConsole) {
            const outcome = event.status === "ok" ? "completed" : "failed";
            nextActiveFlows = finalizeDispatchFlows(
              nextActiveFlows,
              finishedTask.taskId,
              outcome,
            );
            nextActiveFlows = upsertFlow(nextActiveFlows, {
              id: `return_${finishedTask.taskId}`,
              taskId: finishedTask.taskId,
              runId: event.runId,
              fromSeatId: finishedTask.to,
              toSeatId: finishedTask.from,
              isCrossHarness: isCrossHarnessEdge(
                finishedTask.to,
                finishedTask.from,
                nextSeats,
              ),
              direction: "return",
              status: outcome,
              seq: nextSeq,
            });
          }
        }
      } else if (seatId && nextSeats[seatId]) {
        const targetSeat = nextSeats[seatId]!;
        if (targetSeat.status === "working" || targetSeat.status === "waiting") {
          nextSeats[seatId] = {
            ...targetSeat,
            status: event.status === "failed" && !targetSeat.disabled ? "error" : "idle",
          };
        }
      }

      nextIsSubmitting = hasActiveTasks(nextTasks);
      if (!nextIsSubmitting) {
        nextActiveRunStartedAt = null;
      }
      break;
    }

    case "adapter.warn": {
      if (event.code !== "harness.model_detected") {
        nextLastWarning = {
          runId: event.runId,
          code: event.code,
          message: event.message,
          timestamp: formatTimestamp((event as any).ts),
        };
      }
      if (
        event.code === "lead.not_found" ||
        event.code === "lead.disabled" ||
        event.code === "lead.offline" ||
        event.code === "mention.unavailable" ||
        event.code === "task.submit_error" ||
        event.code === "acp.exit"
      ) {
        nextIsSubmitting = hasActiveTasks(nextTasks);
        if (!nextIsSubmitting) {
          nextActiveRunStartedAt = null;
        }
        if (event.code !== "acp.exit") {
          for (const [sid, seat] of Object.entries(nextSeats)) {
            const hasRunningForSeat = Object.values(nextTasks).some(
              (t) => t.to === sid && (t.state === "running" || t.state === "queued"),
            );
            if (seat.status === "working" && !hasRunningForSeat) {
              nextSeats[sid] = { ...seat, status: "idle" };
            }
          }
        }
        if (
          event.code === "lead.not_found" ||
          event.code === "task.submit_error" ||
          event.code === "mention.unavailable"
        ) {
          nextMessages.push({
            id: `warn_${event.seq ?? Date.now()}`,
            sender: "System",
            channel: "system",
            text: `任务错误: ${event.message}`,
            timestamp: formatTimestamp((event as any).ts),
          });
        }
      }
      if (event.code === "acp.exit") {
        for (const [sid, seat] of Object.entries(nextSeats)) {
          if (seat.status !== "offline") {
            nextSeats[sid] = { ...seat, status: "offline" };
          }
        }
      }
      break;
    }
  }

  return {
    ...state,
    seats: nextSeats,
    tasks: nextTasks,
    messages: nextMessages,
    subThreads: nextSubThreads,
    a2uiSurfaces: nextA2uiSurfaces,
    runSeatMap: nextRunSeatMap,
    runTaskMap: nextRunTaskMap,
    lastSeq: nextSeq,
    activeApproval: nextActiveApproval,
    activeFlows: nextActiveFlows,
    sessionMetrics: nextSessionMetrics,
    isSubmitting: nextIsSubmitting,
    activeRunStartedAt: nextActiveRunStartedAt,
    lastWarning: nextLastWarning,
  };
}

export function reduceTask(state: StoreState, task: TaskView): StoreState {
  const prevTask = state.tasks[task.taskId];
  const nextTasks = {
    ...state.tasks,
    [task.taskId]: task,
  };

  const nextSeats = { ...state.seats };
  let nextActiveFlows = [...state.activeFlows];
  let nextIsSubmitting = state.isSubmitting;
  let nextActiveRunStartedAt = state.activeRunStartedAt;

  const active = hasActiveTasks(nextTasks);
  if (task.state === "running" || task.state === "queued") {
    nextIsSubmitting = true;
    if (!nextActiveRunStartedAt) {
      nextActiveRunStartedAt = Date.now();
    }
  } else if (!active) {
    nextIsSubmitting = false;
    nextActiveRunStartedAt = null;
  }

  // Side-effect 1: task transitions to running -> seat working + dispatch link edge
  if (task.state === "running" && prevTask?.state !== "running") {
    const targetSeat = nextSeats[task.to];
    if (targetSeat) {
      nextSeats[task.to] = {
        ...targetSeat,
        status: "working",
      };

      const isFromConsole =
        task.from === "agent://user/console" || task.from.includes("console");
      const isToLead = targetSeat.role === "lead" || task.to.includes("lead");
      if (!isFromConsole && !isToLead) {
        nextActiveFlows = upsertFlow(nextActiveFlows, {
          id: `dispatch_${task.taskId}`,
          taskId: task.taskId,
          fromSeatId: task.from,
          toSeatId: task.to,
          isCrossHarness: isCrossHarnessEdge(task.from, task.to, nextSeats),
          direction: "dispatch",
          status: "active",
          seq: state.lastSeq,
        });
      }
    }
  }

  // Side-effect 2: task transitions to done/failed/cancelled/timeout -> seat idle/error + return link edge
  if (
    (task.state === "done" ||
      task.state === "failed" ||
      task.state === "cancelled" ||
      task.state === "timeout") &&
    prevTask?.state === "running"
  ) {
    const seat = nextSeats[task.to];
    if (seat) {
      const nextSeatStatus =
        task.state === "failed" && !seat.disabled
          ? "error"
          : seat.disabled && seat.status !== "working"
          ? seat.status
          : "idle";
      nextSeats[task.to] = {
        ...seat,
        status: nextSeatStatus,
      };

      const isToConsole =
        task.from === "agent://user/console" || task.from.includes("console");
      if (!isToConsole) {
        const outcome = task.state === "done" ? "completed" : "failed";
        nextActiveFlows = finalizeDispatchFlows(
          nextActiveFlows,
          task.taskId,
          outcome,
        );
        nextActiveFlows = upsertFlow(nextActiveFlows, {
          id: `return_${task.taskId}`,
          taskId: task.taskId,
          fromSeatId: task.to,
          toSeatId: task.from,
          isCrossHarness: isCrossHarnessEdge(task.to, task.from, nextSeats),
          direction: "return",
          status: outcome,
          seq: state.lastSeq,
        });
      }
    }
  }

  return {
    ...state,
    seats: nextSeats,
    tasks: nextTasks,
    activeFlows: nextActiveFlows,
    isSubmitting: nextIsSubmitting,
    activeRunStartedAt: nextActiveRunStartedAt,
  };
}

export function reduceSeat(state: StoreState, seat: SeatView): StoreState {
  return {
    ...state,
    seats: {
      ...state.seats,
      [seat.seatId]: seat,
    },
  };
}

export function reduceSeatRemoved(state: StoreState, seatId: string): StoreState {
  if (!(seatId in state.seats)) {
    return state;
  }
  const nextSeats = { ...state.seats };
  delete nextSeats[seatId];
  return {
    ...state,
    seats: nextSeats,
  };
}

/**
 * P1: Authoritative chat message frame reducer.
 * Deduplicates against optimistic local message by clientMsgId or id.
 */
export function reduceChat(state: StoreState, msg: ChatMessage): StoreState {
  const existingIdx = state.messages.findIndex(
    (m) =>
      (m.clientMsgId && msg.clientMsgId && m.clientMsgId === msg.clientMsgId) ||
      m.id === msg.id
  );

  if (existingIdx !== -1) {
    const nextMessages = [...state.messages];
    nextMessages[existingIdx] = msg;
    return {
      ...state,
      messages: nextMessages,
    };
  }

  // Deduplicate optimistic local cancel banner vs authoritative server cancel banner
  if (msg.channel === "system" && msg.id.startsWith("cancel_")) {
    const lastIdx = state.messages.length - 1;
    const last = state.messages[lastIdx];
    if (last && last.channel === "system" && last.id.startsWith("cancel_")) {
      const nextMessages = [...state.messages];
      nextMessages[lastIdx] = msg;
      return {
        ...state,
        messages: nextMessages,
      };
    }
  }

  return {
    ...state,
    messages: [...state.messages, msg],
  };
}

/**
 * Authoritative conversation rewind reducer for message recall & re-edit.
 * Truncates the targeted user message and all downstream messages, subThreads,
 * and A2UI surfaces deterministically so replay remains byte-identical.
 */
export function reduceChatRewind(
  state: StoreState,
  payload: {
    targetMessageId: string;
    targetClientMsgId?: string;
    action: "recall" | "edit";
    recalledText?: string;
    timestamp?: string;
  },
): StoreState {
  const nextSeats = { ...state.seats };
  for (const [sid, seat] of Object.entries(nextSeats)) {
    if (seat.status === "working" || seat.status === "waiting") {
      nextSeats[sid] = { ...seat, status: "idle" };
    }
  }

  const targetIdx = state.messages.findIndex(
    (m) =>
      m.id === payload.targetMessageId ||
      (Boolean(payload.targetClientMsgId) && m.clientMsgId === payload.targetClientMsgId),
  );

  if (targetIdx === -1) {
    // Already optimistically rewound locally: update recalled stub text if needed without duplicating
    if (payload.action === "recall") {
      const stubId = `recalled_${payload.targetMessageId}`;
      const existingStubIdx = state.messages.findIndex(
        (m) =>
          m.id === stubId ||
          (m.recalled &&
            (m.recalled.messageId === payload.targetMessageId ||
              (payload.targetClientMsgId && m.recalled.messageId === payload.targetClientMsgId))),
      );
      if (existingStubIdx !== -1) {
        const nextMessages = [...state.messages];
        const prevStub = nextMessages[existingStubIdx]!;
        nextMessages[existingStubIdx] = {
          ...prevStub,
          id: stubId,
          recalled: {
            messageId: payload.targetMessageId,
            originalText: payload.recalledText ?? prevStub.recalled?.originalText,
          },
          timestamp: payload.timestamp ? formatTimestamp(payload.timestamp) : prevStub.timestamp,
        };
        return {
          ...state,
          seats: nextSeats,
          messages: nextMessages,
          isSubmitting: false,
          activeRunStartedAt: null,
          activeApproval: null,
          lastWarning: null,
        };
      }
    }
    return {
      ...state,
      seats: nextSeats,
      isSubmitting: false,
      activeRunStartedAt: null,
      activeApproval: null,
      lastWarning: null,
    };
  }

  const removedTarget = state.messages[targetIdx]!;
  const removedTail = state.messages.slice(targetIdx);
  const keptMessages = state.messages.slice(0, targetIdx);

  const removedTaskIds = new Set<string>();
  const removedSurfaceIds = new Set<string>();
  for (const m of removedTail) {
    if (m.taskId) removedTaskIds.add(m.taskId);
    if (m.delegation?.taskId) removedTaskIds.add(m.delegation.taskId);
    if (m.a2uiSurfaces) {
      for (const sid of m.a2uiSurfaces) removedSurfaceIds.add(sid);
    }
  }

  const nextSubThreads = { ...state.subThreads };
  for (const tid of removedTaskIds) {
    const thread = nextSubThreads[tid];
    if (thread) {
      for (const sm of thread) {
        if (sm.a2uiSurfaces) {
          for (const sid of sm.a2uiSurfaces) removedSurfaceIds.add(sid);
        }
      }
      delete nextSubThreads[tid];
    }
  }

  const nextA2uiSurfaces = { ...state.a2uiSurfaces };
  for (const sid of removedSurfaceIds) {
    delete nextA2uiSurfaces[sid];
  }
  for (const [sid, surface] of Object.entries(nextA2uiSurfaces)) {
    if (surface.taskId && removedTaskIds.has(surface.taskId)) {
      delete nextA2uiSurfaces[sid];
    }
  }

  const nextTasks = { ...state.tasks };
  for (const [tid, task] of Object.entries(nextTasks)) {
    if (removedTaskIds.has(tid) || task.state === "running" || task.state === "queued") {
      if (task.state === "running" || task.state === "queued") {
        nextTasks[tid] = {
          ...task,
          state: "cancelled",
          finishedAt: task.finishedAt || "2026-11-02T12:00:00.000Z",
        };
      }
    }
  }

  const nextActiveFlows = state.activeFlows.filter(
    (f) => !removedTaskIds.has(f.taskId) && f.status !== "active",
  );

  const nextMessages = [...keptMessages];
  if (payload.action === "recall") {
    nextMessages.push({
      id: `recalled_${payload.targetMessageId}`,
      sessionId: state.sessionId,
      sender: "System",
      channel: "system",
      text: "已撤回一条消息",
      recalled: {
        messageId: payload.targetMessageId,
        originalText: payload.recalledText ?? removedTarget.text,
      },
      timestamp: formatTimestamp(payload.timestamp),
    });
  }

  return {
    ...state,
    seats: nextSeats,
    tasks: nextTasks,
    messages: nextMessages,
    subThreads: nextSubThreads,
    a2uiSurfaces: nextA2uiSurfaces,
    activeFlows: nextActiveFlows,
    activeApproval: null,
    isSubmitting: false,
    activeRunStartedAt: null,
    lastWarning: null,
  };
}
