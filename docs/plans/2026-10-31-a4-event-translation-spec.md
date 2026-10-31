# A4 规格 — ACP 事件翻译层（AgentEvent 映射 + 契约回放）

- 日期：2026-10-31
- 模块：`packages/adapter-sdk/src/acp/translate.ts` + `packages/protocol`（schema 扩展）
- 前置：A3 通过（含 2 个必修缺陷的修复）
- 交付物：把 ACP 的 13 种 `session/update` 归一化成 `AgentEvent`，**纯函数、无 I/O**

---

## 0. 这一层解决什么

到 A3 为止，上层拿到的还是 ACP 的形状（`sessionUpdate: "tool_call_update"`）。A5 要做 adapter、B 层要做调度、D 层要画 UI，
它们不该知道 ACP 长什么样。

A4 是**唯一允许出现 ACP 词汇的最后边界**。过了这层，全系统只讲 `AgentEvent`。

三个设计约束：

1. **纯函数**：输入 ACP update，输出 `AgentEvent`[]。不碰网络、不重试、不做任务路由。
2. **可回放**：用录制的真实流量做契约测试，而不是手工编用例——A3 的 30s 天花板就是"夹具太快"漏掉的。
3. **schema 是硬闸**：每一条输出事件都必须通过 `AgentEventSchema.parse`，测试里强制。

---

## 1. 协议扩展（先改 `@orbit/protocol`）

现有 `AgentEvent` 表达不了 ACP 的三类信息，需要最小扩展：

```ts
// text.delta 增加通道，区分"正文"与"思考"
{ type: "text.delta", runId, text, channel?: "assistant" | "thought" }   // 默认 assistant

// 工具事件需要稳定 id 才能去重与配对
{ type: "tool.call",   runId, toolCallId, name, input }
{ type: "tool.result", runId, toolCallId, name, ok, output? }

// run.finished 需要表达"被截断但成功"
{ type: "run.finished", runId, status, truncated?: boolean, usage? }
```

改动要求：只做**向后兼容的 optional 增补**，不改已有字段语义；每个新字段配 zod 测试（默认值、非法值拒绝）。

---

## 2. 映射表（按 ACP schema 的 13 种 `sessionUpdate`）

| ACP `sessionUpdate` | 输出 | 说明 |
| --- | --- | --- |
| `user_message_chunk` | 无 | 我们自己发的输入回显，丢弃，否则 UI 会双份 |
| `agent_message_chunk` | `text.delta{channel:"assistant"}` | 取 `content.text`；空串不发 |
| `agent_thought_chunk` | `text.delta{channel:"thought"}` | 同上 |
| `tool_call` | `tool.call` | `name = title ?? kind ?? "tool"`；`input = rawInput ?? {}`；记下 toolCallId → name |
| `tool_call_update` | 见下 | 只在终态发 `tool.result`，中间态不发 |
| `plan` | 无 | v1 不进事件流，原样留在 raw trace |
| `available_commands_update` | 无 | 编辑器侧概念，与 mesh 无关 |
| `current_mode_update` | 无 | 同上 |
| `config_option_update` | 无 | 同上 |
| `session_info_update` | 无 | 同上 |
| `usage_update` | 无（累积） | 汇总进 `run.finished.usage` |
| `notice` | `adapter.warn{code:"agent.notice"}` | 带原文 message |
| `compaction_update` / `compaction_summary_chunk` | 无 | 上下文压缩，v1 丢弃 |

**`tool_call_update` 的终态判定**：`status` 为 `completed` → `tool.result{ok:true}`；`failed` → `tool.result{ok:false}`；
`pending` / `in_progress` 一律不发事件（只更新内部快照，UI 需要的话从 `tool.call` 起算耗时）。

**`stopReason` → `run.finished`**：

| stopReason | status | truncated |
| --- | --- | --- |
| `end_turn` | `ok` | false |
| `cancelled` | `cancelled` | false |
| `refusal` | `failed` | false |
| `max_tokens` | `ok` | **true** |
| `max_turn_requests` | `ok` | **true** |

---

## 3. 六条不变量（测试按这六条组织）

| # | 不变量 |
| --- | --- |
| I1 | `run.started` 恰好一次，且是第一条 |
| I2 | `run.finished` 恰好一次，且是最后一条；成功/异常/关闭/取消兜底四条路径都必须有 |
| I3 | 每条输出事件都能通过 `AgentEventSchema.parse`（测试里对全量断言） |
| I4 | 未知 `sessionUpdate` 种类 → `adapter.warn{code:"acp.unknown_update"}`，**每种只报一次**，绝不抛错 |
| I5 | 同一 `toolCallId` 的 `tool.result` 最多一次（Agent 可能重复发终态） |
| I6 | `run.finished` 之后不接受任何输入（late update 静默丢弃，不产生事件） |

