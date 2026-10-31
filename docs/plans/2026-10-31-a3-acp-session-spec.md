# A3 规格 — ACP 会话生命周期（AcpClient / AcpSession）

- 日期：2026-10-31
- 模块：`packages/adapter-sdk/src/acp/`
- 前置：A2 通过评审（见 `docs/reviews/2026-10-31-a2-review.md`）
- 交付物：把"建会话 → 发 prompt → 收流式更新 → 结束/取消"跑通，**仍不含 mesh 语义**

---

## 0. 本层要解决的问题

A2 是管子，A3 是会话。这一层必须回答四个问题，且答案要能被后面的 A4（事件映射）、A5（adapter）直接复用：

1. 一条连接上可以有多个会话，**更新怎么按会话隔离**？
2. prompt 的"结束"和"最后一条更新"谁先谁后？
3. 取消是"发个通知然后立刻返回"还是"等对端确认"？
4. 审批请求是**反向**的，默认策略是什么？

---

## 1. 协议事实（已核实，照此实现）

| 项 | 事实 |
| --- | --- |
| 握手 | `initialize` 入参 `{ protocolVersion: 1, clientCapabilities, clientInfo }` → `{ protocolVersion, agentCapabilities?, authMethods?, agentInfo? }` |
| 建会话 | `session/new` `{ cwd: 绝对路径, mcpServers: McpServer[], additionalDirectories? }` → `{ sessionId, modes?, ... }` |
| 恢复会话 | `session/load` 入参 `{ sessionId, cwd, mcpServers }`；对端不支持时返回 `-32601` |
| 发任务 | `session/prompt` `{ sessionId, prompt: ContentBlock[] }` → `{ stopReason }` |
| 内容块 | `{ type: "text", text }`；另有 image / audio / resource_link / resource |
| 更新 | 通知 `session/update`，`params = { sessionId, update: { sessionUpdate: <kind>, ... } }` |
| 取消 | `session/cancel`（通知）→ 对端让 prompt 以 `stopReason: "cancelled"` 结束 |
| 审批 | 对端发请求 `session/request_permission` → 我方应答 `{ outcome: { outcome:"selected", optionId } | { outcome:"cancelled" } }` |
| MCP 注入 | `mcpServers` 数组元素 `{ name, command, args, env: EnvVariable[] }`（stdio 型） |

---

## 2. API 设计

```ts
export interface InitializeInfo {
  protocolVersion: number;
  agentInfo?: { name: string; version: string };
  agentCapabilities?: Record<string, unknown>;
}

export class AcpClient {
  /** spawn 传输层 + 完成 initialize 握手；版本不匹配直接抛错 */
  static async spawn(opts: AcpConnectionOptions): Promise<AcpClient>;
  readonly connection: AcpConnection;
  readonly info: InitializeInfo;
  newSession(opts: { cwd: string; mcpServers?: McpServerSpec[] }): Promise<AcpSession>;
  /** resume；对端不支持时抛 UnsupportedError(code=-32601) 而不是通用错误 */
  loadSession(opts: { sessionId: string; cwd: string; mcpServers?: McpServerSpec[] }): Promise<AcpSession>;
  close(): Promise<void>;
}

export class AcpSession {
  readonly id: string;
  /** 同一会话串行：已有在跑的 prompt 时抛 SessionBusyError（排队是上层调度器的职责） */
  prompt(input: string | ContentBlock[], opts?: { signal?: AbortSignal }): Promise<PromptResult>;
  /** 返回取消订阅函数；按 sessionId 过滤，多会话共用一条连接不串台 */
  onUpdate(fn: (update: AcpUpdate) => void): () => void;
  /** 发 session/cancel 通知，不立刻 reject，等 prompt 以 cancelled 收尾 */
  cancel(): void;
  setPermissionPolicy(fn: (req: PermissionRequest) => Promise<PermissionOutcome>): void;
}

export interface PromptResult {
  stopReason: "end_turn" | "max_tokens" | "max_turn_requests" | "refusal" | "cancelled";
  updateCount: number;
  durationMs: number;
}
```

---

## 3. 四条硬性语义（写错就会在 UI 上露馅）

**S1 更新必须先于结束。** `session/prompt` 的响应到达时，之前所有 `session/update` 通知必须已经**同步投递**给订阅者。
不要用 `await` 把 update 丢进异步队列，否则 UI 会出现"任务已结束，文字还在流"。
实现建议：`onUpdate` 回调同步调用；prompt 返回前断言"已投递更新数 == 收到更新数"。

**S2 按 sessionId 过滤。** 一条连接可挂多个会话，串台会造成 A 会话的输出出现在 B 会话。

