# Orbit Mesh — 跨 Harness Agent 通信与编排平台（设计方案 v0.2）

- 日期：2026-10-31
- 状态：已定稿待开工（决策 D1–D4 已锁定）
- 变更：v0.2 引入 ACP 分层策略；锁定 Hermes = NousResearch/hermes-agent；主 Agent 支持随时移交
- 作者：Orbit Mesh 项目组
- 目标读者：产品 / 前端 / 后端 / Agent 集成工程师

---

## 1. 一句话定义

Orbit Mesh 是一个**本地优先的 Agent 总线**：把一个 Agent 指定为"指挥者"，让它通过统一协议把任务派给运行在不同 Harness（Claude Code / Codex / DeepSeek Harness / OpenClaw / OpenCode / Hermes）里的其它 Agent；用户在一个前端里对话、编排，并实时看到谁在干活、谁在空闲、任务如何在它们之间流动。

---

## 2. 目标与非目标

### 2.1 目标（v1）

| # | 目标 | 可验收的判据 |
| --- | --- | --- |
| G1 | 跨 Harness 双向通信 | 主 Agent 在 Claude Code 里，子 Agent 在 DeepSeek Harness 里，任务能派下去、结果能回来 |
| G2 | 同 Harness 内也能编排 | 两个 Codex 座位之间同样走 mesh，不依赖各家的原生 subagent |
| G3 | 主 Agent 零改造 | 不修改 harness 源码，只通过 MCP 工具 + 系统提示注入获得派活能力 |
| G4 | 舰队状态一眼可见 | 侧边栏每个 seat 处于 working / idle / waiting / error / offline 之一，延迟 < 1s |
| G5 | 派活有动效表达 | 派单、接单、回报、失败四种事件各有明确动效，60fps 不掉帧 |
| G6 | 本地优先、可扩展 | 单机 `npx orbit-mesh` 即可跑；架构预留多机 relay |

### 2.2 非目标（v1 明确不做）

- 不做模型推理/路由服务（不自建 LLM 网关）。
- 不重写任何 Harness 的 TUI，不复刻它们的交互。
- 不做公网多租户 SaaS、不做账号体系。
- 不做"自动无限递归派活"——默认有深度与预算上限。

---

## 3. 五条设计原则

- **P1 旁挂而非包裹。** mesh 是 sidecar，不是 wrapper。各 Harness 保留自己的登录、权限、UX；mesh 只通过它们原生的 I/O（CLI stdio / HTTP+SSE / WebSocket / JSON-RPC）挂上去。
- **P2 一切皆事件。** 所有 adapter 把各自协议归一化成同一条 `AgentEvent` 流。前端只认事件，永远不认 harness。
- **P3 Agent 身份 = Seat（座位）。** 一个 seat = `(harness, 工作目录, 模型, 名字)`，拥有稳定 URL：`agent://codex/worker-1`。主 Agent 也是一个 seat，只是多了编排工具。
- **P4 主 Agent 不改代码，只拿工具。** 派活能力以 MCP 工具组 `mesh.*` 形式注入，任何支持 MCP 的 harness 都能当主 Agent。
- **P5 单飞约束。** 一个 seat 同时只跑一个 run，其余任务进调度队列。这避免了绝大多数 harness 的会话串扰。

---

## 4. 总体架构

```mermaid
flowchart LR
  subgraph UI["前端 (React SPA)"]
    Chat["主 Agent 对话区"]
    Rail["Harness 侧边栏"]
    Graph["任务图 / 审批收件箱"]
  end

  subgraph Core["Orbit Mesh 核心 (Node daemon)"]
    WS["WS Hub"]
    Router["任务路由 + 调度器"]
    Store[("SQLite 事件库")]
    MCP["MCP Server (mesh.*)"]
  end

  subgraph Adapters["适配层"]
    A1["claude-code"]
    A2["codex"]
    A3["dsh"]
    A4["openclaw"]
    A5["opencode"]
    A6["hermes"]
  end

  subgraph Harness["真实 Harness 进程/服务"]
    H1["claude -p (jsonl)"]
    H2["codex exec --json"]
    H3["dsh headless / dsh web"]
    H4["OpenClaw gateway WS"]
    H5["opencode serve"]
    H6["hermes CLI"]
  end

  Chat <--> WS
  Rail <--> WS
  Graph <--> WS
  WS <--> Router
  Router <--> Store
  Router <--> MCP
  Router <--> Adapters
  Adapters --> Harness
  MCP -.->|注入到主 Agent| H1
```

