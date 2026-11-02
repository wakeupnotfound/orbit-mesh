import type { AgentEvent } from "@orbit/protocol";
import type { SeatView, TaskView, ServerFrame } from "../transport/types.js";

export interface ChatMessage {
  id: string;
  runId?: string;
  sender: string;
  channel?: "user" | "assistant" | "thought" | "system";
  text?: string;
  toolCall?: {
    toolCallId?: string;
    name: string;
    input: unknown;
    ok?: boolean;
    output?: unknown;
  };
  approval?: {
    approvalId: string;
    title: string;
    detail: string;
  };
  report?: {
    status: string;
    summary: string;
    evidence: string[];
    artifacts: Array<{ path: string; kind: string }>;
  };
  taskId?: string;
  delegation?: {
    taskId: string;
    toSeatId: string;
    status: "running" | "done" | "failed";
    startedAt: number;
    summary?: string;
  };
  timestamp: string;
}

export interface PacketAnimation {
  id: string;
  runId: string;
  fromSeatId: string;
  toSeatId: string;
  isCrossHarness: boolean;
  type: "dispatch" | "return";
  color: string;
  startedAt: number;
  durationMs: number;
}

export interface StoreState {
  seats: Record<string, SeatView>;
  tasks: Record<string, TaskView>;
  messages: ChatMessage[]; // Lead's main chat stream
  subThreads: Record<string, ChatMessage[]>; // taskId -> worker's internal stream
  runSeatMap: Record<string, string>; // runId -> seatId
  runTaskMap: Record<string, string>; // runId -> taskId
  lastSeq: number;
  activeApproval: {
    approvalId: string;
    runId: string;
    title: string;
    detail: string;
  } | null;
  packets: PacketAnimation[];
  isSubmitting?: boolean;
  activeRunStartedAt?: number | null;
}

export const initialStoreState: StoreState = {
  seats: {},
  tasks: {},
  messages: [],
  subThreads: {},
  runSeatMap: {},
  runTaskMap: {},
  lastSeq: 0,
  activeApproval: null,
  packets: [],
  isSubmitting: false,
  activeRunStartedAt: null,
};

export const HARNESS_COLORS: Record<string, string> = {
  "claude-code": "#F59E0B",
  codex: "#10B981",
  hermes: "#EAB308",
  dsh: "#3B82F6",
  openclaw: "#F97316",
  opencode: "#A855F7",
};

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
    id: `pkt_${type}_${runOrTaskId}_${Date.now()}`,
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

export type UiAction =
  | { kind: "frame"; frame: ServerFrame }
  | { kind: "local"; message: ChatMessage }
  | { kind: "submit_start" };

export function parseReportFromText(text: string): { cleanText: string; report?: any } {
  const match = text.match(/```report\s*([\s\S]*?)\s*```/);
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
    case "hello":
      return { ...state, lastSeq: f.seq };
    default:
      return state;
  }
}

export function applySnapshot(
  state: StoreState,
  snapshot: { seats: SeatView[]; tasks: TaskView[] }
): StoreState {
  const seatsMap = Object.fromEntries(snapshot.seats.map((s) => [s.seatId, s]));
  const tasksMap = Object.fromEntries(snapshot.tasks.map((t) => [t.taskId, t]));
  return {
    ...state,
    seats: seatsMap,
    tasks: tasksMap,
  };
}