---

## 4. API

```ts
export interface RunBinding { runId: string; taskId: string; seatId: string }

export class AcpEventTranslator {
  constructor(binding: RunBinding, emit: (event: AgentEvent) => void);

  /** run.started 只在这里发一次 */
  start(): void;

  /** session/update 的 update 对象 */
  onUpdate(update: AcpUpdate): void;

  /** session/prompt 的返回值 */
  onPromptResult(result: PromptResult): void;

  /** 连接错误 / prompt reject */
  onError(err: Error): void;

  /** 取消兜底：本地判定结束，仍要发 run.finished(cancelled) */
  onCancelled(reason: string): void;

  readonly finished: boolean;
}
```

配套一个接线函数（薄，20 行，单独文件 `bind.ts`）：

```ts
export function bindSession(session: AcpSession, binding: RunBinding, emit: (e: AgentEvent) => void): AcpEventTranslator;
// 订阅 session.onUpdate / onError，返回 translator；调用方负责 start/onPromptResult
```

---

## 5. 契约回放（本任务的硬要求）

```text
test/fixtures/acp-traces/
├── codex-basic.jsonl          # 录制：一次 end_turn 的完整流量
├── codex-tool.jsonl           # 录制：含 tool_call + tool_call_update
├── codex-cancelled.jsonl      # 录制：取消
└── synthetic-unknown.jsonl    # 手工：未来新增的未知 kind（验证 I4）
```

每行一条真实 ACP 报文（原样）。回放器把它们拆成 update 序列驱动 translator，
断言输出事件序列与 `__snapshots__` 一致，并且**逐条过 zod**。

录制方式：用 A3 的 `AcpClient` 接 `npx -y @zed-industries/codex-acp`，在 `onNotification` 里落盘。
环境跑不了就手工构造，但文件里必须注明"手工构造，来源：schema v1"——不允许假装是录制。

---

## 6. 任务清单

| # | 任务 | 验收 |
| --- | --- | --- |
| **A4-0** | 修 A3 的两个必修（prompt 超时、预 abort）+ 三个 P2 | 评审给的 4 条探针进仓库，全绿 |
| **A4-1** | protocol 扩展：`channel` / `toolCallId` / `truncated` + zod 测试 | 旧事件仍能解析（向后兼容） |
| **A4-2** | translator 骨架 + 生命周期不变量 I1/I2/I6 | 四条结束路径都只发一次 run.finished |
| **A4-3** | 文本映射（assistant / thought / 空串 / UTF-8 分块） | 中文与 emoji 逐字不丢 |
| **A4-4** | 工具映射 + 终态去重（I5） | 重复终态只出一次 tool.result |
| **A4-5** | usage 聚合 + truncated 标记 | 5 种 stopReason 全覆盖 |
| **A4-6** | 未知 kind（I4） | 同一种 kind 连发 3 次只 warn 一次，且不崩 |
| **A4-7** | 契约回放 4 个 fixture + 快照 + 全量 zod 校验 | 回放两次输出完全一致（确定性） |
| **A4-8** | `bindSession` 接线 + 端到端：假 agent 一次 prompt → 事件序列快照 | session 层与翻译层联调通过 |

---

## 7. 验收

```bash
npm test                                  # 全仓绿
npm run typecheck                          # 0 error
```

外加：回放测试跑两遍，事件序列字节级一致（防"顺序随机但测试碰巧过"）。

---

## 8. 我审查时会盯的点

1. 有没有事件绕过 zod 校验（测试里必须全量过 schema，不是抽查）
2. `run.finished` 在"prompt reject"和"连接突然断"两条路径上是否都发、且只发一次
3. `tool.result` 去重是按 `toolCallId` 还是按名字（后者在多工具并发时必错）
4. 未知 kind 是不是静默吞掉（必须 warn 一次）
5. 翻译层有没有偷偷做重试/路由/落库（YAGNI 违规）
6. `user_message_chunk` 有没有被当成输出（会造成 UI 双份输入）
7. 空串 chunk、只有空白的 chunk 是否会产出无意义事件
8. 时间字段：事件是否需要 `at`；若加，必须由注入的 clock 提供（否则回放不确定）

---

## 9. 与后续模块的接口预告

A4 完成后，A5（`AcpAdapter`）只做三件事：座位管理、任务信封与 prompt 的转换、把 `AgentEvent` 流接到 Broker。
B 层的调度器只认 `AgentEvent` 与 `TaskEnvelope`，不再出现任何 ACP 词汇。
