# A5 规格 — AgentAdapter 契约与 AcpAdapter

- 日期：2026-10-31
- 模块：`packages/adapter-sdk/src/adapter/`（契约）+ `packages/adapter-acp`（实现）
- 前置：A4 通过（含 Q1–Q4 修复）
- 交付物：第一个**能被 Broker 直接使用**的 adapter。过了这一层，B 层不再出现任何 ACP 词汇

---

## 0. 定位

A2–A4 是"一套 ACP 实现"，A5 是"一个 harness 插件"。
Hermes / Claude Code / Codex 都走同一个 `AcpAdapter`，差异只在 `HarnessProfile`（启动命令与少量怪癖）。
这也是 M0a 的落地点：三个 harness 一份代码。

---

## 1. AgentAdapter 契约

放在 `@orbit/adapter-sdk`，与具体 harness 无关：

```ts
export interface SeatSpec {
  seatId: string;            // agent://hermes/worker-1
  harness: HarnessKind;
  cwd: string;               // 绝对路径
  label?: string;
  env?: Record<string, string>;
  role?: "lead" | "worker";
}

export interface HarnessCapabilities {
  streaming: boolean;
  resume: boolean;
  interrupt: boolean;
  approvals: "native" | "auto" | "none";
  structuredReport: boolean;
  transport: "jsonrpc" | "cli-jsonl" | "http+sse" | "ws" | "pty";
  verifiedAt: string;        // ISO 时间，probe 时刷新
}

export interface SeatHealth {
  alive: boolean;
  status: SeatStatus;        // idle | working | waiting | error | offline
  lastSeenAt: string;
}

export interface RunHandle {
  runId: string;
  taskId: string;
  seatId: string;
  done: Promise<RunOutcome>;         // 一定 settle，绝不挂起
}

export interface RunOutcome {
  status: RunStatus;
  error?: string;
  eventCount: number;
}

export interface AgentAdapter {
  readonly kind: HarnessKind | "acp";
  probe(): Promise<HarnessCapabilities>;
  createSeat(spec: SeatSpec): Promise<SeatHandle>;
  submit(seat: SeatHandle, task: TaskEnvelope): Promise<RunHandle>;
  interrupt(run: RunHandle, reason: string): Promise<void>;
  health(seat: SeatHandle): Promise<SeatHealth>;
  dispose(seat: SeatHandle): Promise<void>;
  /** 事件出口：adapter 不自己推送，由 Broker 注入 */
  onEvent(sink: (event: AgentEvent) => void): void;
}
```

**三条硬约束**：

- `done` 必须在任何路径上 settle（正常 / 报错 / 进程崩溃 / interrupt / dispose）。
- `submit` 对同一 seat 并发调用 → 抛 `SeatBusyError`（排队是 B1 调度器的职责，不是 adapter 的）。
- `dispose` 后调用任何方法都立即抛 `SeatDisposedError`，不静默。

---

## 2. AcpAdapter 结构

```ts
export interface HarnessProfile {
  kind: HarnessKind;              // "hermes" | "claude-code" | "codex"
  command: string;                // 绝对路径或 npx
  args: string[];
  env?: Record<string, string>;
  /** 该 harness 的已知偏差，集中在此，不散落到逻辑里 */
  quirks?: {
    supportsSessionClose?: boolean;   // 默认 true
    reportsUsage?: boolean;           // 默认 true
    requiresAuth?: boolean;
  };
}

export class AcpAdapter implements AgentAdapter { … }
```

内部：`Map<seatId, { client: AcpClient; session: AcpSession; status: SeatStatus }>`。

---

## 3. 座位状态机

```text
created → ready → working → (idle | waiting | error) → offline
                    ↑            │
                    └── 下一个 task┘
```

- `createSeat` 成功 → 发 `seat.ready`，状态 `idle`
- `submit` → `working`；收到审批请求 → `waiting`；run 结束 → `idle` / `error`
- `onExit`（连接断开）→ `offline`，并把在途 run 以 `failed` 收尾
- `health()` 是**快照**，不触发重连；重连是 B 层的策略

---

## 4. renderPrompt 契约（本模块最重要的产品字符串）

任务信封 → prompt 文本。这是子 Agent 唯一能看到的指令，写不好会直接导致"回报质量差、派活跑偏"。

```ts
export function renderPrompt(task: TaskEnvelope, seat: SeatSpec): string;
```

模板（**用 golden test 锁死**）：

