# B1 规格 — 编排核心（SeatRegistry + TaskRouter + Dispatcher + EventBus）

- 日期：2026-10-31
- 模块：`packages/orchestrator`（新包 `@orbit/orchestrator`）
- 前置：A5 通过（含 4 个 P2 修复）
- 交付物：**内存态**的编排核心。不落库、不开服务、不写 UI

---

## 0. 这一层要证明的事

A 层能"跑一个 Agent 的一个任务"。B1 要证明的是：**多个 Agent 之间，任务能派得下去、收得回来、卡不住**。

四个必须成立的行为：

1. 主 Agent 派活给子 Agent，子 Agent 干完，结果回到主 Agent（闭环）
2. 同一个 seat 不并发（并发请求排队，而不是报错给用户）
3. 链路有环、或超过跳数上限时，**立即拒绝**而不是跑到一半发现
4. 任务超时/被取消时，子孙任务一起停，不留下孤儿 Agent

---

## 1. 依赖边界（重要）

`@orbit/orchestrator` **只依赖** `@orbit/protocol` 与 `@orbit/adapter-sdk`，**不依赖** `@orbit/adapter-acp`。

测试全部用 `@orbit/adapter-sdk` 里新增的 `FakeAdapter`（内存实现，毫秒级、可编排延迟/报错/崩溃）。
这条约束保证：B 层永远不会长出"A 层实现细节"，也让 B1 的测试不依赖子进程。

---

## 2. 数据模型（内存）

```ts
interface SeatEntry {
  seatId: string;              // agent://codex/worker-1
  harness: HarnessKind;
  role: "lead" | "worker";
  adapterId: string;           // 注册时给的 adapter 实例名
  handle: SeatHandle;
  status: SeatStatus;          // 由事件推导 + adapter.health 校准
  lastSeenAt: string;
  capabilities?: HarnessCapabilities;
}

type TaskState =
  | "queued" | "dispatched" | "running"
  | "done" | "failed" | "cancelled" | "timeout";

interface TaskRecord {
  envelope: TaskEnvelope;
  parentTaskId: string | null;
  state: TaskState;
  runId?: string;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  resultText?: string;         // 子 Agent 的最后一段输出（原文）
  error?: string;
}
```

---

## 3. SeatRegistry

```ts
class SeatRegistry {
  registerAdapter(adapterId: string, adapter: AgentAdapter): void;
  addSeat(entry: SeatEntry): void;
  get(seatId: string): SeatEntry | undefined;
  list(): SeatEntry[];
  setRole(seatId: string, role: "lead" | "worker"): void;   // D2：随时移交
  setStatus(seatId: string, status: SeatStatus): void;
  /** 由 AgentEvent 推导，不轮询 */
  applyEvent(event: AgentEvent): void;
}
```

规则：同一时刻**只有一个 lead**（v1）。`setRole` 提升新 lead 时自动把旧的降为 worker，
并返回 `{ previousLead, newLead }` 供 UI 播 "换帅" 动效。

---

## 4. TaskRouter

```ts
createTask(input: {
  from: string; to: string;
  intent: Intent; goal: string;
  context?: Record<string, unknown>;
  constraints?: Partial<Constraints>;
  parentTaskId?: string | null;
}): TaskEnvelope
```

四条规则，全部在**建任务时**判定，不拖到执行中：

| 规则 | 行为 |
| --- | --- |
| 深度 | 沿 `parentTaskId` 上溯计数；`depth >= maxHops` → 抛 `HopLimitError(chain)`，错误信息带完整链路 |
| 环 | 上溯时若遇到 `to` 已在链路里 → 抛 `CycleError(chain)` |
| 幂等 | `idempotencyKey = sha1(from|to|goal|parentTaskId)`；命中已有任务直接返回旧信封 |
| 目标存在 | `to` 未注册 → 抛 `UnknownSeatError`；`from` 必须是 lead（v1） |

`deadlineAt = now + (constraints.deadlineMs ?? 15min)`，写进 task 记录，不写进信封（信封是协议，deadline 是调度概念）。

---

## 5. Dispatcher

```ts
class Dispatcher {
  submit(task: TaskRecord): Promise<RunHandle>;
  awaitResult(taskId: string, timeoutMs?: number): Promise<TaskResult>;
  cancel(taskId: string, reason: string): Promise<void>;
  stats(): { queued: number; running: number; seatsBusy: number };
}
```

调度规则：

