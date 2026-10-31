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
  messages: ChatMessage[];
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

    return {
      ...state,
      seats: nextSeats,
      messages: [...state.messages, action.message],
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
      if (!nextActiveRunStartedAt) {
        nextActiveRunStartedAt = Date.now();
      }

      // Find task
      const task = nextTasks[event.taskId];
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

          const fromSeat = nextSeats[task.from];
          const isCrossHarness = fromSeat ? fromSeat.harness !== targetSeat.harness : false;
          const durationMs = isCrossHarness ? 520 : 240;
          const color = HARNESS_COLORS[targetSeat.harness] ?? "#10B981";

          nextPackets.push({
            id: `pkt_${event.runId}_${Date.now()}`,
            runId: event.runId,
            fromSeatId: task.from,
            toSeatId: task.to,
            isCrossHarness,
            type: "dispatch",
            color,
            startedAt: Date.now(),
            durationMs,
          });
        }
      }
      break;
    }

    case "text.delta": {
      // First token arrives: thinking state ceases
      nextIsSubmitting = false;
      nextActiveRunStartedAt = null;

      const channel = event.channel ?? "assistant";
      const lastMsg = nextMessages[nextMessages.length - 1];

      if (lastMsg && lastMsg.runId === event.runId && lastMsg.channel === channel) {
        // Append to existing bubble
        const combinedText = (lastMsg.text ?? "") + event.text;
        const { cleanText, report } = parseReportFromText(combinedText);
        nextMessages[nextMessages.length - 1] = {
          ...lastMsg,
          text: cleanText,
          report: report ?? lastMsg.report,
        };
      } else {
        // Create new bubble
        const { cleanText, report } = parseReportFromText(event.text);
        nextMessages.push({
          id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          runId: event.runId,
          sender: "Agent",
          channel,
          text: cleanText,
          report,
          timestamp: new Date().toLocaleTimeString(),
        });
      }
      break;
    }

    case "tool.call": {
      nextIsSubmitting = false;
      nextMessages.push({
        id: `tool_${event.runId}_${event.name}_${Date.now()}`,
        runId: event.runId,
        sender: "Tool",
        channel: "system",
        toolCall: {
          toolCallId: event.toolCallId,
          name: event.name,
          input: event.input,
        },
        timestamp: new Date().toLocaleTimeString(),
      });
      break;
    }

    case "tool.result": {
      // Find matching tool message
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
      nextMessages.push({
        id: `rep_${event.runId}_${Date.now()}`,
        runId: event.runId,
        sender: "Report",
        channel: "assistant",
        report: event.report,
        timestamp: new Date().toLocaleTimeString(),
      });
      break;
    }

    case "run.finished": {
      nextIsSubmitting = false;
      nextActiveRunStartedAt = null;

      // Reset active approval if belongs to this run
      if (nextActiveApproval && nextActiveApproval.runId === event.runId) {
        nextActiveApproval = null;
      }

      // Update task
      let finishedTask: TaskView | undefined;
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

      // Update seat
      if (finishedTask) {
        const seat = nextSeats[finishedTask.to];
        if (seat) {
          const nextStatus =
            event.status === "ok" ? "idle" : event.status === "failed" ? "error" : "idle";
          nextSeats[finishedTask.to] = {
            ...seat,
            status: nextStatus,
          };

          // Trigger return packet animation back to sender
          const fromSeat = nextSeats[finishedTask.from];
          const isCrossHarness = fromSeat ? fromSeat.harness !== seat.harness : false;
          nextPackets.push({
            id: `return_${event.runId}_${Date.now()}`,
            runId: event.runId,
            fromSeatId: finishedTask.to,
            toSeatId: finishedTask.from,
            isCrossHarness,
            type: "return",
            color: "#06B6D4",
            startedAt: Date.now(),
            durationMs: 360,
          });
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

      const fromSeat = nextSeats[task.from];
      const isCrossHarness = fromSeat ? fromSeat.harness !== targetSeat.harness : false;
      const durationMs = isCrossHarness ? 520 : 240;
      const color = HARNESS_COLORS[targetSeat.harness] ?? "#10B981";

      nextPackets.push({
        id: `pkt_${task.taskId}_${Date.now()}`,
        runId: task.taskId,
        fromSeatId: task.from,
        toSeatId: task.to,
        isCrossHarness,
        type: "dispatch",
        color,
        startedAt: Date.now(),
        durationMs,
      });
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

      const fromSeat = nextSeats[task.from];
      const isCrossHarness = fromSeat ? fromSeat.harness !== seat.harness : false;
      nextPackets.push({
        id: `return_${task.taskId}_${Date.now()}`,
        runId: task.taskId,
        fromSeatId: task.to,
        toSeatId: task.from,
        isCrossHarness,
        type: "return",
        color: "#06B6D4",
        startedAt: Date.now(),
        durationMs: 360,
      });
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