export function reduceEvent(state: StoreState, event: AgentEvent & { seq?: number }): StoreState {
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
        (event as any).seatId ||
        task?.to ||
        Object.values(nextSeats).find((s) => s.role === "lead")?.seatId ||
        "unknown";

      nextRunSeatMap[event.runId] = seatId;
      nextRunTaskMap[event.runId] = event.taskId;

      const seat = nextSeats[seatId];
      // F3-7: Default to false if unknown or missing mapping to prevent leaking to main chat
      const isLead = seat ? seat.role === "lead" : seatId ? seatId.includes("/lead") : event.runId.includes("lead");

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
              startedAt: Date.now(),
            },
            timestamp: new Date().toLocaleTimeString(),
          });
        }
        nextSubThreads[event.taskId] = nextSubThreads[event.taskId] || [];
      }

      if (task) {
        nextTasks[event.taskId] = {
          ...task,
          state: "running",
          startedAt: new Date().toISOString(),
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
      const isLead = seat ? seat.role === "lead" : seatId ? seatId.includes("/lead") : event.runId.includes("lead");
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
          nextMessages.push({
            id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            runId: event.runId,
            taskId,
            sender: "Agent",
            channel,
            text: cleanText,
            report,
            timestamp: new Date().toLocaleTimeString(),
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
          thread.push({
            id: `sub_msg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            runId: event.runId,
            taskId,
            sender: seat?.label ?? seatId ?? "Worker",
            channel,
            text: cleanText,
            report,
            timestamp: new Date().toLocaleTimeString(),
          });
        }
        nextSubThreads[taskId] = thread;
      }
      break;
    }

    case "tool.call": {
      const seatId = nextRunSeatMap[event.runId];
      const seat = seatId ? nextSeats[seatId] : undefined;
      const isLead = seat ? seat.role === "lead" : seatId ? seatId.includes("/lead") : event.runId.includes("lead");
      const taskId = nextRunTaskMap[event.runId];

      const toolMsg: ChatMessage = {
        id: `tool_${event.runId}_${event.name}_${Date.now()}`,
        runId: event.runId,
        taskId,
        sender: isLead ? "Tool" : seat?.label ?? seatId ?? "Tool",
        channel: "system",
        toolCall: {
          toolCallId: event.toolCallId,
          name: event.name,
          input: event.input,
        },
        timestamp: new Date().toLocaleTimeString(),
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
      const isLead = seat ? seat.role === "lead" : seatId ? seatId.includes("/lead") : event.runId.includes("lead");
      const taskId = nextRunTaskMap[event.runId];

      if (isLead) {
        const idx = nextMessages.findLastIndex(
          (m) => m.toolCall && (m.toolCall.toolCallId === event.toolCallId || m.toolCall.name === event.name)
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
          (m) => m.toolCall && (m.toolCall.toolCallId === event.toolCallId || m.toolCall.name === event.name)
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

      // Set seat to waiting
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
        timestamp: new Date().toLocaleTimeString(),
      });
      break;
    }

    case "report": {
      const seatId = nextRunSeatMap[event.runId];
      const seat = seatId ? nextSeats[seatId] : undefined;
      const isLead = seat ? seat.role === "lead" : seatId ? seatId.includes("/lead") : event.runId.includes("lead");
      const taskId = nextRunTaskMap[event.runId];

      if (isLead) {
        nextMessages.push({
          id: `rep_${event.runId}_${Date.now()}`,
          runId: event.runId,
          taskId,
          sender: "Report",
          channel: "assistant",
          report: event.report,
          timestamp: new Date().toLocaleTimeString(),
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
          timestamp: new Date().toLocaleTimeString(),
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
      const isLead = seat ? seat.role === "lead" : seatId ? seatId.includes("/lead") : event.runId.includes("lead");
      const taskId = nextRunTaskMap[event.runId];

      if (isLead) {
        nextIsSubmitting = false;
        nextActiveRunStartedAt = null;

        // F2-4: Lead fallback if 0 assistant text was produced
        const leadProducedText = nextMessages.some(
          (m) => m.runId === event.runId && m.channel === "assistant" && m.text
        );
        if (!leadProducedText) {
          nextMessages.push({
            id: `fb_${event.runId}_${Date.now()}`,
            runId: event.runId,
            taskId,
            sender: "System",
            channel: "system",
            text: "⚠️ 主 Agent 未给出复核结论，请点击上方派活卡片查看子任务原始汇报。",
            timestamp: new Date().toLocaleTimeString(),
          });
        }
      } else if (taskId) {
        // F2-3: Worker run finished -> update delegation card to '已交付 · 等待主 Agent 复核…'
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
          finishedAt: new Date().toISOString(),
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
              finishedAt: new Date().toISOString(),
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

  // Side-effect 1: task transitions to running -> seat working + dispatch packet (F3-1 makePacket)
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

  // Side-effect 2: task transitions to done/failed/cancelled -> seat idle + return packet (F3-1 makePacket)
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