### 4.1 组件职责

| 组件 | 职责 | 关键约束 |
| --- | --- | --- |
| WS Hub | 向前端广播事件、接收用户输入 | 单连接多路复用，事件带 `seq` 用于补洞 |
| Router / Scheduler | 任务分派、队列、超时、重试、防环 | 每个 seat 单飞；全局并发上限 |
| Store | 事件溯源（append-only）+ 物化视图 | 冷启动可完整回放会话 |
| MCP Server | 把 `mesh.*` 工具暴露给任意主 Agent | stdio 与 streamable-http 双模式 |
| Adapters | 各 Harness 的协议翻译 | 只做翻译，不含业务逻辑 |

### 4.2 两种接入模式（关键）

| 模式 | 谁拥有进程 | 适用 | 能力 |
| --- | --- | --- | --- |
| **托管（Managed）** | mesh 拉起 subprocess / 连服务 | 子 Agent、无人值守任务 | 全量：启停、中断、流式、恢复 |
| **挂载（Attached）** | 用户自己开着的窗口/会话 | 用户已有的主 Agent | 受限：只能收发消息，不能改配置 |

> 这条区分很重要：它让"用户正在用的 Claude Code 窗口"也能当主 Agent，而不必由 mesh 重新拉起一个。

---

## 5. 接入层：Adapter 契约

### 5.0 分层策略：ACP 优先（v0.2 新增）

调研六家时发现一个关键事实：其中四家可以直接或间接讲 **ACP（Agent Client Protocol）**——一个基于 JSON-RPC/stdio 的 Host↔Agent 标准，原生提供流式消息、工具调用、文件 diff、权限审批与会话恢复。

| Harness | ACP 形态 | 证据（已核实） |
| --- | --- | --- |
| Hermes | 原生 `hermes acp` / `hermes-acp` / `python -m acp_adapter` | 官方文档 ACP Host Integration |
| Claude Code | `@zed-industries/claude-code-acp` @ 0.16.2 | npm registry |
| Codex | `codex-acp` @ 1.11.0、`@zed-industries/codex-acp` @ 0.16.0 | npm registry |
| OpenCode | 待验证（已确认 `opencode serve`） | — |

意义：**一套 `AcpAdapter` 覆盖半个舰队**。而且 ACP 的 `session/new` 允许 host 自带 MCP servers——`mesh.*` 工具可以按会话注入，不必改任何 harness 的配置文件。这是整个方案最大的成本杠杆。

三层策略，按 `probe()` 结果逐级降级：

| 层 | 协议 | 覆盖 | 实现成本 |
| --- | --- | --- | --- |
| **T1 ACP** | JSON-RPC / stdio | Hermes、Claude Code、Codex（+ 可能的 OpenCode） | 一套实现，四处复用 |
| **T2 原生服务** | HTTP+SSE / WS / CLI JSONL | OpenCode serve、OpenClaw gateway、DSH headless/web | 每家一个薄适配 |
| **T3 PTY** | 屏幕解析 | 仅兜底 | 高维护，状态判定禁用 |

### 5.1 接口

