import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import type {
  Dispatcher,
  EventBus,
  SeatRegistry,
  TaskRecord,
  TaskRouter,
} from "@orbit/orchestrator";
import { groupA2uiMessagesBySurface } from "@orbit/a2ui";
import { redactSensitiveText } from "@orbit/protocol";
import {
  compileA2uiExpress,
  validateAgentA2uiMessages,
} from "@orbit/a2ui/agent";

import type { StoreState } from "@orbit/projection";
import type { OrbitConfig } from "./config.js";
import type { GroupContextTracker } from "./group-chat.js";
import type { OrbitLogger } from "./logger.js";

export interface McpContext {
  registry: SeatRegistry;
  router: TaskRouter;
  dispatcher: Dispatcher;
  bus: EventBus;
  token: string;
  config?: OrbitConfig;
  groupContext?: GroupContextTracker;
  seatWorktrees?: Map<string, string>;
  orbitLogger?: OrbitLogger;
  getProjection?: (sessionId?: string) => StoreState;
  getSecrets?: () => string[];
}

interface SeatMcpSession {
  server: Server;
  transport: StreamableHTTPServerTransport;
}

interface DelegationTracker {
  attempts: number;
  failures: number;
  consecutiveFailures: number;
  failedSeats: Set<string>;
  bySeat: Map<string, number>;
}

const MAX_DELEGATION_TRACKERS = 200;