- **每 seat 单飞**：用队列，不抛 `SeatBusyError`。`SeatBusyError` 是 adapter 的保护，调度器负责让它不发生。
- **全局并发上限**：默认 4（可配）。超出的任务停在 `queued`。
- **FIFO + 饥饿保护**：同一 seat 上排队超过 `maxQueuePerSeat`（默认 8）时拒绝新任务（`QueueFullError`），不要让队列无限增长。
- **deadline**：到点 → `adapter.interrupt` → 状态 `timeout` → 级联取消子孙。
- **取消级联**：`cancel(taskId)` 收集所有后代（DFS `parentTaskId`），在跑的 `interrupt`，在排的移出队列。
- **run 结束**：无论 `ok/failed/cancelled/timeout`，都必须写 `finishedAt` 并触发一次 `onTaskFinished`（这是"绝不卡住"的唯一依据）。

---

## 6. 结果回到主 Agent（闭环）

子任务结束 → 收集该 run 的 `text.delta{channel:"assistant"}` 拼成 `resultText`（截断到 8KB）→ 两种交付：

| 模式 | 触发 | 行为 |
| --- | --- | --- |
| **sync**（M0 默认） | 主 Agent 的 MCP 调用带 `wait: true` | `awaitResult(taskId, 10min)` 返回 `{ status, text }`，作为工具结果回给主 Agent |
| **async** | `wait: false` | 进 `pendingDeliveries`；主 Agent 空闲（无在跑 run）时，作为一条新 prompt 投递出去 |

**为什么不默认 async**：主 Agent 正处在自己的回合里，中途插一条 user 消息会打断它的推理链，且多数 harness 不支持"回合中注入"。
M0 只用 sync，async 留接口不实现（`NotImplementedError`，但要有类型）。

---

## 7. EventBus

```ts
class EventBus {
  emit(event: AgentEvent & { seq?: number }): void;
  subscribe(fn: (e: AgentEvent, seq: number) => void): () => void;
  replayFrom(seq: number, limit?: number): { events: AgentEvent[]; truncated: boolean };
  readonly lastSeq: number;
}
```

- 单调递增 `seq`，从 1 开始；重连补洞靠它
- 内存环形缓冲，保留最近 1000 条；超出时 `replayFrom` 返回 `truncated: true`，让前端整页刷新而不是错位
- 订阅者抛错不影响其他订阅者

---

## 8. 任务清单

| # | 任务 | 验收 |
| --- | --- | --- |
| **B1-0** | 修 A5 的 4 个 P2（dispose 终态、eventCount、重复 createSeat、prompt 转义） | 评审探针进仓库全绿 |
| **B1-1** | `FakeAdapter`（内存，可控延迟/失败/崩溃） | 无子进程，B1 全部测试 < 2s |
| **B1-2** | SeatRegistry + lead 移交 | 移交后旧的变 worker，返回旧 lead 供动效 |
| **B1-3** | TaskRouter 四规则 | 环/超深/未知座位/幂等 各 1 条测试，错误带链路 |
| **B1-4** | Dispatcher 队列 + 全局并发 | 3 个任务打同一 seat → 串行；5 个跨 seat → 并发上限生效 |
| **B1-5** | deadline → interrupt → timeout | 用 FakeAdapter 卡住，断言 1.5s 内状态变 timeout |
| **B1-6** | 取消级联 | 父取消 → 3 个子孙全 cancelled，无遗留 running |
| **B1-7** | 闭环：delegate → awaitResult → 结果文本 | 端到端脚本级测试 |
| **B1-8** | EventBus seq / replay / 订阅隔离 | 断线重放无缺口、无重复 |

---

## 9. 验收

```bash
npm test            # 全仓绿
npm run typecheck    # 0 error
```

外加一条**场景测试**（B1-7 的加强版）：

```text
lead(codex) --delegate--> workerA(hermes) --delegate--> workerB(codex)
                                          workerB 返回 "3 tests failed"
断言：workerA 的 resultText 包含该文本；lead 的 awaitResult 在 3s 内返回；
      三个任务的 state 均为 done；事件 seq 连续无缺口。
```

---

## 10. 我审查时会盯的点

1. 队列里有没有"永远不出队"的路径（seat 崩溃时）
2. `cancel` 与 `run 自然结束` 的竞态：会不会重复写 `finishedAt` / 重复触发 onTaskFinished
3. 幂等命中时是否返回**旧信封**而不是新建后丢弃
4. 环检测用的是链路还是"from/to 相等"（后者会漏掉 A→B→C→A）
5. `awaitResult` 超时后任务是否仍在跑（应保持运行，只让等待方超时）
6. EventBus 的 `seq` 是否在 emit 内同步分配（异步分配会导致乱序）
7. 有没有偷偷引入持久化/HTTP（B2 的事）
8. 全局并发上限是否对 `queued` 也生效（不能只限制 running）

---

## 11. 完成 B1 之后

M0a 只剩三块：C（HTTP/WS + MCP 工具 + 启动器）、D（前端三栏 + 动效）、E（DSH 跨协议验证）。
B2 的持久化（SQLite 事件溯源）可以推迟到 M1——M0 只需要内存态。
