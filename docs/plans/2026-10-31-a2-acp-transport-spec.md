# A2 规格 — ACP stdio 传输层（AcpConnection）

- 日期：2026-10-31
- 模块：`packages/adapter-sdk`
- 前置：A1 已完成（protocol 包 14 用例绿）
- 交付物：一个能跑通 ACP 握手与 JSON-RPC 往返的传输层，**不含**业务语义

---

## 0. 为什么先写这一块

ACP 是 T1 层，一套实现要覆盖 Hermes / Claude Code / Codex 三家。传输层是所有上层能力的底座：
握手、请求配对、超时、崩溃处理任何一处含糊，后面的 session / adapter / UI 全部会带着 bug 往上堆。
先把这块钉死，后面三个 adapter 只是薄薄一层映射。

---

## 1. 边界

**做什么**：进程管理、NDJSON 分帧、JSON-RPC 2.0 配对、超时、取消、背压、stderr 隔离、退出清理。

**不做什么**（本任务明确排除，别顺手加）：
- 不解析 `session/update` 的语义 → 那是 A4
- 不建会话、不存状态 → 那是 A3
- 不重试、不重连 → 由上层决定
- 不实现 `fs/*`、`terminal/*` 的 client 能力 → 握手时声明为 `false`
- **不引入 `@agentclientprotocol/sdk`** → 见 §2 末尾说明

---

## 2. 协议事实（已核实，照此实现）

来源：`@agentclientprotocol/sdk@2.2.0` 的 `dist/v1/schema/types.gen.d.ts` 与 `core/line-buffer.d.ts`。

| 项 | 事实 |
| --- | --- |
| 帧格式 | **NDJSON**：一行一条 JSON-RPC 消息，LF 或 CRLF 结尾，无 `Content-Length` 头 |
| 协议版本 | `PROTOCOL_VERSION = 1` |
| initialize 入参 | `{ protocolVersion: 1, clientCapabilities, clientInfo: { name, version } }` |
| initialize 出参 | `{ protocolVersion, agentCapabilities?, authMethods?, agentInfo? }` |
| 建会话 | `session/new`，入参 `{ cwd: string(绝对路径), mcpServers: McpServer[] }` → 出参 `{ sessionId }` |
| 发任务 | `session/prompt`，入参 `{ sessionId, prompt: ContentBlock[] }` → 出参 `{ stopReason }` |
| stopReason | `"end_turn" | "max_tokens" | "max_turn_requests" | "refusal" | "cancelled"` |
| 中断 | `session/cancel`（**通知**，无 id，不等回执） |
| 流式更新 | 通知 `session/update`，`params.update.sessionUpdate` ∈ `user_message_chunk | agent_message_chunk | agent_thought_chunk | tool_call | tool_call_update | plan | available_commands_update | current_mode_update | config_option_update | session_info_update | usage_update | notice | compaction_update | compaction_summary_chunk` |
| 审批 | **agent → client 的请求** `session/request_permission`，我方必须应答 `{ outcome: { outcome: "selected", optionId } | { outcome: "cancelled" } }`，选项 `kind` ∈ `allow_once | allow_always | reject_once | reject_always` |
| 取消请求 | `$/cancel_request`（通知） |

**为什么不直接依赖 SDK**：它 2.2.0 把客户端 API 重成了 `client().connectWith()` 的流式风格，且同时维护 stable / unstable 两套导出；我们需要的超时、背压、日志语义它不提供，包一层反而要绕它的抽象。协议本身用 200 行能写干净，用**类型**参考即可。

---

## 3. 文件与导出

```text
packages/adapter-sdk/
├── package.json          # @orbit/adapter-sdk, type: module, deps: zod, @orbit/protocol
├── tsconfig.json         # 继承 ../../tsconfig.base.json
├── src/
│   ├── index.ts
│   └── acp/
│       ├── jsonrpc.ts    # 消息类型 + 类型守卫
│       ├── line-buffer.ts# 增量分帧（UTF-8 安全）
│       └── connection.ts # spawn + 收发 + 配对 + 超时
└── test/
    ├── line-buffer.test.ts
    ├── jsonrpc.test.ts
    ├── connection.test.ts
    └── fixtures/fake-agent.mjs
```

### 3.1 `jsonrpc.ts`

```ts
export interface JsonRpcRequest  { jsonrpc: "2.0"; id: string | number; method: string; params?: unknown }
export interface JsonRpcResponse { jsonrpc: "2.0"; id: string | number | null; result?: unknown; error?: JsonRpcError }
export interface JsonRpcNotification { jsonrpc: "2.0"; method: string; params?: unknown }
export interface JsonRpcError { code: number; message: string; data?: unknown }

// 守卫顺序很重要：response 没有 method，request 有 id，notification 两者都没有
export function isResponse(m: unknown): m is JsonRpcResponse;
export function isRequest(m: unknown): m is JsonRpcRequest;
export function isNotification(m: unknown): m is JsonRpcNotification;
```

### 3.2 `line-buffer.ts`

```ts
export class LineBuffer {
  constructor(maxLineBytes?: number);           // 默认 16 MiB，超限抛错并断开
  push(chunk: Buffer): string[];                // 返回本次凑齐的完整行（不含行尾）
  flush(): string | undefined;                  // 残留的无换行尾部
}
```

### 3.3 `connection.ts`