```text
# 任务
<task.goal>

# 环境
- 工作目录：<constraints.cwd ?? seat.cwd>
- 仓库：<context.repo ?? "未指定">
- 分支：<context.branch ?? "当前分支">

# 上下文
<context 其余键值，按 key 字典序，最多 20 条，超出截断并注明>

# 约束
- 时间预算：<deadlineMs/60000> 分钟
- 允许的工具：<allowedTools.join(", ") 或 "不限">
- 不要做：<constraints.forbid ?? "无">

# 交付要求
1. 完成后，最后一条消息必须包含一个 report 代码块，内容为 JSON：
   {"status":"done|partial|blocked|failed","summary":"3 行以内",
    "evidence":["命令输出摘要或文件路径"],"artifacts":[{"path":"...","kind":"..."}],
    "openQuestions":[],"nextSuggestions":[]}
2. 不要等待额外确认；必须由人决策时用 status="blocked" 并说明原因。
3. 不要修改与本任务无关的文件。
```

golden test 覆盖：最小信封、含 context、含 allowedTools、超长 context 截断、含特殊字符（引号/换行/中文）。

---

## 5. 能力探测映射

`probe()` = spawn → `initialize` → 读 `agentCapabilities` → 立刻关闭。

| ACP 字段（已核对 schema） | HarnessCapabilities |
| --- | --- |
| `agentCapabilities.loadSession` | `resume` |
| `agentCapabilities.promptCapabilities.image/audio` | 记录到 capabilities 扩展字段（v1 不用） |
| `agentCapabilities.mcpCapabilities` | 记录：能否注入 mesh 工具（B 层决定） |
| 恒定 | `streaming: true`、`interrupt: true`、`approvals: "native"`、`transport: "jsonrpc"` |
| 无法从协议得知 | `structuredReport: false`（靠 prompt 契约，不靠协议） |

`verifiedAt` 每次 probe 刷新。probe 失败不缓存，下次重试全量探测。

---

## 6. 错误与超时

| 场景 | 行为 |
| --- | --- |
| `session/prompt` 永不返回 | **不设传输超时**（A3 已解绑），由 B2 的 deadline 调 `interrupt` |
| `interrupt` 后 5s 无响应 | 强制 `session.cancel()` 兜底 + 发 `run.finished{cancelled}` |
| 进程崩溃 | `onExit` → 在途 run `failed`，seat `offline`，发 `adapter.warn{code:"acp.exit"}` |
| `createSeat` 超时（默认 15s） | 清理半成品 client，抛 `SeatCreateError` |
| 同一个 seat `dispose` 两次 | 幂等，第二次直接 resolve |

---

## 7. 任务清单

| # | 任务 | 验收 |
| --- | --- | --- |
| **A5-0** | 修 A4 的 Q1–Q4 + 夹具改名 + 回放加 schema 校验 | 评审给的 4 条探针进仓库 |
| **A5-1** | `AgentAdapter` 契约 + 错误类型（`SeatBusyError`/`SeatDisposedError`/`SeatCreateError`） | 纯类型 + 单测 |
| **A5-2** | `renderPrompt` + 5 条 golden | 快照锁死，改模板必须改快照 |
| **A5-3** | `AcpAdapter.probe` + 能力映射 | 对假 agent 的 `loadSession:false` 正确映射 |
| **A5-4** | `createSeat` / `dispose` | 幂等；失败清理；发 `seat.ready` |
| **A5-5** | `submit`：renderPrompt → prompt → 事件流 → `done` | 正常路径事件序列快照 |
| **A5-6** | `interrupt` + 5s 兜底 | `done` 一定 settle，状态 `cancelled` |
| **A5-7** | 崩溃路径：`onExit` → offline + failed + warn | kill 掉假 agent，断言三条都发生 |
| **A5-8** | 假 agent 端到端 + `codex-acp` 冒烟（可 skip） | 一次完整 submit 跑通 |

---

## 8. 验收

```bash
npm test          # 全仓绿
npm run typecheck  # 0 error
```

端到端断言（A5-8）：`createSeat → submit → 收到 run.started/text.delta/run.finished(ok) → done 解析为 ok`，
且 `health().status === "idle"`。

---

## 9. 我审查时会盯的点

1. `done` 是否存在不 settle 的路径（崩溃/中断/dispose/dispose 时在途）
2. `submit` 与 `interrupt` 竞态：interrupt 之后到达的 update 是否还被转发（应被 translator 的 I6 挡住）
3. `dispose` 后是否真的没有残留子进程（`ps` 或 `kill -0` 验证）
4. `renderPrompt` 是否把整个 context 无脑拼进去（注入风险：context 里可能有用户可控文本）
5. prompt 模板是否硬编码了 harness 差异（应该只依赖 envelope）
6. adapter 里有没有开始做排队/重试/任务路由（YAGNI）
7. `probe()` 是否真的关闭了探测用的子进程（否则每次探测泄漏一个进程）
8. `seat.ready` 是否在 seat 真正可用之后才发

---

## 10. 完成 A5 之后

B 层（调度器 + Broker）就可以开工了：它只依赖 `AgentAdapter` 与 `AgentEvent`，与 harness 无关。
M0a 的剩余工作量大约是全量的 40%：B1/B2/B3 + C1/C2/C3 + D1–D5。
