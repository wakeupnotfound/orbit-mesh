import { z } from "zod";

/** 六种受支持的 Harness。新增一家 = 加一个枚举值 + 一个 adapter 包。 */
export const HarnessKindSchema = z.enum([
  "claude-code",
  "codex",
  "dsh",
  "openclaw",
  "opencode",
  "hermes",
]);
export type HarnessKind = z.infer<typeof HarnessKindSchema>;

/** 座位角色：lead 拥有编排工具，worker 只执行。移交主 Agent = 改这个标记位。 */
export const SeatRoleSchema = z.enum(["lead", "worker"]);
export type SeatRole = z.infer<typeof SeatRoleSchema>;

/** 由事件推导，不由轮询产生。 */
export const SeatStatusSchema = z.enum(["idle", "working", "waiting", "error", "offline"]);
export type SeatStatus = z.infer<typeof SeatStatusSchema>;

export const SEAT_ID_PATTERN = /^agent:\/\/[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9-]*$/;
export const SeatIdSchema = z
  .string()
  .regex(SEAT_ID_PATTERN, "seat id 必须形如 agent://codex/worker-1");

export const SeatSchema = z.object({
  id: SeatIdSchema,
  harness: HarnessKindSchema,
  label: z.string().min(1),
  cwd: z.string().min(1),
  role: SeatRoleSchema.default("worker"),
  status: SeatStatusSchema.default("idle"),
  sessionRef: z.string().min(1).optional(),
  lastSeenAt: z.string().min(1).optional(),
});
export type Seat = z.infer<typeof SeatSchema>;

export const IntentSchema = z.enum(["delegate", "ask", "report", "escalate"]);
export type Intent = z.infer<typeof IntentSchema>;

export const ConstraintsSchema = z.object({
  cwd: z.string().min(1).optional(),
  deadlineMs: z.number().int().positive().default(15 * 60_000),
  maxHops: z.number().int().min(0).max(5).default(2),
  tokenBudget: z.number().int().positive().optional(),
  allowedTools: z.array(z.string().min(1)).optional(),
});
export type Constraints = z.infer<typeof ConstraintsSchema>;

/** 预先解析一次，避免 .default({}) 绕过内层默认值。 */
export const DEFAULT_CONSTRAINTS: Constraints = ConstraintsSchema.parse({});

export const AttachmentSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  mime: z.string().min(1),
  size: z.number().int().nonnegative(),
  kind: z.enum(["image", "file"]),
  sha256: z.string().min(1),
  filePath: z.string().optional(),
  url: z.string().optional(),
});
export type Attachment = z.infer<typeof AttachmentSchema>;

export const TaskEnvelopeSchema = z.object({
  taskId: z.string().min(1),
  parentTaskId: z.string().min(1).nullish(),
  sessionId: z.string().optional(),
  from: SeatIdSchema,
  to: SeatIdSchema,
  intent: IntentSchema,
  goal: z.string().min(1),
  attachments: z.array(AttachmentSchema).optional(),
  context: z.record(z.string(), z.unknown()).default({}),
  constraints: ConstraintsSchema.default(DEFAULT_CONSTRAINTS),
  idempotencyKey: z.string().min(8).optional(),
  createdAt: z.string().min(1),
});
export type TaskEnvelope = z.infer<typeof TaskEnvelopeSchema>;

export const RunStatusSchema = z.enum(["ok", "failed", "cancelled", "timeout", "interrupted"]);
export type RunStatus = z.infer<typeof RunStatusSchema>;

export const ReportStatusSchema = z.enum(["done", "partial", "blocked", "failed"]);
export type ReportStatus = z.infer<typeof ReportStatusSchema>;

export const ArtifactSchema = z.object({
  path: z.string().min(1),
  kind: z.string().min(1),
});

export const SessionMetaSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  workspace: z.string().min(1),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
  lastSeq: z.number().int().nonnegative().default(0),
  archived: z.boolean().default(false),
  inheritedSessionId: z.string().optional(),
  messageCount: z.number().int().nonnegative().optional(),
  runningTasks: z.number().int().nonnegative().optional(),
});
export type SessionMeta = z.infer<typeof SessionMetaSchema>;

export const AgentReportSchema = z.object({
  status: ReportStatusSchema,
  summary: z.string().min(1),
  evidence: z.array(z.string()).default([]),
  artifacts: z.array(ArtifactSchema).default([]),
  openQuestions: z.array(z.string()).optional(),
  nextSuggestions: z.array(z.string()).optional(),
  confidence: z.enum(["high", "low"]).default("high"),
});
export type AgentReport = z.infer<typeof AgentReportSchema>;