```ts
export type HarnessKind =
  | "claude-code" | "codex" | "dsh" | "openclaw" | "opencode" | "hermes";

export interface AgentAdapter {
  readonly kind: HarnessKind;
  /** 启动握手：探测 CLI 版本、可用开关、鉴权状态。结果落库，防止文档漂移。 */
  probe(): Promise<HarnessCapabilities>;
  /** 创建/恢复一个座位 */
  createSeat(spec: SeatSpec): Promise<SeatHandle>;
  /** 提交一次任务，返回可订阅的 run */
  submit(seat: SeatHandle, task: TaskEnvelope): Promise<RunHandle>;
  interrupt(run: RunHandle, reason: string): Promise<void>;
  health(seat: SeatHandle): Promise<SeatHealth>;
  dispose(seat: SeatHandle, opts?: { keepSession?: boolean }): Promise<void>;
}

export interface HarnessCapabilities {
  streaming: boolean;        // 是否逐 token
  resume: boolean;           // 是否支持恢复会话
  interrupt: boolean;        // 是否可中断
  approvals: "native" | "auto" | "none";
  structuredReport: boolean; // 能否可靠拿到结构化回报
  transport: "cli-jsonl" | "http+sse" | "ws" | "jsonrpc" | "pty";
  verifiedAt: string;        // 实测日期
}
```

### 5.2 统一事件

```ts
export type AgentEvent =
  | { type: "seat.ready";  seatId: string; sessionRef?: string }
  | { type: "run.started"; runId: string; taskId: string }
  | { type: "text.delta";  runId: string; text: string }
  | { type: "tool.call";   runId: string; name: string; input: unknown }
  | { type: "tool.result"; runId: string; name: string; ok: boolean }
  | { type: "approval.requested"; runId: string; id: string; title: string; detail: string }
  | { type: "report";      runId: string; report: AgentReport }
  | { type: "run.finished";runId: string; status: RunStatus; usage?: Usage }
  | { type: "adapter.warn";code: string; message: string };
```

前端的"谁在干活"完全由这几条事件推导：
`run.started → working`，`approval.requested → waiting`，`run.finished → idle`，进程退出 → `offline`。不轮询。

### 5.3 六种 Harness 的接入矩阵

> 标注 ⚠️ 的条目需在 M0 用本机 `--help` 实测确认；这是本方案的**硬前置**，不允许凭记忆实现。

| Harness | 首选接入 | 传输 | 流式 | 恢复 | 备注 |
| --- | --- | --- | --- | --- | --- |
| **Claude Code** | `claude -p --output-format stream-json --input-format stream-json --verbose`；或 `@anthropic-ai/claude-agent-sdk` | cli-jsonl | ✅ | `--resume <id>` ⚠️ | 最成熟；hooks 可拿工具级事件；需隔离其原生 Task 子代理 |
| **Codex** | `codex exec --json`（JSONL）；深接 `codex app-server`（JSON-RPC） | cli-jsonl / jsonrpc | ✅ | `codex exec resume` ⚠️ | 先用 exec，协议稳定后再上 app-server |
| **DeepSeek Harness** | `dsh headless "<task>"`（一次性）；`dsh web`（HTTP+WS，token 鉴权）；插件 SDK | cli / http+ws | ✅ | 会话落 `~/.dsh/sessions` | 本机已验证 CLI 存在；web 端点 401，需带 token |
| **OpenClaw** | gateway WS（`sessions.spawn` / `sessions.send`）；plugin SDK | ws | ✅ | ✅ | 与 mesh 的 subagent 语义重叠，做桥接而非替换 |
| **OpenCode** | `opencode serve` + REST/SSE `/event`；`@opencode-ai/sdk` | http+sse | ✅ | sessionId ⚠️ | 最"服务化"，接入成本最低 |
| **Hermes** | 首选 ACP：`hermes acp`（stdio JSON-RPC）；兜底 OpenAI 兼容 API：`hermes gateway` → `:8642/v1`（含 `/v1/runs` + SSE） | jsonrpc / http+sse | ✅ | ✅ ACP session/load | NousResearch/hermes-agent，MIT；ACP 工具集含 `delegate_task` |
| 兜底 | PTY + 屏幕解析 | pty | ❌ | ❌ | 仅当某 harness 无任何程序化接口时使用；脆弱，必须隔离 |

### 5.4 兜底策略（PTY）

