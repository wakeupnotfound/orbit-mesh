# C1 规格 — 服务端连接层（@orbit/server）

- 日期：2026-10-31
- 模块：`apps/server`（新包 `@orbit/server`）
- 前置：D5（含审批场景修复）、B1（S1/S3 已修）
- 交付物：一个能把 A/B/D 接起来的本地守护进程。**不含 MCP 派活**（C2）

---

## 0. 目标

`npx orbit-mesh` 起一个进程，浏览器打开就是 D5 那个界面，只不过数据来自**真实的 Codex**。
这一层要证明：事件能实时推到前端、断线能补、关停不留孤儿进程。

---

## 1. 结构

```text
apps/server/
├── src/
│   ├── index.ts        # 入口：解析参数 -> boot -> listen
│   ├── config.ts       # 配置 schema + 默认值
│   ├── boot.ts         # 组装 adapter / registry / router / dispatcher / bus
│   ├── ws.ts           # /ws：帧协议、补洞、心跳
│   ├── http.ts         # /api/*、静态资源
│   └── views.ts        # SeatView / TaskView 投影（与 web 的类型同源）
└── test/
    ├── ws.test.ts      # 用 FakeAdapter 起真服务，跑完整帧协议
    └── boot.test.ts
```

依赖：fastify、@fastify/websocket、@fastify/static、pino。

**类型同源**：`SeatView` / `TaskView` / 帧类型迁到 `@orbit/protocol`，web 与 server 都从那里引，
禁止各写一份（D5 现在把 `ServerFrame` 放在 `apps/web/src/transport/types.ts`，C1 要搬走）。

---

## 2. 配置

```jsonc
{
  "server": { "host": "127.0.0.1", "port": 53290, "token": "auto" },
  "harnesses": {
    "codex":  { "command": "npx", "args": ["-y", "@zed-industries/codex-acp"] },
    "hermes": { "command": "hermes", "args": ["acp"] }
  },
  "seats": [
    { "seatId": "agent://codex/lead",      "harness": "codex",  "cwd": "/path/to/repo", "role": "lead" },
    { "seatId": "agent://hermes/worker-1", "harness": "hermes", "cwd": "/path/to/repo", "role": "worker" }
  ],
  "dispatcher": { "globalConcurrency": 4, "maxQueuePerSeat": 8 }
}
```

加载顺序：`--config` 参数 → `./orbit.config.json` → `~/.orbit/config.json`。
缺 seat 的 harness 未配置时，**跳过并告警**，不要让整个进程起不来。

---

## 3. 启动序列（顺序不能乱）

```text
1. 加载配置、建 adapter 实例（每个 harness 一个 AcpAdapter）
2. probe() 每个 harness —— 失败只标记 unavailable，不阻塞启动
3. createSeat() 每个可用 seat —— 失败记 offline
4. 注册到 SeatRegistry，设 lead
5. 装 ws 路由、静态资源
6. listen，打印带 token 的访问 URL
```

关闭序列（SIGINT/SIGTERM）：停止调度（拒新任务）→ cancel 所有 running → dispose 所有 seat → 关 ws → 关进程。
**关停超时 10s，超时强杀子进程**——否则会出现"杀不掉的 codex 进程在后台继续烧 token"。

---

## 4. WS 帧协议

沿用 D5 冻结的 `v:1` 信封，**新增两帧**（都是 additive）：

```ts
// 权威状态推送：任务状态由服务端裁决，UI 不得自行推断
| { v: 1; seq: number; type: "task"; payload: TaskView }
// 座位状态变化（新建/离线/换帅）
| { v: 1; seq: number; type: "seat"; payload: SeatView }
```

**为什么需要 `task` 帧**：D5 目前从 `run.started` 之类的事件里推导任务状态，但有三类变化没有对应 AgentEvent——
排队中、排队时被取消、deadline 超时。缺了它，前端会出现"服务端已取消、界面还在转圈"。
原则：**事件流负责叙事（文本/工具/动画），状态帧负责真相**。

---

## 5. 断线与补洞

- 连接建立 → 先发 `snapshot`（seats + tasks + lastSeq），再开始推增量
- 客户端带 `resume{lastSeq}` → 服务端 `bus.replayFrom(lastSeq)`
  - 能补上 → 直接补帧，`hello.resumed = true`
  - 补不上（`truncated`）→ 重发 `snapshot`，`resumed = false`