export const UsageSchema = z.object({
  inputTokens: z.number().int().nonnegative().optional(),
  outputTokens: z.number().int().nonnegative().optional(),
  durationMs: z.number().int().nonnegative().optional(),
  costUsd: z.number().nonnegative().optional(),
  contextUsed: z.number().int().nonnegative().optional(),
  contextSize: z.number().int().nonnegative().optional(),
});

const runId = z.string().min(1);

export const AgentEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("seat.ready"), seatId: SeatIdSchema, sessionRef: z.string().min(1).optional() }),
  z.object({
    type: z.literal("run.started"),
    runId,
    taskId: z.string().min(1),
    seatId: SeatIdSchema.optional(),
  }),
  z.object({
    type: z.literal("text.delta"),
    runId,
    text: z.string(),
    channel: z.enum(["assistant", "thought"]).optional(),
  }),
  z.object({
    type: z.literal("tool.call"),
    runId,
    toolCallId: z.string().min(1).optional(),
    name: z.string().min(1),
    input: z.unknown(),
  }),
  z.object({
    type: z.literal("tool.result"),
    runId,
    toolCallId: z.string().min(1).optional(),
    name: z.string().min(1),
    ok: z.boolean(),
    output: z.unknown().optional(),
  }),
  z.object({
    type: z.literal("approval.requested"),
    runId,
    approvalId: z.string().min(1),
    title: z.string().min(1),
    detail: z.string().default(""),
  }),
  z.object({ type: z.literal("report"), runId, report: AgentReportSchema }),
  z.object({
    type: z.literal("run.finished"),
    runId,
    status: RunStatusSchema,
    truncated: z.boolean().optional(),
    error: z.string().optional(),
    usage: UsageSchema.optional(),
  }),
  z.object({ type: z.literal("adapter.warn"), runId: z.string().min(1).optional(), code: z.string().min(1), message: z.string() }),
]);
export type AgentEvent = z.infer<typeof AgentEventSchema>;


export const SeatViewSchema = z.object({
  seatId: z.string().min(1),
  harness: HarnessKindSchema,
  role: SeatRoleSchema,
  status: SeatStatusSchema,
  label: z.string().optional(),
  model: z.string().optional(),
  actualModel: z.string().optional(),
  cwd: z.string().optional(),
  agentName: z.string().optional(),
  agentVersion: z.string().optional(),
  contextUsed: z.number().int().nonnegative().optional(),
  contextSize: z.number().int().nonnegative().optional(),
  reportsUsage: z.boolean().optional(),
});
export type SeatView = z.infer<typeof SeatViewSchema>;

export const TaskViewSchema = z.object({
  taskId: z.string().min(1),
  from: z.string().min(1),
  to: z.string().min(1),
  goal: z.string().min(1),
  state: z.enum(["queued", "running", "done", "failed", "cancelled", "timeout"]),
  parentTaskId: z.string().nullable().optional(),
  sessionId: z.string().optional(),
  attachments: z.array(AttachmentSchema).optional(),
  startedAt: z.string().optional(),
  finishedAt: z.string().optional(),
});
export type TaskView = z.infer<typeof TaskViewSchema>;