给每个 adapter 定义能力降级链：`原生协议 → CLI JSONL → PTY`。
PTY 模式必须：注入可识别的哨兵标记（如 `<<<MESH:BEGIN>>>`），剥离 ANSI 后提取最后一段，并用"最后一行是否出现提示符"判断空闲。**PTY 只用于显示与兜底发送，不用于状态判定。**

---

## 6. 协议层

### 6.1 任务信封

```json
{
  "taskId": "tsk_01J9X...",
  "parentTaskId": "tsk_01J9W...",
  "from": "agent://claude-code/main",
  "to": "agent://codex/worker-1",
  "intent": "delegate",
  "goal": "跑通后端单测并修复失败用例",
  "context": { "repo": "/path/to/repo", "branch": "feat/x", "notes": "优先修 flaky" },
  "constraints": {
    "cwd": "/path/to/repo",
    "deadlineMs": 900000,
    "maxHops": 2,
    "tokenBudget": 120000,
    "allowedTools": ["bash", "edit", "read"]
  },
  "idempotencyKey": "hash(from,to,goal,parentTaskId)",
  "createdAt": "2026-10-31T10:00:00+08:00"
}
```

### 6.2 任务状态机

```mermaid
stateDiagram-v2
  [*] --> queued
  queued --> dispatched: 调度器出队
  dispatched --> running: run.started
  running --> waiting: 需要审批/澄清
  waiting --> running: 用户/主 Agent 回应
  running --> done: 收到 report
  running --> failed: 进程退出/超时
  running --> cancelled: 主 Agent 取消
  done --> reported: 回报已投递主 Agent
  failed --> reported
  cancelled --> reported
  reported --> [*]
```

### 6.3 报告契约

```ts
export interface AgentReport {
  status: "done" | "partial" | "blocked" | "failed";
  summary: string;                        // ≤3 行，给主 Agent 读
  evidence: string[];                     // 命令输出摘要 / 文件路径 / 链接
  artifacts: { path: string; kind: string }[];
  openQuestions?: string[];
  nextSuggestions?: string[];
}
```

三级提取，逐级降级：

1. **MCP 工具**（最可靠）：给子 Agent 也注入 `mesh.report`，任务结束时主动调用。
2. **结构化块**：要求子 Agent 最后输出一个以 `report` 为语言标记的围栏代码块，内含 JSON；正则提取 + Zod 校验。
3. **LLM 抽取**（兜底）：把最后一条助手消息喂给轻量模型抽字段，标记 `confidence: low`。

### 6.4 防环 / 幂等 / 预算

- `maxHops` 默认 2，全局 `maxDepth` = 3；超限直接拒绝并回报 `blocked`。
- 每次派活签一个短期 delegation token，携带祖先链；路由时检测环。
- `idempotencyKey` 去重：同一父任务重复派活只建一次。
- 每个顶层任务有 token 预算与墙钟超时，超时先 `interrupt`，再 `SIGKILL`。

---

## 7. 主 Agent 如何"派活"

### 7.1 工具集

| 工具 | 参数 | 语义 |
| --- | --- | --- |
| `mesh.list_agents` | — | 返回所有 seat 的 URL、harness、状态、当前任务，供主 Agent 决策 |
| `mesh.delegate` | `to, goal, context, constraints, wait` | 派活。`wait=false` 立即返回 taskId，`wait=true` 阻塞到有结果 |
| `mesh.ask` | `to, question` | 轻量问答，不入任务图 |
| `mesh.status` | `taskId` | 查进度、看子 Agent 的最近输出 |
| `mesh.cancel` | `taskId` | 取消 |
| `mesh.report` | `taskId, status, summary, evidence` | **给子 Agent 用**，回报契约 |

### 7.2 注入方式（按 harness）

