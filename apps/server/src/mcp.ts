import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import type {
  Dispatcher,
  SeatRegistry,
  TaskRecord,
  TaskRouter,
} from "@orbit/orchestrator";

import type { OrbitConfig } from "./config.js";

export interface McpContext {
  registry: SeatRegistry;
  router: TaskRouter;
  dispatcher: Dispatcher;
  token: string;
  config?: OrbitConfig;
}

interface SeatMcpSession {
  server: Server;
  transport: StreamableHTTPServerTransport;
}

export function setupMcp(server: FastifyInstance, ctx: McpContext): void {
  // Checkpoint 5: Session management per seat (persistent Server per seat, not re-spawned per request)
  const seatSessions = new Map<string, SeatMcpSession>();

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
              "把一件自包含的工作交给另一个 Agent 执行。\n适用：需要并行处理、或需要另一套工具链（如某个 harness 才能跑的命令）。\n不要用：你自己一句话能答的、需要多轮澄清的。\ngoal 必须自包含：写清目标、验收标准、工作目录、禁止事项。",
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

        return { tools };
      });

      // Register tools/call
      serverInstance.setRequestHandler(CallToolRequestSchema, async (request) => {
        const toolName = request.params.name;
        const args = (request.params.arguments || {}) as Record<string, any>;

        // Checkpoint 8: Authorization check for worker seat calling lead tools
        if (!isLead && (toolName === "mesh.delegate" || toolName === "mesh.cancel")) {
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
              const seats = ctx.registry.list().map((s) => ({
                id: s.seatId,
                harness: s.harness,
                role: s.role,
                status: s.status,
                busy: s.status === "working",
              }));
              toolResult = { seats };
              break;
            }

            case "mesh.delegate": {
              const from = callerSeat.seatId;
              // Checkpoint 3: parentTaskId points to lead's current task
              const parentTaskId = ctx.dispatcher.currentTaskOfSeat(from) ?? null;
              const parentTask = parentTaskId ? ctx.router.getTaskRecord(parentTaskId) : undefined;

              const envelope = ctx.router.createTask({
                from,
                to: args.to,
                intent: "delegate",
                goal: args.goal,
                context: args.context,
                parentTaskId,
                sessionId: parentTask?.envelope?.sessionId,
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

              try {
                const res = await ctx.dispatcher.awaitResult(
                  envelope.taskId,
                  waitMs
                );
                toolResult = {
                  taskId: envelope.taskId,
                  status: res.status,
                  resultText: res.resultText,
                  truncated: Boolean(res.truncated),
                  error: res.error,
                };
              } catch {
                // Checkpoint 2: waitMs expired returns status running without cancelling task
                toolResult = {
                  taskId: envelope.taskId,
                  status: "running",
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

            default:
              throw new Error(`Tool not found: ${toolName}`);
          }

          // Checkpoint 6: structured response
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
