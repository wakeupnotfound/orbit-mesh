import type {
  AgentEvent,
  HarnessKind,
  RunStatus,
  SeatStatus,
  TaskEnvelope,
} from "@orbit/protocol";

import type { McpServerSpec } from "../acp/types.js";

export interface SeatSpec {
  seatId: string; // e.g. agent://hermes/worker-1
  harness: HarnessKind;
  cwd: string; // 绝对路径
  label?: string;
  model?: string;
  env?: Record<string, string>;
  role?: "lead" | "worker";
  mcpServers?: McpServerSpec[];
}

export interface HarnessCapabilities {
  streaming: "delta" | "final-only" | "none" | boolean;
  resume: boolean;
  interrupt: boolean;
  approvals: "native" | "auto" | "none";
  structuredReport: boolean;
  transport: "jsonrpc" | "cli-jsonl" | "http+sse" | "ws" | "pty";
  verifiedAt: string; // ISO 时间，probe 时刷新
  mcpCapabilities?: Record<string, unknown>;
  lifecycle?: "persistent" | "one-shot";
  reportsUsage?: boolean;
}

export interface SeatHealth {
  alive: boolean;
  status: SeatStatus; // idle | working | waiting | error | offline
  lastSeenAt: string;
}

export interface RunOutcome {
  status: RunStatus;
  error?: string;
  eventCount: number;
  interruptedBy?: "signal" | "collaborative" | "timeout";
}

export interface RunHandle {
  runId: string;
  taskId: string;
  seatId: string;
  done: Promise<RunOutcome>; // 一定 settle，绝不挂起
}

export interface SeatHandle {
  readonly spec: SeatSpec;
  readonly handleId: string;
  readonly agentInfo?: {
    name: string;
    version?: string;
    title?: string;
    model?: string;
  };
  readonly pid?: number;
}

export interface AgentAdapter {
  readonly kind: HarnessKind | "acp";
  probe(): Promise<HarnessCapabilities>;
  createSeat(spec: SeatSpec): Promise<SeatHandle>;
  submit(seat: SeatHandle, task: TaskEnvelope): Promise<RunHandle>;
  interrupt(run: RunHandle, reason: string): Promise<void>;
  health(seat: SeatHandle): Promise<SeatHealth>;
  dispose(seat: SeatHandle): Promise<void>;
  /** S2-10: Reset harness session context and optionally switch workspace cwd */
  resetHarnessSession?(seat: SeatHandle, opts?: { cwd?: string }): Promise<void>;
  /** 事件出口：adapter 不自己推送，由 Broker 注入 */
  onEvent(sink: (event: AgentEvent) => void): void;
}