| Harness | MCP 注入 | 系统提示追加 |
| --- | --- | --- |
| Claude Code | `--mcp-config` / 项目 `.mcp.json` ⚠️ | `--append-system-prompt` ⚠️ |
| Codex | `codex mcp add` 或 config.toml `[mcp_servers]` ⚠️ | 项目级 instructions |
| DSH | profile 配置中的 MCP 条目 / 插件 | 插件注入 |
| OpenClaw | 插件注册 | 插件注入 |
| OpenCode | `opencode.json` 的 `mcp` 字段 ⚠️ | 项目 agents 配置 |
| Hermes | 待定 | 待定 |

### 7.3 注入的提示词片段（示意）

```text
你是本 mesh 的主 Agent。用户给你的目标如果更适合由别的 Agent 执行，
请用 mesh.list_agents 查看舰队，再用 mesh.delegate 派活。
派活时 goal 必须自包含：写清验收标准、工作目录、禁止事项。
子 Agent 的回报会以任务消息形式回到你这里；你负责汇总、质检、必要时返工。
不要无休止派活：同一目标最多回溯 2 层。
```

> 这段提示词是产品的一部分，需要随版本演进并用评测集回归（派活率、返工率、平均跳数）。

---

## 8. 前端设计

### 8.1 布局

```text
┌──────────────────┬────────────────────────────────────┬────────────────────┐
│  Harness Rail    │   主 Agent 对话区                    │  Task Graph        │
│  264px           │   flex                              │  320px             │
│                  │                                     │                    │
│  Claude Code  ◐  │   [你] 让 codex 把单测跑绿            │        main        │
│    · main        │   [main] 好，我派给 codex/worker-1    │         ├─ codex-1 │
│  Codex        ●  │   ┌─ 派活卡 ────────────────────┐    │         └─ claude-2│
│    · worker-1    │   │ → codex/worker-1 · 运行中 42s│    │                    │
│  DSH          ○  │   │ ▸ 展开实时输出                │    │   [审批收件箱]      │
│  OpenClaw     ○  │   └────────────────────────────┘    │   ⚠ 1 项待处理      │
│  OpenCode     ○  │   [codex-1] 12/12 通过，已修复 3 处… │                    │
│  Hermes       ✕  │                                     │                    │
└──────────────────┴────────────────────────────────────┴────────────────────┘
```

### 8.2 状态语义（配色 + 动效）

| 状态 | 视觉 | 动效 | 判定来源 |
| --- | --- | --- | --- |
| `working` | 实心环 + 品牌色发光 | 呼吸 1.8s 循环 + 三段均衡器 | 有活跃 run |
| `idle` | 半透明实心点 | 无 | 无活跃 run |
| `waiting` | 琥珀色环 | 2s 脉冲，强度低 | 有 pending approval |
| `error` | 红色点 + 感叹 | 单次 180ms 抖动 | run 失败 |
| `offline` | 空心灰环 | 无 | 进程/连接已断 |

### 8.3 动效规格（派活是核心体验）

| 场景 | 动效描述 | 时长 / 缓动 |
| --- | --- | --- |
| 派活·同 harness | 光点自主 Agent 卡片边缘沿短弧飞向目标 seat | 240ms，`cubic-bezier(.22,1,.36,1)` |
| 派活·跨 harness | 光点先飞到中央 Mesh 节点"跃迁"，再飞向目标 | 520ms，中段 180ms 处节点闪一次 |
| 接单 | 目标环外扩 2 次，随后切 `working` 呼吸 | 400ms ×2 |
| 干活中 | 环形 conic-gradient 缓慢旋转 + 均衡器跳动 | 1.8s 循环，三柱 60ms 错峰 |
| 回报 | 反向光点（青色）+ 聊天区报告卡弹性入场 | 360ms，`spring(stiffness 260, damping 24)` |
| 失败 | 卡片红边 + 抖动一次 + 连接线断裂 | 180ms，位移 ±3px |
| 并发多单 | 光点按 60ms 错峰发射，最多 8 个；超出合并为一次爆点 | — |
| 降级 | `prefers-reduced-motion`：150ms 淡入，无位移 | — |

**实现要点**