**S3 取消是协作式的。** `cancel()` 只发通知；prompt 的 Promise 仍由对端的最终响应结束。
必须加兜底：若 `cancelTimeoutMs`（默认 5s）内没等到 `cancelled`，本地强制结束并标记 `interrupted`，否则 UI 永远转圈。

**S4 审批默认拒绝。** 没设策略、策略抛错、超时（默认 60s）→ 一律回 `{ outcome: "cancelled" }` 或选 `reject_once` 的选项。**默认同意是安全事故**，不是便利。

---

## 4. 任务清单（TDD，先红后绿）

| # | 任务 | 验收 |
| --- | --- | --- |
| **A3-0** | 修 A2 三个遗留：`onExit` 回调、在途写任务 reject、`handleLine` 的 alive 守卫；补 5 条缺失测试（abort/notify/spawn 失败/close 在途/handler 抛错）；`close` 三档超时可配 | 评审 8 条探针原样进仓库，全绿 |
| **A3-1** | `AcpClient.spawn`：传输层 + `initialize` 握手 + 版本校验 | 对端返回 `protocolVersion: 2` 时抛 `ProtocolVersionMismatch`，错误信息带双方版本 |
| **A3-2** | `newSession`：cwd 必须是绝对路径（相对路径在本地就拒绝，不要等对端报错） | 相对路径抛错；`mcpServers` 原样透传（用假 agent 回显断言） |
| **A3-3** | 文本 → `ContentBlock[]` 编码 | 中文/emoji/换行不丢字节 |
| **A3-4** | `session/update` 分发：按 sessionId 过滤 + 同步投递 | 两会话交错更新，各自只收到自己的 |
| **A3-5** | `stopReason` 五种取值映射到 `PromptResult` | 五种全覆盖 |
| **A3-6** | `cancel()`：通知 + 协作式等待 + 5s 兜底 | 对端回 `cancelled`；对端不回也能在 5s 内结束 |
| **A3-7** | 审批分发：policy 按会话路由，默认拒绝，超时拒绝 | 未设 policy 时 agent 收到 `cancelled` |
| **A3-8** | `loadSession` + `-32601` 降级 | 对端不支持时抛 `UnsupportedError`，不是笼统 Error |
| **A3-9** | 冒烟：`npx -y @zed-industries/codex-acp` 真实握手 + 建会话 | 标记 `describe.skipIf(!hasCodex)`，CI 不红 |

---

## 5. 夹具扩展

给 `fake-agent.mjs` 加一个 `--mode=session`，行为：

```text
session/new            → { sessionId: "sess-<n>" }
session/prompt         → 先连发 3 条 session/update（agent_message_chunk 逐字），
                         然后返回 { stopReason: "end_turn" }
session/prompt + "SLOW" → 每 100ms 发一条，共 20 条（用于测试 cancel）
session/prompt + "PERM" → 先发 session/request_permission，按客户端应答决定后续
session/cancel         → 记住，当前 prompt 于下一次 tick 返回 { stopReason: "cancelled" }
```

加参数 `--delay-ms=0` 控制节奏，避免测试 sleep 写死。

---

## 6. 验收

```bash
npm run test -w @orbit/adapter-sdk      # A2 15 条 + A3 约 14 条 全绿
npm run typecheck -w @orbit/adapter-sdk  # 0 error
```

外加一条**集成冒烟**（可手动跑）：`npx -y @zed-industries/codex-acp`，能完成 initialize + newSession + 一次 end_turn 的 prompt。

---

## 7. 我审查时会盯的点

1. `session/update` 是不是**同步**投递的（S1）；有没有 `await` 混进去
2. 多会话过滤是否真的按 `params.sessionId`，而不是全局单例
3. `cancel` 有没有超时兜底；会不会出现 promise 永不 settle
4. 审批默认值是不是**拒绝**；有没有"忘了设策略就默认同意"的路径
5. `session/prompt` 的 Promise reject 时，订阅者能否知道（要有 `onError` 或 reject 传递）
6. `loadSession` 的错误是否可判别（`-32601` vs 其他），别把所有错误都当"不支持"
7. 有没有偷偷开始做 mesh 语义（任务信封 / 报告 / 重试）
8. A3-0 的回归测试是否真的会在实现退化时变红

---

## 8. 集成风险（提前告知）

本机实测：`codex` 存在，`hermes` / `claude` / `opencode` **均未安装**。

含义：
- A3 的自动化验收只能靠假 agent；真实冒烟用 `codex-acp`（npm 包自带 runtime，不依赖 codex CLI 也能起）。
- M0a 原计划"Claude Code 当主 Agent"要在 M0 收尾前先装 `@anthropic-ai/claude-code`，否则主 Agent 只能换成 Hermes/Codex。这个我会在 M0 计划里改一行，不阻塞 A3。
