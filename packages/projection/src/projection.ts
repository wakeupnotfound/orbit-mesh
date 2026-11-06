import type {
  AgentEvent,
  ChatMessage,
  SeatView,
  TaskView,
  ServerFrame,
} from "@orbit/protocol";
import {
  type PacketAnimation,
  type StoreState,
  type UiAction,
  HARNESS_COLORS,
} from "./types.js";

/**
 * F3-1: Single factory for creating packet animations.
 * Eliminates duplicate packet construction and duration drift.
 */
export function makePacket(
  fromSeatId: string,
  toSeatId: string,
  type: "dispatch" | "return",
  seats: Record<string, SeatView>,
  runOrTaskId: string
): PacketAnimation {
  const isFromConsole =
    fromSeatId === "agent://user/console" || fromSeatId.includes("console");
  const isToConsole =
    toSeatId === "agent://user/console" || toSeatId.includes("console");

  const fromSeat = seats[fromSeatId];
  const toSeat = seats[toSeatId];

  // F3-3: console <-> lead treated as long-arc (passes through hub and flashes)
  const isCrossHarness =
    isFromConsole || isToConsole
      ? true
      : fromSeat && toSeat
      ? fromSeat.harness !== toSeat.harness
      : true;

  // F3-2: Strict duration alignment (dispatch 720ms / return 640ms / console 600ms)
  let durationMs: number;
  if (isFromConsole || isToConsole) {
    durationMs = 600; // console <-> lead flight 600ms
  } else if (type === "dispatch") {
    durationMs = isCrossHarness ? 720 : 480;
  } else {
    durationMs = isCrossHarness ? 640 : 420;
  }

  const targetHarness =
    toSeat?.harness ??
    fromSeat?.harness ??
    (toSeatId.includes("dsh") ? "dsh" : "claude-code");
  const color =
    type === "return"
      ? "#06B6D4" // Cyan comet for return
      : HARNESS_COLORS[targetHarness] ?? "#10B981";

  return {
    id: `pkt_${type}_${runOrTaskId}`,
    runId: runOrTaskId,
    fromSeatId,
    toSeatId,
    isCrossHarness,
    type,
    color,
    startedAt: Date.now(),
    durationMs,
  };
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

export function parseReportFromText(text: string): { cleanText: string; report?: any } {
  const match = text.match(/\`\`\`report\s*([\s\S]*?)\s*\`\`\`/);
  if (!match || !match[1]) return { cleanText: text };
  try {
    const report = JSON.parse(match[1]);
    const cleanText = text.replace(match[0], "").trim();
    return { cleanText, report };
  } catch {
    return { cleanText: text };
  }
}

export function reduceAction(state: StoreState, action: UiAction): StoreState {
  if (action.kind === "local") {
    // Lead seat immediately enters working upon user message
    const nextSeats = { ...state.seats };
    const leadSeat = Object.values(nextSeats).find((s) => s.role === "lead");
    if (leadSeat) {
      nextSeats[leadSeat.seatId] = {
        ...leadSeat,
        status: "working",
      };
    }

    // F3-3: User message sends packet from console input to lead
    const nextPackets = [...state.packets];
    if (leadSeat) {
      nextPackets.push(
        makePacket(
          "agent://user/console",
          leadSeat.seatId,
          "dispatch",
          nextSeats,
          action.message.id
        )
      );
    }

    return {
      ...state,
      seats: nextSeats,
      messages: [...state.messages, action.message],
      packets: nextPackets,
      isSubmitting: true,
      activeRunStartedAt: Date.now(),
    };
  }

  if (action.kind === "submit_start") {
    return {
      ...state,
      isSubmitting: true,
      activeRunStartedAt: Date.now(),
    };
  }

  const f = action.frame;
  switch (f.type) {
    case "event":
      return reduceEvent(state, { ...f.payload, seq: f.seq });
    case "task":
      return reduceTask(state, f.payload);
    case "seat":
      return reduceSeat(state, f.payload);
    case "snapshot":
      return applySnapshot(state, f.payload);
    case "chat":
      return reduceChat(state, f.payload);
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
    hasMore?: boolean;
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

  return {
    ...state,
    sessionId: snapshot.sessionId ?? state.sessionId,
    workspace: snapshot.workspace ?? state.workspace,
    seats: seatsMap,
    tasks: tasksMap,
    messages: mergedMessages,
    subThreads: isDifferentSession ? (snapshot.subThreads ?? {}) : (snapshot.subThreads ?? state.subThreads),
    packets: isDifferentSession ? [] : state.packets,
    activeApproval: isDifferentSession ? null : state.activeApproval,
    runSeatMap: isDifferentSession ? {} : state.runSeatMap,
    runTaskMap: isDifferentSession ? {} : state.runTaskMap,
    lastSeq: snapshot.lastSeq ?? state.lastSeq,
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
  const nextRunSeatMap = { ...state.runSeatMap };
  const nextRunTaskMap = { ...state.runTaskMap };
  let nextActiveApproval = state.activeApproval;
  let nextPackets = [...state.packets];
  const nextSeq = event.seq ?? state.lastSeq;
  let nextIsSubmitting = state.isSubmitting;
  let nextActiveRunStartedAt = state.activeRunStartedAt;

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
      // F3-7: Default to false if unknown or missing mapping to prevent leaking to main chat
      const isLead = seat
        ? seat.role === "lead"
        : seatId
        ? seatId.includes("/lead")
        : event.runId.includes("lead");

      if (isLead) {
        if (!nextActiveRunStartedAt) {
          nextActiveRunStartedAt = Date.now();
        }
      } else {
        // F2-2 & F2-3: Worker run started -> create delegation card in main chat
        const delIdx = nextMessages.findIndex(
          (m) => m.delegation && m.delegation.taskId === event.taskId
        );
        if (delIdx === -1) {
          nextMessages.push({
            id: `del_${event.taskId}`,
            taskId: event.taskId,
            runId: event.runId,
            sender: "Mesh",
            channel: "system",
            delegation: {
              taskId: event.taskId,
              toSeatId: seatId,
              status: "running",
              startedAt: event.seq ?? Date.now(),
            },
            timestamp: formatTimestamp((event as any).ts),
          });
        }
        nextSubThreads[event.taskId] = nextSubThreads[event.taskId] || [];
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

          nextPackets.push(
            makePacket(task.from, task.to, "dispatch", nextSeats, event.runId)
          );
        }
      }
      break;
    }

    case "text.delta": {
      const seatId = nextRunSeatMap[event.runId];
      const seat = seatId ? nextSeats[seatId] : undefined;
      const isLead = seat
        ? seat.role === "lead"
        : seatId
        ? seatId.includes("/lead")
        : event.runId.includes("lead");
      const taskId = nextRunTaskMap[event.runId];

      if (isLead) {
        // Lead's monologue in main chat
        nextIsSubmitting = false;
        nextActiveRunStartedAt = null;

        const channel = event.channel ?? "assistant";
        const lastMsg = nextMessages[nextMessages.length - 1];

        if (lastMsg && lastMsg.runId === event.runId && lastMsg.channel === channel) {
          const combinedText = (lastMsg.text ?? "") + event.text;
          const { cleanText, report } = parseReportFromText(combinedText);
          nextMessages[nextMessages.length - 1] = {
            ...lastMsg,
            text: cleanText,
            report: report ?? lastMsg.report,
          };
        } else {
          const { cleanText, report } = parseReportFromText(event.text);
          const msgId = event.seq ? `msg_seq_${event.seq}` : `msg_${event.runId}`;
          nextMessages.push({
            id: msgId,
            runId: event.runId,
            taskId,
            sender: "Agent",
            channel,
            text: cleanText,
            report,
            timestamp: formatTimestamp((event as any).ts),
          });
        }
      } else if (taskId) {
        // F2-2: Worker stream routes to subThreads[taskId] ONLY!
        const thread = nextSubThreads[taskId] ? [...nextSubThreads[taskId]] : [];
        const channel = event.channel ?? "assistant";
        const lastMsg = thread[thread.length - 1];

        if (lastMsg && lastMsg.runId === event.runId && lastMsg.channel === channel) {
          const combinedText = (lastMsg.text ?? "") + event.text;
          const { cleanText, report } = parseReportFromText(combinedText);
          thread[thread.length - 1] = {
            ...lastMsg,
            text: cleanText,
            report: report ?? lastMsg.report,
          };
        } else {
          const { cleanText, report } = parseReportFromText(event.text);
          const subMsgId = event.seq ? `sub_msg_seq_${event.seq}` : `sub_msg_${event.runId}`;
          thread.push({
            id: subMsgId,
            runId: event.runId,
            taskId,
            sender: seat?.label ?? seatId ?? "Worker",
            channel,
            text: cleanText,
            report,
            timestamp: formatTimestamp((event as any).ts),
          });
        }
        nextSubThreads[taskId] = thread;
      }
      break;
    }

    case "tool.call": {
      const seatId = nextRunSeatMap[event.runId];
      const seat = seatId ? nextSeats[seatId] : undefined;
      const isLead = seat
        ? seat.role === "lead"
        : seatId
        ? seatId.includes("/lead")
        : event.runId.includes("lead");
      const taskId = nextRunTaskMap[event.runId];

      const toolMsg: ChatMessage = {
        id: event.toolCallId ? `tool_${event.toolCallId}` : `tool_${event.runId}_${event.name}`,
        runId: event.runId,
        taskId,
        sender: isLead ? "Tool" : seat?.label ?? seatId ?? "Tool",
        channel: "system",
        toolCall: {
          toolCallId: event.toolCallId,
          name: event.name,
          input: event.input,
        },
        timestamp: formatTimestamp((event as any).ts),
      };

      if (isLead) {
        nextIsSubmitting = false;
        nextMessages.push(toolMsg);
      } else if (taskId) {
        const thread = nextSubThreads[taskId] ? [...nextSubThreads[taskId]] : [];
        thread.push(toolMsg);
        nextSubThreads[taskId] = thread;
      }
      break;
    }

    case "tool.result": {
      const seatId = nextRunSeatMap[event.runId];
      const seat = seatId ? nextSeats[seatId] : undefined;
      const isLead = seat
        ? seat.role === "lead"
        : seatId
        ? seatId.includes("/lead")
        : event.runId.includes("lead");
      const taskId = nextRunTaskMap[event.runId];

      if (isLead) {
        const idx = nextMessages.findLastIndex(
          (m: ChatMessage) =>
            m.toolCall &&
            (m.toolCall.toolCallId === event.toolCallId || m.toolCall.name === event.name)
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
      } else if (taskId && nextSubThreads[taskId]) {
        const thread = [...nextSubThreads[taskId]];
        const idx = thread.findLastIndex(
          (m: ChatMessage) =>
            m.toolCall &&
            (m.toolCall.toolCallId === event.toolCallId || m.toolCall.name === event.name)
        );
        if (idx !== -1) {
          const msg = thread[idx]!;
          thread[idx] = {
            ...msg,
            toolCall: {
              ...msg.toolCall!,
              ok: event.ok,
              output: event.output,
            },
          };
          nextSubThreads[taskId] = thread;
        }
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
      const seatId = nextRunSeatMap[event.runId];
      const seat = seatId ? nextSeats[seatId] : undefined;
      const isLead = seat
        ? seat.role === "lead"
        : seatId
        ? seatId.includes("/lead")
        : event.runId.includes("lead");
      const taskId = nextRunTaskMap[event.runId];

      if (isLead) {
        nextMessages.push({
          id: `rep_${event.runId}_${Date.now()}`,
          runId: event.runId,
          taskId,
          sender: "Report",
          channel: "assistant",
          report: event.report,
          timestamp: formatTimestamp((event as any).ts),
        });
      } else if (taskId) {
        const thread = nextSubThreads[taskId] ? [...nextSubThreads[taskId]] : [];
        thread.push({
          id: `rep_${event.runId}_${Date.now()}`,
          runId: event.runId,
          taskId,
          sender: seat?.label ?? seatId ?? "Report",
          channel: "assistant",
          report: event.report,
          timestamp: formatTimestamp((event as any).ts),
        });
        nextSubThreads[taskId] = thread;

        // Update delegation placeholder card in main chat
        const delIdx = nextMessages.findIndex(
          (m) => m.delegation && m.delegation.taskId === taskId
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

    case "run.finished": {
      const seatId = nextRunSeatMap[event.runId];
      const seat = seatId ? nextSeats[seatId] : undefined;
      const isLead = seat
        ? seat.role === "lead"
        : seatId
        ? seatId.includes("/lead")
        : event.runId.includes("lead");
      const taskId = nextRunTaskMap[event.runId];

      if (isLead) {
        nextIsSubmitting = false;
        nextActiveRunStartedAt = null;

        // F2-4: Lead fallback if 0 assistant text was produced
        const leadProducedText = nextMessages.some(
          (m) => m.runId === event.runId && m.channel === "assistant" && m.text
        );
        if (!leadProducedText) {
          const isFailed = event.status === "failed";
          let failText = "⚠️ 主 Agent 未给出复核结论，请点击上方派活卡片查看子任务原始汇报。";
          if (isFailed) {
            const errStr = event.error || "";
            if (/auth|unauthori|credential|token/i.test(errStr)) {
              failText = `⚠️ 主 Agent 运行失败: 认证未通过 (${event.error})。请检查 API Key、凭据配置或本地代理。`;
            } else {
              failText = `⚠️ 主 Agent 运行失败: ${event.error || "执行异常"}`;
            }
          }
          nextMessages.push({
            id: `fb_${event.runId}_${Date.now()}`,
            runId: event.runId,
            taskId,
            sender: "System",
            channel: "system",
            text: failText,
            timestamp: formatTimestamp((event as any).ts),
          });
        }
      } else if (taskId) {
        // F2-3: Worker run finished -> update delegation card to '已交付 · 待主 Agent 复核…'
        const delIdx = nextMessages.findIndex(
          (m) => m.delegation && m.delegation.taskId === taskId
        );
        if (delIdx !== -1) {
          const delMsg = nextMessages[delIdx]!;
          nextMessages[delIdx] = {
            ...delMsg,
            delegation: {
              ...delMsg.delegation!,
              status: event.status === "ok" ? "done" : "failed",
            },
          };
        }
      }

      if (seatId && nextSeats[seatId] && event.usage) {
        nextSeats[seatId] = {
          ...nextSeats[seatId]!,
          contextUsed: event.usage.contextUsed ?? nextSeats[seatId]!.contextUsed,
          contextSize: event.usage.contextSize ?? nextSeats[seatId]!.contextSize,
        };
      }

      if (nextActiveApproval && nextActiveApproval.runId === event.runId) {
        nextActiveApproval = null;
      }

      // Update task
      let finishedTask: TaskView | undefined;
      if (taskId && nextTasks[taskId]) {
        const outcomeState =
          event.status === "ok" ? "done" : event.status === "cancelled" ? "cancelled" : "failed";
        nextTasks[taskId] = {
          ...nextTasks[taskId]!,
          state: outcomeState,
          finishedAt: "2026-11-02T12:00:00.000Z",
        };
        finishedTask = nextTasks[taskId];
      } else {
        for (const [tid, task] of Object.entries(nextTasks)) {
          if (task.state === "running") {
            const outcomeState =
              event.status === "ok" ? "done" : event.status === "cancelled" ? "cancelled" : "failed";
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

      // Update seat
      if (finishedTask) {
        const targetSeat = nextSeats[finishedTask.to];
        if (targetSeat) {
          const nextStatus =
            event.status === "ok" ? "idle" : event.status === "failed" ? "error" : "idle";
          nextSeats[finishedTask.to] = {
            ...targetSeat,
            status: nextStatus,
          };

          nextPackets.push(
            makePacket(finishedTask.to, finishedTask.from, "return", nextSeats, event.runId)
          );
        }
      }
      break;
    }

    case "adapter.warn": {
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

  // Filter expired packets
  const now = Date.now();
  nextPackets = nextPackets.filter((p) => now - p.startedAt < p.durationMs + 300);

  return {
    seats: nextSeats,
    tasks: nextTasks,
    messages: nextMessages,
    subThreads: nextSubThreads,
    runSeatMap: nextRunSeatMap,
    runTaskMap: nextRunTaskMap,
    lastSeq: nextSeq,
    activeApproval: nextActiveApproval,
    packets: nextPackets,
    isSubmitting: nextIsSubmitting,
    activeRunStartedAt: nextActiveRunStartedAt,
  };
}

export function reduceTask(state: StoreState, task: TaskView): StoreState {
  const prevTask = state.tasks[task.taskId];
  const nextTasks = {
    ...state.tasks,
    [task.taskId]: task,
  };

  const nextSeats = { ...state.seats };
  let nextPackets = [...state.packets];

  // Side-effect 1: task transitions to running -> seat working + dispatch packet
  if (task.state === "running" && prevTask?.state !== "running") {
    const targetSeat = nextSeats[task.to];
    if (targetSeat) {
      nextSeats[task.to] = {
        ...targetSeat,
        status: "working",
      };

      nextPackets.push(
        makePacket(task.from, task.to, "dispatch", nextSeats, task.taskId)
      );
    }
  }

  // Side-effect 2: task transitions to done/failed/cancelled -> seat idle + return packet
  if (
    (task.state === "done" || task.state === "failed" || task.state === "cancelled") &&
    prevTask?.state === "running"
  ) {
    const seat = nextSeats[task.to];
    if (seat) {
      nextSeats[task.to] = {
        ...seat,
        status: task.state === "failed" ? "error" : "idle",
      };

      nextPackets.push(
        makePacket(task.to, task.from, "return", nextSeats, task.taskId)
      );
    }
  }

  // Filter expired packets
  const now = Date.now();
  nextPackets = nextPackets.filter((p) => now - p.startedAt < p.durationMs + 300);

  return {
    ...state,
    seats: nextSeats,
    tasks: nextTasks,
    packets: nextPackets,
    isSubmitting: task.state === "running" ? false : state.isSubmitting,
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

  return {
    ...state,
    messages: [...state.messages, msg],
  };
}
