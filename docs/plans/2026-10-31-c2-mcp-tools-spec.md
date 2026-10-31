# C2 规格 — MCP 派活工具（M0a 的最后一块）

- 日期：2026-10-31
- 模块：`apps/server/src/mcp.ts` + `@orbit/adapter-sdk`（SeatSpec 扩展）
- 前置：C1（含 3 个 P1 修复）
- 交付物：主 Agent 通过 MCP 工具真的能把活派出去

---

## 0. 目标

到 C1 为止，只有"人 → 主 Agent"这一条路。C2 要打通"主 Agent → 子 Agent"：

```text
用户 → lead(Codex) --mesh.delegate--> worker(Hermes) --结果--> lead → 用户
```

这也是 M0a 唯一还没证明的事：**两个不同 harness 的 Agent 能协作**。

---

## 1. 传输选择（已核实 ACP 支持）

ACP 的 `session/new` 接受 `mcpServers`，且 `McpServer` 支持三种传输（`types.gen.d.ts:3259`）：

```ts
type McpServer = (McpServerHttp & { type: "http" }) | (McpServerSse & { type: "sse" }) | McpServerStdio;
```

**首选 HTTP**：直接在 Fastify 上挂一个 streamable-HTTP MCP 端点 `/mcp`，不需要额外进程。
**兜底 stdio**：若某个 harness 的 MCP 客户端不支持 http，再提供一个 `orbit-mcp` 可执行文件做 stdio→HTTP 代理。
先做 HTTP，stdio 留接口不实现。

---

## 2. 身份绑定（关键安全设计）

MCP 端点按座位分路由：

```text
POST /mcp?seat=agent://codex/lead&t=<token>
```

- `t` 校验和 WS 一致
- **调用方身份来自 URL，不来自工具参数**——防止 Agent 在 `delegate` 里伪造 `from`
- 只允许 `role === "lead"` 的座位拿到 `mesh.delegate`；worker 座位只挂 `mesh.status`（M0 阶段 worker 不需要派活）

---

## 3. 工具集

| 工具 | 入参 | 返回 | 说明 |
| --- | --- | --- | --- |
| `mesh.list_agents` | — | `{ seats: [{ id, harness, role, status, busy }] }` | 让 lead 自己决定派给谁 |
| `mesh.delegate` | `{ to, goal, context?, waitMs? }` | `{ taskId, status, resultText?, error? }` | 核心 |
| `mesh.status` | `{ taskId }` | `{ taskId, state, resultText? }` | 轮询兜底 |
| `mesh.cancel` | `{ taskId, reason? }` | `{ ok }` | 级联取消 |

**`delegate` 的等待语义**（避免撞上 Agent 侧的工具超时）：

```text
waitMs 默认 120_000，上限 600_000。
到点任务仍在跑 → 返回 { taskId, status: "running" }，不取消任务。
lead 可以再用 mesh.status 查，或直接向用户汇报"还在跑"。
```

返回里的 `status` 只取 `ok | failed | cancelled | running | timeout`，与 TaskRecord 对齐。

---

## 4. 前置改造（C2-0）

`AcpAdapter.createSeat` 目前只传 `cwd` 给 `session/new`，需要透传 MCP：

```ts
// @orbit/adapter-sdk
export interface SeatSpec {
  /* ...原有字段 */
  mcpServers?: McpServerSpec[];   // 新增
}
```

`AcpAdapter` 把它原样放进 `session/new` 的 `mcpServers`（注意 ACP 要的是 `EnvVariable[]`，A5 已做规范化）。
`probe()` 顺便读 `agentCapabilities.mcpCapabilities`，记进 `HarnessCapabilities`，用于启动时决定"这个 harness 能不能挂 mesh 工具"。

---

## 5. 实现要点

```ts
// apps/server/src/mcp.ts
export function setupMcp(server: FastifyInstance, ctx: {
  registry: SeatRegistry; router: TaskRouter; dispatcher: Dispatcher; token: string;
}): void;
```