```ts
export interface AcpConnectionOptions {
  command: string;                 // "hermes" | "npx" ...
  args: string[];
  cwd: string;
  env?: Record<string, string>;
  requestTimeoutMs?: number;       // 默认 30_000
  maxLineBytes?: number;           // 默认 16 MiB
  onStderr?: (chunk: string) => void;
  onNotification?: (method: string, params: unknown) => void;
}

export class AcpConnection {
  static async spawn(opts: AcpConnectionOptions): Promise<AcpConnection>;
  request<T>(method: string, params?: unknown, opts?: { timeoutMs?: number; signal?: AbortSignal }): Promise<T>;
  notify(method: string, params?: unknown): void;
  /** 注册 agent→client 请求的处理器（首个用途：session/request_permission） */
  setRequestHandler(fn: (method: string, params: unknown) => Promise<unknown>): void;
  close(): Promise<void>;
  readonly alive: boolean;
}
```

**握手不在传输层做**。`spawn()` 只保证进程起来、管道接好；`initialize` 由 A3 调用 `request("initialize", …)`。这样传输层可以用假 agent 独立测试。

---

## 4. 实现要点（按踩坑概率排序）

1. **UTF-8 安全分帧**：不要用 `Buffer.toString()` 逐 chunk 转字符串再 `split("\n")`——汉字/emoji 会被 chunk 边界切断成乱码。必须用 `node:string_decoder` 的 `new StringDecoder("utf8")`。
2. **stdout 只走协议，stderr 只走日志**。`hermes acp` 明确把日志写到 stderr。把 stderr 混进 stdout 解析是最典型的"偶发解析失败"。
3. **请求配对用 `Map<id, {resolve, reject, timer}>`**，id 用自增数字转字符串（`"1"`…），响应到达即删表 —— 删表是防内存泄漏的关键。
4. **超时**：`setTimeout` 到点 `reject` 并删表；不要发 `$/cancel_request`（上层语义决定），但要在错误里带 `method` 与 `elapsed`。
5. **子进程退出**：`exit/close` 时 reject 所有 pending，置 `alive=false`，之后 `request()` 立即 reject（不要挂死）。
6. **未知 id 的响应**：静默丢弃 + `onStderr` 打一行 warn，绝不能抛异常打死读循环。
7. **写背压**：`stdin.write()` 返回 false 时等 `drain` 再写下一帧；大 prompt（几万 token）会触发。
8. **agent→client 请求**：若未注册 handler，回 `-32601 Method not found`，不要静默丢弃——否则 agent 会一直等。
9. **close() 幂等**：先 `stdin.end()`，`2s` 内未退出则 `SIGTERM`，再 `2s` 则 `SIGKILL`。测试里必须真的能杀掉假 agent。
10. **行长度上限**：超过 `maxLineBytes` 直接判连接损坏（防 OOM 攻击/死循环输出）。

---

## 5. 测试矩阵（TDD 顺序，先写第 1 条再写实现）

| # | 文件 | 用例 | 断言 |
| --- | --- | --- | --- |
| 1 | line-buffer | 一个 chunk 含 3 行 | 返回 3 行，无残留 |
| 2 | line-buffer | 一行跨 3 个 chunk，且切在汉字中间 | 重组后与原文完全相等 |
| 3 | line-buffer | CRLF 行尾 | 行内容不带 `\r` |
| 4 | line-buffer | 末尾无换行 → `flush()` | 返回残行并清空 |
| 5 | jsonrpc | 三个守卫互斥 | response 不会被判成 request |
| 6 | connection | `initialize` 往返 | 拿到 `protocolVersion: 1` |
| 7 | connection | 并发两个请求，假 agent **逆序**返回 | 各自 resolve 到正确结果 |
| 8 | connection | 超时（`requestTimeoutMs: 100`） | reject 且 pending 表清空 |
| 9 | connection | 假 agent `process.exit(1)` | 所有 pending reject，`alive === false` |
| 10 | connection | 收到 id 不存在的响应 | 不崩，后续请求仍正常 |
| 11 | connection | 假 agent 发 `session/request_permission` 请求 | handler 被调用，应答 id 原样回传 |
| 12 | connection | 未注册 handler 时收到 agent 请求 | 回 `-32601`，进程存活 |
| 13 | connection | 发 200KB 单帧 | 完整抵达假 agent（无截断），并触发过 drain 分支 |
| 14 | connection | `close()` 后进程确实退出 | `kill(pid, 0)` 抛 ESRCH |

**假 agent 夹具**（`test/fixtures/fake-agent.mjs`）用参数控制行为，不要写 14 个脚本：

```js
// 用法：node fake-agent.mjs --mode=echo|reverse|exit|permission --script=<json>
// 读 stdin 逐行，按 mode 决定怎么回：echo 原样回 result；
// reverse 故意延迟第二个请求先回；permission 主动发 session/request_permission
```

---

## 6. 验收

```bash
npm run test -w @orbit/adapter-sdk     # 14 用例全绿
npm run typecheck -w @orbit/adapter-sdk # tsc --noEmit 无错
```

---

## 7. 我审查时会盯的 8 个点

1. 有没有用 `StringDecoder`；有没有出现 `chunk.toString()` 后 `split` 的写法
2. pending 表在 `resolve/reject/timeout/exit` 四条路径上是否**都**删干净
3. `request()` 在 `alive=false` 时是否立即 reject（挂死比报错更糟）
4. 未注册 handler 时是否正确回 `-32601`，而不是吞掉
5. `close()` 的 SIGTERM→SIGKILL 阶梯；测试是否真验证了进程死亡
6. 读循环里有没有 `try/catch` 把异常吞掉导致静默停摆
7. 是否偷偷在传输层加了 session 语义（YAGNI 违规）
8. 日志里有没有把完整 prompt 打出来（会泄漏到终端/日志文件）

---

## 8. 交付方式

写完提交后告诉我 commit hash，我直接读仓库做代码审查（含上面 8 点 + 测试有效性抽查），
给出通过/返工结论，然后下发 A3（ACP 会话生命周期）的规格。