- 心跳：服务端 20s ping，客户端 25s 未收到任何帧则重连（指数退避 0.5s→5s，封顶）

---

## 6. 用户消息的路径（重要设计）

用户在输入框发的文字**不是**"派活任务"，也不该走 TaskRouter 的 lead 校验。但为了统一状态与取消，
C1 把它建模成一个 `from = "agent://user/console"` 的任务：`to = lead`、`parentTaskId = null`、`intent = "ask"`。

需要 `TaskRouter` 放行 `from` 为 console：加一个 `isConsoleSender(id)` 的判断，只对根任务生效。
这样"用户 → lead"和"lead → worker"共用同一条调度与事件链路，UI 不需要两套逻辑。

---

## 7. HTTP 路由

| 路由 | 用途 |
| --- | --- |
| `GET /healthz` | 进程存活 + seat 概览（给 supervisor 用，不鉴权） |
| `GET /api/state` | 当前 snapshot（调试用） |
| `POST /api/send` | 无 WS 时的兜底发送 |
| `GET /*` | 静态资源（构建后的 web），`/ws` 之外全部 fallback 到 index.html |

鉴权：默认只绑 `127.0.0.1`；启动生成一次性 token，URL 形如 `http://127.0.0.1:53290/?t=<token>`，
WS 握手校验 token。token 不落日志。

---

## 8. 日志与脱敏

- pino，结构化；每条带 `seatId` / `taskId`
- **prompt 与模型输出只记长度与前 80 字符**，不记全文（和 A2 的约定一致）
- 事件流不进日志（量太大），只进 bus

---

## 9. 任务清单

| # | 任务 | 验收 |
| --- | --- | --- |
| **C1-0** | 修 D5 的 1 个阻塞 + 5 个 P2（审批等待、空 SYSTEM 气泡、残留圆点、reduced-motion 覆盖、均衡器改 transform、任务图连线） | 截图对比 |
| **C1-1** | 帧与视图类型迁到 `@orbit/protocol` | web 改引用后构建通过 |
| **C1-2** | config + boot（含 probe 容错） | 缺 harness 时只告警 |
| **C1-3** | ws 帧协议 + snapshot | 用 FakeAdapter 起的服务，收到 snapshot 与增量 |
| **C1-4** | resume 补洞 + truncated 回退 | 断 3s 重连，事件无缺口无重复 |
| **C1-5** | 用户消息 → console 任务 → lead | 发一句话，收到 lead 的文本流 |
| **C1-6** | task/seat 权威帧 | 排队任务被取消，UI 立刻变灰 |
| **C1-7** | 静态托管 + token + 启动打印 | 浏览器打开即用 |
| **C1-8** | 关停：10s 超时强杀 | 关停后 `pgrep` 无残留子进程 |

---

## 10. 验收

```bash
npm test               # 全仓绿
npm run typecheck
node apps/server/dist/index.js --config ./orbit.config.json
```

两条端到端：
1. **假 adapter**：起服务 → 浏览器看到三个场景中的真实帧流（不是脚本）→ 断网 3s 重连 → 状态一致
2. **真 Codex**：配置 `codex-acp` → 发一句话 → 流式返回 → 关停后无残留进程

第 2 条如果因为环境跑不起来（沙箱/鉴权），必须在验收记录里写明原因，不能默默跳过。

---

## 11. 我审查时会盯的点

1. 关停是否真的杀干净（`pgrep -P` 逐个核）
2. snapshot 与增量之间是否有竞态（先 snapshot 后订阅会丢帧；必须"先订阅进缓冲，再 snapshot，再放缓冲"）
3. `seq` 是谁分配的（必须 bus 单一来源，不能 server 和 bus 各分一套）
4. 用户消息是否真的走统一链路（而不是绕过 dispatcher 直接 prompt）
5. 未配置的 harness 是否让进程崩掉
6. token 是否出现在日志/终端历史里
7. WS 客户端断开后，正在跑的任务是否照常（不该被取消）
8. 并发连接数（v1 单连接即可，多开标签页要不要共用一路订阅）

---

## 12. C1 之后

只剩 C2：把 `mesh.delegate` 等工具以 MCP 形式挂进 lead 的 `session/new.mcpServers`，
让主 Agent 真的能派活。那需要给 `SeatSpec` 增加 `mcpServers`，并在 A5 的 `createSeat` 里透传——
这是 M0a 的最后一块拼图。
