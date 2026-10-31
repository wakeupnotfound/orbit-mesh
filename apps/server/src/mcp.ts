import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type {
  Dispatcher,
  SeatRegistry,
  TaskRecord,
  TaskRouter,
} from "@orbit/orchestrator";

export interface McpContext {
  registry: SeatRegistry;
  router: TaskRouter;
  dispatcher: Dispatcher;
  token: string;
}

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, any>;
}

export function setupMcp(server: FastifyInstance, ctx: McpContext): void {
  server.post("/mcp", async (req: FastifyRequest, reply: FastifyReply) => {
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
        jsonrpc: "2.0",
        error: { code: -32000, message: "Unauthorized: invalid token" },
      });
      return;
    }

    // 2. Caller seat identity bound to URL, never from body
    if (!query?.seat) {
      reply.status(400).send({
        jsonrpc: "2.0",
        error: { code: -32602, message: "Missing seat parameter in URL" },
      });
      return;
    }

    const callerSeat = ctx.registry.get(query.seat);
    if (!callerSeat) {
      reply.status(404).send({
        jsonrpc: "2.0",
        error: { code: -32004, message: `Seat ${query.seat} not found` },
      });
      return;
    }

    const body = req.body as JsonRpcRequest;
    if (!body || body.jsonrpc !== "2.0") {
      reply.status(400).send({
        jsonrpc: "2.0",
        id: body?.id ?? null,
        error: { code: -32600, message: "Invalid Request: must be JSON-RPC 2.0" },
      });
      return;
    }

    const isLead = callerSeat.role === "lead";

    // Handle JSON-RPC methods
    switch (body.method) {
      case "initialize": {
        return {
          jsonrpc: "2.0",
          id: body.id,
          result: {
            protocolVersion: "2024-11-05",
            capabilities: {
              tools: {},
            },
            serverInfo: {
              name: "orbit-mesh-mcp",
              version: "0.1.0",
            },
          },
        };
      }

      case "notifications/initialized":
      case "ping": {
        return {
          jsonrpc: "2.0",
          id: body.id ?? null,
          result: {},
        };
      }

      case "tools/list": {
        const tools: any[] = [];

        // Worker only gets mesh.status; Lead gets full toolkit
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

        // Available to both lead and worker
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

        return {
          jsonrpc: "2.0",
          id: body.id,
          result: { tools },
        };
      }

      case "tools/call": {
        const toolName = body.params?.name;
        const args = body.params?.arguments ?? {};

        // Worker authorization check: worker cannot call delegate or cancel
        if (!isLead && (toolName === "mesh.delegate" || toolName === "mesh.cancel")) {
          return {
            jsonrpc: "2.0",
            id: body.id,
            result: {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    error: `Permission denied: seat ${callerSeat.seatId} is a worker and cannot invoke ${toolName}`,
                  }),
                },
              ],
              isError: true,
            },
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
              const parentTaskId = ctx.dispatcher.currentTaskOfSeat(from) ?? null;

              const envelope = ctx.router.createTask({
                from,
                to: args.to,
                intent: "delegate",
                goal: args.goal,
                context: args.context,
                parentTaskId,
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
                  truncated: (res.resultText?.length ?? 0) >= 8192,
                  error: res.error,
                };
              } catch {
                // waitMs expired: return running without cancelling the task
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

            default: {
              return {
                jsonrpc: "2.0",
                id: body.id,
                error: { code: -32601, message: `Method not found: ${toolName}` },
              };
            }
          }

          return {
            jsonrpc: "2.0",
            id: body.id,
            result: {
              content: [
                {
                  type: "text",
                  text: JSON.stringify(toolResult, null, 2),
                },
              ],
              isError: false,
            },
          };
        } catch (err: any) {
          // Return structured error in content so LLM understands failure
          return {
            jsonrpc: "2.0",
            id: body.id,
            result: {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({ error: err.message }, null, 2),
                },
              ],
              isError: true,
            },
          };
        }
      }

      default: {
        return {
          jsonrpc: "2.0",
          id: body.id,
          error: { code: -32601, message: `Method not found: ${body.method}` },
        };
      }
    }
  });
}