function extractReportStatus(text?: string): string | undefined {
  if (!text) return undefined;
  const blockRegex = /```(?:report|json)\s*([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  let lastStatus: string | undefined;
  while ((match = blockRegex.exec(text)) !== null) {
    const raw = match[1]?.trim();
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && typeof parsed.status === "string") {
        lastStatus = parsed.status.trim().toLowerCase();
      }
    } catch {
      // Ignore malformed JSON blocks
    }
  }
  return lastStatus;
}

export function setupMcp(server: FastifyInstance, ctx: McpContext): void {
  // Checkpoint 5: Session management per seat (persistent Server per seat, not re-spawned per request)
  const seatSessions = new Map<string, SeatMcpSession>();
  const delegationTrackers = new Map<string, DelegationTracker>();

  const getDelegationTracker = (key: string): DelegationTracker => {
    let tracker = delegationTrackers.get(key);
    if (!tracker) {
      if (delegationTrackers.size >= MAX_DELEGATION_TRACKERS) {
        const oldestKey = delegationTrackers.keys().next().value;
        if (oldestKey !== undefined) {
          delegationTrackers.delete(oldestKey);
        }
      }
      tracker = {
        attempts: 0,
        failures: 0,
        consecutiveFailures: 0,
        failedSeats: new Set<string>(),
        bySeat: new Map<string, number>(),
      };
      delegationTrackers.set(key, tracker);
    }
    return tracker;
  };

  server.all("/mcp", async (req: FastifyRequest, reply: FastifyReply) => {
    const query = req.query as { seat?: string; t?: string };

    // 1. Token validation
    const authHeader = req.headers["x-orbit-token"] || req.headers.authorization;
    const providedToken =
      query?.t ||
      (typeof authHeader === "string"
        ? authHeader.replace(/^Bearer\s+/i, "")
        : undefined);

    if (providedToken !== ctx.token) {
      reply.status(401).send({
        error: "Unauthorized: invalid token",
      });
      return;
    }

    // 2. Caller seat identity bound strictly to URL or defaults to lead seat
    // Fall back to config.seats during seat initialization before createSeat resolves
    const callerSeat = query?.seat
      ? ctx.registry.get(query.seat) || ctx.config?.seats.find((s) => s.seatId === query.seat)
      : ctx.registry.list().find((s) => s.role === "lead") || ctx.config?.seats.find((s) => s.role === "lead");

    if (!callerSeat) {
      reply.status(404).send({
        error: `Seat ${query?.seat || "lead"} not found`,
      });
      return;
    }

    const seatKey = callerSeat.seatId;
    let mcpSession = seatSessions.get(seatKey);
    if (!mcpSession) {
      const isLead = callerSeat.role === "lead";

      const serverInstance = new Server(
        { name: "orbit-mesh-mcp", version: "0.1.0" },
        { capabilities: { tools: {} } }
      );

      // Register tools/list
      serverInstance.setRequestHandler(ListToolsRequestSchema, async () => {
        const tools: any[] = [];

        // Checkpoint 8: worker seats cannot list or access mesh.delegate
        if (isLead) {
          tools.push({
            name: "mesh.list_agents",
            description:
              "列出当前网格中所有可用的 Agent 座位、角色与健康状态。在派发任务前，用它查看有哪些 Agent 可以协助。",
            inputSchema: {
              type: "object",
              properties: {},
            },
          });

          tools.push({
            name: "mesh.delegate",
            description:
              "把一件自包含的执行工作交给另一个 Agent。Leader 负责架构设计、任务规划与最终验收，优先把具体实现、排查、测试等执行任务委派给可用 Worker；简单问答或无可用 Worker 时自己直接完成。若下属失败、阻塞、超时或返回 suggestLeaderTakeover: true，停止继续委派并由 Leader 亲自接管完成。goal 必须自包含：写清目标、验收标准、工作目录、禁止事项。",
            inputSchema: {
              type: "object",
              properties: {
                to: {
                  type: "string",
                  description: "目标 Agent 座位 ID，例如 agent://hermes/worker-1",
                },
                goal: {
                  type: "string",
                  description: "自包含的完整任务目标、验收标准与约束",
                },
                context: {
                  type: "object",
                  description: "任务附带的键值对上下文（字典序传递）",
                },
                waitMs: {
                  type: "number",
                  description:
                    "等待子任务完成的超时时间（毫秒，默认 120000，上限 600000）",
                },
              },
              required: ["to", "goal"],
            },
          });

          tools.push({
            name: "mesh.cancel",
            description: "主动取消指定的任务及其所有级联的子孙任务。",
            inputSchema: {
              type: "object",
              properties: {
                taskId: {
                  type: "string",
                  description: "要取消的任务 ID",
                },
                reason: {
                  type: "string",
                  description: "取消原因",
                },
              },
              required: ["taskId"],
            },
          });
        }

        tools.push({
          name: "mesh.status",
          description:
            "查询指定任务的当前状态与执行结果摘要。当 delegate 因等待超时返回 running 时，用此工具进行后续状态查询。",
          inputSchema: {
            type: "object",
            properties: {
              taskId: {
                type: "string",
                description: "要查询的任务 ID",
              },
            },
            required: ["taskId"],
          },
        });

        tools.push({
          name: "mesh.render_ui",
          description:
            "渲染或更新实时 A2UI v1.0 交互界面卡片（Dashboard、确认表单、清单、状态摘要等）。支持传入 A2UI Express DSL 字符串 (`express`) 或 v1.0 JSON 消息数组 (`messages`)。",
          inputSchema: {
            type: "object",
            properties: {
              surfaceId: {
                type: "string",
                description:
                  "目标 Surface ID（省略则自动生成并绑定当前任务）",
              },
              title: {
                type: "string",
                description: "界面卡片标题",
              },
              express: {
                type: "string",
                description:
                  "A2UI Express DSL 源码（不含或包含 <a2ui> 标签均可），例如：header = Text(\"## Build OK\", \"body\")\\nroot = Card(header)",
              },
              messages: {
                type: "array",
                description:
                  "符合 A2UI v1.0 规范的 JSON 消息数组（createSurface / updateComponents / updateDataModel / deleteSurface）",
                items: { type: "object" },
              },
            },
          },
        });

        return { tools };
      });

      // Register tools/call
      serverInstance.setRequestHandler(CallToolRequestSchema, async (request) => {
        const toolName = request.params.name;
        const args = (request.params.arguments || {}) as Record<string, any>;
        const startMs = Date.now();

        // Checkpoint 8: Authorization check for worker seat calling lead tools
        if (!isLead && (toolName === "mesh.delegate" || toolName === "mesh.cancel")) {
          ctx.orbitLogger?.warn("mcp", `Permission denied for ${toolName}`, {
            source: callerSeat.seatId,
          });
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  error: `Permission denied: seat ${callerSeat.seatId} is a worker and cannot invoke ${toolName}`,
                }),
              },
            ],
            isError: true,
          };
        }

        try {
          let toolResult: any;

          switch (toolName) {
            case "mesh.list_agents": {
              const rawSeats = ctx.registry.list();
              const seats = rawSeats.map((s) => ({
                id: s.seatId,
                label: s.label || s.seatId.split("/").pop(),
                harness: s.harness,
                role: s.role,
                model: s.actualModel || s.model,
                status: s.status,
                disabled: Boolean(s.disabled),
                busy: s.status === "working",
                ...(ctx.seatWorktrees?.has(s.seatId)
                  ? { worktree: ctx.seatWorktrees.get(s.seatId) }
                  : {}),
              }));
              const availableWorkers = rawSeats
                .filter((s) => s.role === "worker" && !s.disabled && s.status !== "offline")
                .map((s) => ({
                  id: s.seatId,
                  label: s.label || s.seatId.split("/").pop(),
                  harness: s.harness,
                  status: s.status,
                }));
              toolResult = {
                seats,
                availableWorkerCount: availableWorkers.length,
                availableWorkers,
              };
              break;
            }

            case "mesh.delegate": {
              const targetSeat = ctx.registry.get(args.to);
              if (!targetSeat) {
                throw new Error(
                  `Target seat ${args.to} is not registered（若无其他可用 Worker，请由 Leader 亲自完成任务）`
                );
              }
              if (targetSeat.disabled) {
                throw new Error(
                  `Seat ${args.to} is currently disabled (禁止调用)（若无其他可用 Worker，请由 Leader 亲自完成任务）`
                );
              }
              if (targetSeat.status === "offline") {
                throw new Error(
                  `Seat ${args.to} is offline（若无其他可用 Worker，请由 Leader 亲自完成任务）`
                );
              }
              const from = callerSeat.seatId;
              // Checkpoint 3: parentTaskId points to lead's current task
              const parentTaskId = ctx.dispatcher.currentTaskOfSeat(from) ?? null;
              const parentTask = parentTaskId ? ctx.router.getTaskRecord(parentTaskId) : undefined;
              const sessionId = parentTask?.envelope?.sessionId;
              const trackerKey = parentTaskId ? `task:${parentTaskId}` : `seat:${from}`;
              const tracker = getDelegationTracker(trackerKey);

              let delegatedContext = args.context ? { ...args.context } : undefined;
              if (sessionId && ctx.groupContext && ctx.getProjection) {
                const proj = ctx.getProjection(sessionId);
                const extraSecrets = ctx.getSecrets ? ctx.getSecrets() : [ctx.token];
                const recentGroupChat = ctx.groupContext.buildIncrementalContext({
                  sessionId,
                  targetSeatId: args.to,
                  messages: proj.messages,
                  extraSecrets,
                });
                if (recentGroupChat) {
                  delegatedContext = {
                    ...(delegatedContext ?? {}),
                    recentGroupChat,
                  };
                }
                const latestMsg = proj.messages[proj.messages.length - 1];
                if (latestMsg) {
                  ctx.groupContext.markSeen(sessionId, args.to, latestMsg.id);
                }
              }

              const targetWorktree = ctx.seatWorktrees?.get(args.to);
              const envelope = ctx.router.createTask({
                from,
                to: args.to,
                intent: "delegate",
                goal: args.goal,
                context: delegatedContext,
                ...(targetWorktree ? { constraints: { cwd: targetWorktree } } : {}),
                parentTaskId,
                sessionId,
                attachments: parentTask?.envelope?.attachments,
              });

              const record: TaskRecord = {
                envelope,
                parentTaskId,
                state: "queued",
                createdAt: envelope.createdAt,
              };
              ctx.router.registerTaskRecord(record);

              await ctx.dispatcher.submit(record);

              const waitMs = Math.min(
                600_000,
                Math.max(1000, args.waitMs ?? 120_000)
              );

              const recordOutcomeAndBuildMeta = (failedOutcome: boolean) => {
                tracker.attempts += 1;
                if (!failedOutcome) {
                  tracker.consecutiveFailures = 0;
                  if (!parentTaskId) {
                    tracker.failures = 0;
                    tracker.failedSeats.clear();
                    tracker.bySeat.clear();
                  }
                  return undefined;
                }
                tracker.failures += 1;
                tracker.consecutiveFailures += 1;
                tracker.failedSeats.add(args.to);
                const seatFailures = (tracker.bySeat.get(args.to) ?? 0) + 1;
                tracker.bySeat.set(args.to, seatFailures);

                const remainingWorkers = ctx.registry
                  .list()
                  .filter(
                    (s) =>
                      s.role === "worker" &&
                      !s.disabled &&
                      s.status !== "offline" &&
                      !tracker.failedSeats.has(s.seatId)
                  );
                const suggestLeaderTakeover =
                  tracker.consecutiveFailures >= 2 ||
                  seatFailures >= 2 ||
                  tracker.failures >= 3;
                const takeoverHint = suggestLeaderTakeover
                  ? "Worker 已多次未能完成任务，请停止继续委派，由 Leader 亲自接管直接完成该任务并做好最终验收。"
                  : remainingWorkers.length > 0
                    ? `本次委派未达成预期；可补充明确约束后重试一次或改派其他可用 Worker（${remainingWorkers.map((w) => w.seatId).join("、")}），若再次失败则由 Leader 亲自接管。`
                    : "当前已无其他未失败的可用 Worker；可针对明确问题最后重试一次，若仍失败请由 Leader 亲自接管完成。";

                return {
                  delegationStats: {
                    attempts: tracker.attempts,
                    failures: tracker.failures,
                    consecutiveFailures: tracker.consecutiveFailures,
                    seatFailures,
                    remainingWorkers: remainingWorkers.map((w) => w.seatId),
                  },
                  suggestLeaderTakeover,
                  takeoverHint,
                };
              };

              try {
                const res = await ctx.dispatcher.awaitResult(
                  envelope.taskId,
                  waitMs
                );
                const reportStatus = extractReportStatus(res.resultText);
                const failedOutcome =
                  res.status !== "ok" ||
                  Boolean(res.error) ||
                  reportStatus === "failed" ||
                  reportStatus === "blocked";
                const failureMeta = recordOutcomeAndBuildMeta(failedOutcome);
                toolResult = {
                  taskId: envelope.taskId,
                  status: res.status,
                  resultText: res.resultText ? redactSensitiveText(res.resultText) : res.resultText,
                  truncated: Boolean(res.truncated),
                  error: res.error ? redactSensitiveText(res.error) : res.error,
                  ...(failureMeta ?? {}),
                };
              } catch {
                // Checkpoint 2: waitMs expired returns status running without cancelling task
                const failureMeta = recordOutcomeAndBuildMeta(true);
                toolResult = {
                  taskId: envelope.taskId,
                  status: "running",
                  ...(failureMeta ?? {}),
                };
              }
              break;
            }

            case "mesh.status": {
              const task = ctx.dispatcher.getTask(args.taskId);
              if (!task) {
                toolResult = { error: `Task ${args.taskId} not found` };
              } else {
                toolResult = {
                  taskId: task.envelope.taskId,
                  state: task.state,
                  resultText: task.resultText,
                  error: task.error,
                };
              }
              break;
            }

            case "mesh.cancel": {
              await ctx.dispatcher.cancel(
                args.taskId,
                args.reason ?? "Cancelled via MCP"
              );
              toolResult = { ok: true };
              break;
            }

            case "mesh.render_ui": {
              const activeTaskId =
                ctx.dispatcher.currentTaskOfSeat(callerSeat.seatId) ??
                undefined;
              const activeTask = activeTaskId
                ? ctx.dispatcher.getTask(activeTaskId)
                : undefined;
              const activeRunId = activeTask?.runId;
              const fallbackSurfaceId =
                typeof args.surfaceId === "string" && args.surfaceId.trim()
                  ? args.surfaceId.trim()
                  : activeTaskId
                    ? `surface_${activeTaskId}`
                    : `surface_${Date.now()}`;

              let compiledMessages;
              if (typeof args.express === "string" && args.express.trim()) {
                compiledMessages = compileA2uiExpress(
                  args.express,
                  fallbackSurfaceId,
                );
              } else if (Array.isArray(args.messages) && args.messages.length > 0) {
                compiledMessages = validateAgentA2uiMessages(args.messages, {
                  defaultSurfaceId: fallbackSurfaceId,
                });
              } else {
                throw new Error(
                  "mesh.render_ui requires either a non-empty 'express' DSL string or a non-empty 'messages' A2UI v1.0 array",
                );
              }

              const groups = groupA2uiMessagesBySurface(
                compiledMessages,
                fallbackSurfaceId,
              );
              for (const group of groups) {
                ctx.bus.emit({
                  type: "a2ui.messages",
                  runId: activeRunId,
                  taskId: activeTaskId,
                  seatId: callerSeat.seatId,
                  surfaceId: group.surfaceId,
                  ...(typeof args.title === "string" && args.title.trim()
                    ? { title: args.title.trim() }
                    : {}),
                  messages: group.messages,
                });
              }

              toolResult = {
                ok: true,
                surfaces: groups.map((g) => ({
                  surfaceId: g.surfaceId,
                  messageCount: g.messages.length,
                })),
              };
              break;
            }

            default:
              throw new Error(`Tool not found: ${toolName}`);
          }

          // Checkpoint 6: structured response
          const durationMs = Date.now() - startMs;
          ctx.orbitLogger?.info("mcp", `MCP ${toolName} ok (${durationMs}ms)`, {
            source: callerSeat.seatId,
            meta: { tool: toolName, durationMs },
          });
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(toolResult, null, 2),
              },
            ],
            isError: false,
          };
        } catch (err: any) {
          const durationMs = Date.now() - startMs;
          ctx.orbitLogger?.error("mcp", `MCP ${toolName} failed: ${err?.message || String(err)}`, {
            source: callerSeat.seatId,
            meta: { tool: toolName, durationMs },
          });
          // Checkpoint 6: return structured error in content so model understands
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({ error: err.message }, null, 2),
              },
            ],
            isError: true,
          };
        }
      });

      const transportInstance = new StreamableHTTPServerTransport({
        sessionIdGenerator: () =>
          `orbit-mcp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      });

      await serverInstance.connect(transportInstance);
      mcpSession = { server: serverInstance, transport: transportInstance };
      seatSessions.set(seatKey, mcpSession);
    }

    // Delegate HTTP request processing to official StreamableHTTPServerTransport
    reply.hijack();
    await mcpSession.transport.handleRequest(req.raw, reply.raw, req.body);
  });
}