- 单独一层绝对定位 `SVG overlay`（`pointer-events: none`），坐标来自 `getBoundingClientRect` + `ResizeObserver`；只动 `transform` / `opacity`。
- 卡片重排用 Framer Motion 的 `layoutId`，不做手工 FLIP。
- 动画队列与事件队列解耦：事件到达即入队，动画按"最小时长"节流，避免事件风暴把界面刷爆。
- 每个动画都有 `idle → running → done` 三态，动画被中断时必须复位（这是最常见的 bug 源）。

### 8.4 其余交互

- **派活卡**：内联在主 Agent 对话里，可展开看子 Agent 的实时输出（复用同一 `AgentEvent` 流）。
- **审批收件箱**：各 harness 的权限请求归一成统一卡片（命令 + 风险等级 + 批准/拒绝 + 记住选择）。
- **任务图**：React Flow 渲染 DAG，节点 = seat，边 = task，边上有流动粒子表示进行中。
- **回放**：基于事件溯源，可拖时间轴重放一次编排。

---

## 9. 数据与持久化

```sql
agents(id, kind, label, cwd, model, created_at)
seats(id, agent_id, session_ref, status, last_seen_at, capabilities_json)
tasks(id, parent_id, from_seat, to_seat, intent, goal, state,
      deadline_at, budget_json, created_at, finished_at)
runs(id, task_id, seat_id, status, started_at, finished_at, usage_json)
events(id, run_id, seat_id, seq, type, payload_json, at)   -- append-only
reports(id, task_id, status, summary, evidence_json, artifacts_json, confidence)
approvals(id, run_id, kind, payload_json, decision, decided_at)
```

**恢复策略**：daemon 重启后，`queued` 重投，`running` 先尝试 `resume`，失败则标记 `interrupted` 并把已知上下文交回主 Agent 决策。事件表是唯一真相，其余表都是可重建的物化视图。

---

## 10. 技术栈与仓库结构

```text
orbit-mesh/
├── apps/
│   ├── server/       # Fastify + WS + MCP server + scheduler
│   └── web/          # React + Vite
├── packages/
│   ├── protocol/     # Zod schema、信封、事件、状态机（前后端共享）
│   ├── store/        # Drizzle + SQLite
│   ├── adapter-claude-code/  adapter-codex/  adapter-dsh/
│   ├── adapter-openclaw/     adapter-opencode/ adapter-hermes/
│   └── adapter-sdk/          # AgentAdapter 基类、ACP 客户端、契约测试工具
└── docs/plans/
```

- 语言：TypeScript 5.9 strict（暂钉 5.x，TS 7 待生态验证后升级），Node 20+（本机 20.20.1 已验），**npm workspaces**（要求 npm ≥ 11，见下）。
- 服务端：Fastify 5 + @fastify/websocket、Zod、Drizzle + better-sqlite3、pino。
- 适配器：`node:child_process` + readline 解析 JSONL；`undici` + SSE 连 OpenCode；`ws` 连 OpenClaw。
- MCP：`@modelcontextprotocol/sdk`（stdio + streamable-http 双模式）。
- 前端：React 19 + Vite + Tailwind v4 + shadcn/ui + TanStack Query + Framer Motion + @xyflow/react。
- 桌面壳：暂不做。先 `npx orbit-mesh` 起本地 web；确有需要再套 Tauri。

> **工具链实测记录（2026-10-31）**：npm 10.8.2 在解析 vitest 5 的 peer 依赖时崩溃
> （`Cannot read properties of null (reading 'edgesOut')`，arborist 缺陷），npm 11.21.1 正常。
> pnpm 经 corepack 需写 `~/.cache/node/corepack`，在受限沙箱下 EPERM。
> 因此仓库统一用 npm workspaces，并在 `.npmrc` 把 cache 指到工作区内，保证可复现。

---

## 11. 里程碑与验收

### M0 · 打通两跳（约 3–4 天）

拆成两小步，先同协议、再跨协议：