- 用 `@modelcontextprotocol/sdk` 的 server + StreamableHTTPServerTransport，按 seat 挂 `/mcp`
- 工具 handler 里 `from` 取 URL 里的 seat，`router.createTask({ from, to, intent: "delegate", goal, context, parentTaskId })`
- `parentTaskId` 取**该 lead 当前正在跑的任务 id**（由 dispatcher 提供 `currentTaskOfSeat(seatId)`），这样链路能串起来、防环才有效
- 任务登记后 `dispatcher.submit(record)`，然后按 `waitMs` 调 `dispatcher.awaitResult`
- 工具描述（description）要写成给模型看的**使用说明**，不是给程序员看的注释——模型靠它决定什么时候派活

工具描述示例：

```text
mesh.delegate: 把一件自包含的工作交给另一个 Agent 执行。
适用：需要并行处理、或需要另一套工具链（如某个 harness 才能跑的命令）。
不要用：你自己一句话能答的、需要多轮澄清的。
goal 必须自包含：写清目标、验收标准、工作目录、禁止事项。
```

---

## 6. 回报（M0 阶段先不做结构化）

子 Agent 的最终文本已经通过 `dispatcher` 收集成 `resultText`，`delegate` 直接把它作为工具结果返回给 lead。
**M0 不做 report 块解析**——那是 A6 的事。先让链路通，再谈结构化。

但要在 `resultText` 里保留截断标记（8KB 上限已在 dispatcher 里），并在返回里加 `truncated: boolean`，避免 lead 以为拿到了全文。

---

## 7. 任务清单

| # | 任务 | 验收 |
| --- | --- | --- |
| **C2-0** | 修 C1 的 3 个 P1（WsTransport、帧双发、task 帧）+ 构建产物可运行 | 浏览器打开即连真服务，任务卡能看到 running→done |
| **C2-1** | `SeatSpec.mcpServers` + adapter 透传 + 能力探测 | 假 agent 能收到 `session/new` 里的 mcpServers |
| **C2-2** | `/mcp?seat=&t=` 端点 + 鉴权 + lead-only | 错误 token 被拒；worker seat 拿不到 delegate |
| **C2-3** | `mesh.list_agents` / `mesh.status` / `mesh.cancel` | SDK 客户端逐个调用成功 |
| **C2-4** | `mesh.delegate`：建任务 → 提交 → 等待 → 返回 | waitMs 到点返回 running 且任务仍在跑 |
| **C2-5** | 链路串联：`parentTaskId` = lead 当前任务 | A→B→C 的任务链在 snapshot 里能还原 |
| **C2-6** | 端到端：lead 用 MCP 客户端真的派活给 worker | 两跳链路打通，事件与任务状态正确 |
| **C2-7** | 与真 `codex-acp` 联调（可 skip + 必须写原因） | 记录实测结论 |

---

## 8. 验收

```bash
npm test && npm run typecheck
node apps/server/dist/index.js --config ./orbit.config.json   # 必须能直接跑
```

端到端脚本（C2-6，用假 agent）：

```text
1. 起服务，lead=fake-agent(mode=session)，worker=fake-agent(mode=session)
2. 用 MCP SDK 客户端连 /mcp?seat=agent://codex/lead
3. 调 mesh.delegate({ to: "agent://codex/w1", goal: "run tests" })
4. 断言：返回 status=ok，resultText 含 worker 的输出
5. 断言：snapshot.tasks 里有两条记录，parentTaskId 正确
```

---

## 9. 我审查时会盯的点

1. `from` 是否真的取自 URL 而不是工具参数（能伪造身份 = 整条信任链失效）
2. `waitMs` 到点后任务是否仍在跑（不能顺手取消）
3. `parentTaskId` 是否指向 lead 的当前任务（否则防环失效，A→B→A 拦不住）
4. 工具描述是否面向模型（决定派活质量）
5. MCP 连接的 session 管理（每个 seat 一条还是每个请求一条；不能每次调用都 spawn 一个 server 实例）
6. 工具调用失败时是否返回结构化错误而不是抛异常（MCP 里抛异常模型看不懂）
7. 有没有把 prompt/工具结果写进日志
8. worker 座位是否真的拿不到 delegate（越权测试要有）

---

## 10. C2 之后

M0a 完成：两跳链路在真实 harness 上跑通，UI 能看、能点、能取消。
剩下的 E（DSH 跨协议验证）是"证明抽象不只会 ACP"，可以并行。