export const ChatMessageSchema = z.object({
  id: z.string().min(1),
  sessionId: z.string().optional(),
  runId: z.string().optional(),
  taskId: z.string().optional(),
  clientMsgId: z.string().optional(), // S7: for local echo deduplication
  sender: z.string().min(1),
  channel: z.enum(["user", "assistant", "thought", "system"]).optional(),
  text: z.string().optional(),
  attachments: z.array(AttachmentSchema).optional(),
  toolCall: z
    .object({
      toolCallId: z.string().optional(),
      name: z.string(),
      input: z.unknown(),
      ok: z.boolean().optional(),
      output: z.unknown().optional(),
    })
    .optional(),
  approval: z
    .object({
      approvalId: z.string(),
      title: z.string(),
      detail: z.string(),
    })
    .optional(),
  report: AgentReportSchema.optional(),
  delegation: z
    .object({
      taskId: z.string(),
      toSeatId: z.string(),
      status: z.enum(["running", "done", "failed"]),
      startedAt: z.number(),
      summary: z.string().optional(),
    })
    .optional(),
  timestamp: z.string(),
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

export const ServerFrameSchema = z.discriminatedUnion("type", [
  z.object({
    v: z.literal(1),
    seq: z.number().int().nonnegative(),
    sessionId: z.string().optional(),
    type: z.literal("hello"),
    payload: z.object({ serverId: z.string().min(1), resumed: z.boolean() }),
  }),
  z.object({
    v: z.literal(1),
    seq: z.number().int().nonnegative(),
    sessionId: z.string().optional(),
    type: z.literal("snapshot"),
    payload: z.object({
      sessionId: z.string().optional(),
      workspace: z.string().optional(),
      seats: z.array(SeatViewSchema),
      tasks: z.array(TaskViewSchema),
      lastSeq: z.number().int().nonnegative(),
      messages: z.array(ChatMessageSchema).optional(),
      subThreads: z.record(z.string(), z.array(ChatMessageSchema)).optional(),
      hasMore: z.boolean().optional(),
    }),
  }),
  z.object({
    v: z.literal(1),
    seq: z.number().int().nonnegative(),
    sessionId: z.string().optional(),
    type: z.literal("history"),
    payload: z.object({
      messages: z.array(ChatMessageSchema),
      hasMore: z.boolean(),
    }),
  }),
  z.object({
    v: z.literal(1),
    seq: z.number().int().nonnegative(),
    sessionId: z.string().optional(),
    type: z.literal("event"),
    payload: AgentEventSchema,
  }),
  z.object({
    v: z.literal(1),
    seq: z.number().int().nonnegative(),
    sessionId: z.string().optional(),
    type: z.literal("task"),
    payload: TaskViewSchema,
  }),
  z.object({
    v: z.literal(1),
    seq: z.number().int().nonnegative(),
    sessionId: z.string().optional(),
    type: z.literal("seat"),
    payload: SeatViewSchema,
  }),
  z.object({
    v: z.literal(1),
    seq: z.number().int().nonnegative(),
    sessionId: z.string().optional(),
    type: z.literal("chat"),
    payload: ChatMessageSchema,
  }),
]);
export type ServerFrame = z.infer<typeof ServerFrameSchema>;

export const ClientFrameSchema = z.discriminatedUnion("type", [
  z.object({
    v: z.literal(1),
    type: z.literal("send"),
    payload: z.object({
      text: z.string().default(""),
      clientMsgId: z.string().optional(),
      sessionId: z.string().optional(),
      attachments: z.array(z.string()).optional(),
    }),
  }),
  z.object({
    v: z.literal(1),
    type: z.literal("resume"),
    payload: z.object({ lastSeq: z.number().int().nonnegative() }),
  }),
  z.object({
    v: z.literal(1),
    type: z.literal("approval"),
    payload: z.object({ approvalId: z.string().min(1), optionId: z.string().min(1) }),
  }),
  z.object({
    v: z.literal(1),
    type: z.literal("history.before"),
    payload: z.object({
      beforeSeq: z.number().int().positive(),
      limit: z.number().int().positive().default(50),
    }),
  }),
]);
export type ClientFrame = z.infer<typeof ClientFrameSchema>;


/**
 * F6-P3-1: 已知 harness 的别名表（小写、子串匹配）。
 * 服务端启动日志与前端 UI（HarnessRail 的 mismatch 检测）共用这一份，
 * 避免"界面说正常、日志说可疑"的两处逻辑漂移。
 */
export const HARNESS_ALIASES: Record<string, string[]> = {
  "claude-code": ["claude", "anthropic"],
  codex: ["codex", "openai"],
  dsh: ["deepseek", "dsh"],
  opencode: ["opencode"],
  openclaw: ["openclaw"],
  hermes: ["hermes"],
};

/** 子串匹配 agentName 是否属于该 harness（或任一已知 harness）。 */
export function agentNameMatchesHarness(agentName: string, harness: string): boolean {
  const norm = agentName.toLowerCase();
  const own = HARNESS_ALIASES[harness] || [harness.toLowerCase()];
  if (own.some((a) => norm.includes(a))) return true;
  // Explicitly belongs to another known harness → treated as mismatch by callers.
  return false;
}

export const RunStatusToSeatStatus: Record<RunStatus, SeatStatus> = {
  ok: "idle",
  failed: "error",
  cancelled: "idle",
  timeout: "error",
  interrupted: "error",
};

/** 事件 → 座位状态。前端与后端共用这一份推导，避免两处逻辑漂移。 */
export function nextSeatStatus(current: SeatStatus, event: AgentEvent): SeatStatus {
  switch (event.type) {
    case "run.started":
      return "working";
    case "approval.requested":
      return "waiting";
    case "run.finished":
      return RunStatusToSeatStatus[event.status];
    default:
      return current;
  }
}