- **M0a（1–2 天）ACP 双跳**：server 骨架 + protocol + `AcpAdapter`。主 Agent = Claude Code（经 `claude-code-acp`），子 Agent = Hermes（`hermes acp`）。两者共用一套 adapter，最快跑通链路。
- **M0b（1–2 天）跨协议**：加入 DSH `headless`（T2 层），证明"非 ACP 的 harness 同样能进 mesh"，抽象不过度拟合 ACP。

**验收**：在 UI 里对主 Agent 说"让 Hermes 那边跑一下 `pnpm test`"，主 Agent 调 `mesh.delegate`，卡片飞到 Hermes 座位，跑完回报，主 Agent 汇总；再把目标换成 DSH 座位重复一次。侧栏状态与动效全程正确，刷新页面不丢状态。

### M1 · 覆盖主流四家（约 1 周）

Codex + OpenCode adapter；任务图；审批收件箱；事件回放；崩溃恢复。

### M2 · 补齐生态（约 1 周）

OpenClaw + Hermes；挂载模式（接管用户已开的会话）；多机 relay 雏形。

### M3 · 打磨

动效精修与降级；成本/用量面板；录制回放做回归；文档与上手引导。

---

## 12. 风险与对策

| 风险 | 影响 | 对策 |
| --- | --- | --- |
| 各家 CLI 参数漂移 | adapter 静默失效 | `probe()` 启动自检 + 版本钉住 + 录制回放的契约测试 |
| 鉴权/额度不可用 | 子 Agent 起不来 | 复用本机已登录凭据；派活前 preflight 校验 |
| 并发触发限流 | 429、任务堆积 | 全局调度队列 + 每 harness 并发上限 + 指数退避 |
| 无限递归派活 | 成本爆炸 | maxHops / maxDepth / token 预算 / 墙钟超时四道闸 |
| 审批卡死 | 子 Agent 停滞 | 统一收件箱 + 超时默认策略 + 通知 |
| PTY 解析脆弱 | 状态误判 | 仅兜底；状态判定永不依赖 PTY |
| 与原生 subagent 打架 | 重复派活 | mesh 座位独立 session，禁用 harness 原生派生 |
| 动效拖垮性能 | 掉帧、卡顿 | 单一 overlay 层、只动 transform、事件节流、reduced-motion |

---

## 13. 待拍板决策

| # | 决策 | 结论（2026-10-31 锁定） |
| --- | --- | --- |
| D1 | Hermes 指哪个项目 | ✅ NousResearch/hermes-agent（MIT，Python）。原生 ACP：`hermes acp` |
| D2 | 主 Agent 的归属 | ✅ 随时可移交。任一 seat 都能被提升为主，UI 一键换帅；主身份是 `mesh 元数据`，不是 harness 属性 |
| D3 | 部署形态 | ✅ 单机本地。协议层保留 relay 抽象（`transport: local | remote`），M2 再接局域网 |
| D4 | 子 Agent 通信拓扑 | ✅ 星型（主↔子）。任务图只允许单一根节点；网状留到 M3 |
| D5 | 前端形态 | ✅ 浏览器 localhost 起步（`npx orbit-mesh`），M3 评估 Tauri |

> **D2 的实现含义**：主 Agent 不是"某个 harness 的某种模式"，而是 seat 上的一个标记位 `role: "lead" | "worker"`。
> mesh 只给 lead 注入 `mesh.delegate` 等编排工具；移交 = 改标记 + 重新注入工具，会话本身不变。
> 这也意味着同一时刻可以有多个 lead（多线程指挥），UI 用不同颜色的"指挥棒"图标区分——v1 先限制为单 lead，避免歧义。

---

## 14. 下一步

1. 确认 §13 的 D1–D5（尤其 D1 Hermes 与 D2 主 Agent 形态）。
2. 进入实现计划阶段：把 M0 拆成 2–5 分钟的 TDD 任务（含每个 adapter 的 `--help` 实测任务）。
3. 先做一个**动效原型页**（假数据驱动），把派活/接单/回报三套动效定稿，再接真数据。
