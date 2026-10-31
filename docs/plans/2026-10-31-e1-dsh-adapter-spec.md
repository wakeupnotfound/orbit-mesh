# E1 规格 — DeepSeek Harness adapter（T2 层，跨协议验证）

- 日期：2026-10-31
- 模块：`packages/adapter-dsh`
- 前置：C2（MCP 描述符已修）
- 交付物：第二个 harness adapter，**不用 ACP**，用来证明"统一 AgentEvent"不是为 ACP 定制的

---

## 0. 为什么这一步值得单独做

A2–C2 全部围绕 ACP 展开。如果 `AgentAdapter` 只在 ACP 上成立，那它不是抽象，是包装。
E1 用一个**结构完全不同**的 harness 来压这个抽象——它没有长驻连接、没有 JSON-RPC、不能协作式取消。

---

## 1. 实测到的 DSH 接口（我已经跑过，不是文档推断）

```bash
dsh --profile headless --json "<task>"            # NDJSON 事件流到 stdout，诊断到 stderr
dsh --profile headless --session-id <id> "继续"    # 恢复会话
echo "task" | dsh --profile headless               # 从 stdin 读任务
```

我用 `DSH_HOME=<workspace>` 跑了一次（本机 app 的凭证在 GUI 侧，CLI 读不到，所以是失败流）：

```json
{"type":"session","sessionId":"session-817a0182-…","cwd":"/…/.tmp-e3"}
{"type":"status","phase":"turn_start","turn":1}
{"type":"status","phase":"step_start","turn":1,"step":1}
{"type":"status","phase":"step_end","turn":1,"step":1}
{"type":"status","phase":"turn_end","turn":1,"reason":{"kind":"error","error":{"message":"…MISSING_CREDENTIAL","code":"MISSING_CREDENTIAL"}}}
{"type":"final","text":""}
```

**三个必须记住的事实**：

1. **退出码恒为 0**，即使模型调用失败。失败只能从 `turn_end.reason.kind === "error"` 判断。
   这点如果漏了，所有失败的 DSH 任务都会被记成"成功但没输出"。
2. 事件是**类型化 NDJSON**，session 帧带 `sessionId`，final 帧带最终文本。
3. 我在没有凭证的情况下拿不到成功流的完整事件种类（文字增量、工具调用长什么样还不知道）。

---

## 2. 与 ACP 的结构性差异（这就是压测点）

| 维度 | ACP（Claude/Codex/Hermes） | DSH headless |
| --- | --- | --- |
| 进程 | 长驻子进程 | **每个任务一个，跑完退出** |
| 传输 | JSON-RPC over stdio | NDJSON 事件流（只读） |
| 流式 | `session/update` 增量 | `status` 相位 + `final` |
| 中断 | `session/cancel`（协作式） | **只能 kill 进程** |
| 恢复 | `session/load` | `--session-id` |
| 错误 | JSON-RPC error | `turn_end.reason`（退出码不可信） |
| 并发 | 一条连接多会话 | 进程即并发 |

**对 `AgentAdapter` 的两处影响**（这是 E1 要产出的架构结论）：

1. `health()` 需要区分"任务之间的空闲"和"离线"：DSH 座位在没有任务时**根本没有进程**，
   按 ACP 的语义会被判成 offline。建议在 `HarnessCapabilities` 增加 `lifecycle: "persistent" | "one-shot"`。
2. `interrupt()` 从"协作取消"降级为"杀进程"，`RunOutcome` 里要带 `interruptedBy: "signal"`，
   否则上层分不清"Agent 自己放弃了"和"我们杀的"。

如果这两条在实现时被证明不必要，那也是结论——说明抽象本来就是对的。

---

## 3. 设计

```ts
export interface DshProfile {
  command: string;      // "dsh"
  profile: string;      // "headless"
  env?: Record<string, string>;
  binPath?: string;     // 允许绝对路径（本机是 app 内的 bin）
}

export class DshAdapter implements AgentAdapter {
  readonly kind = "dsh";
  probe(): Promise<HarnessCapabilities>;   // dsh --version + 二进制存在性
  createSeat(spec): Promise<SeatHandle>;   // 不 spawn，只登记 profile+cwd+可选 sessionId
  submit(seat, task): Promise<RunHandle>;  // spawn 一个进程，解析 NDJSON
  interrupt(run, reason): Promise<void>;   // SIGTERM → 500ms → SIGKILL
  health(seat): Promise<SeatHealth>;       // 有进程=working，无进程=idle
  dispose(seat): Promise<void>;            // 杀掉在跑的，清 sessionId
}
```

**seat 不持有进程**：这是与 AcpAdapter 最大的实现差异。`createSeat` 只校验 `cwd` 绝对路径与 profile 可用性。

---

## 4. 事件映射

| DSH 事件 | 输出 | 备注 |
| --- | --- | --- |
| `type=session`（含 sessionId / cwd） | 记录 sessionRef；不发事件 | 用于 `--session-id` 续跑 |
| `type=status, phase=turn_start` | 无（run.started 由 adapter 发） | 只更新内部相位 |
| `type=status, phase=step_start/step_end` | 无 | 可累加 step 计数，进 usage |
| `type=status, phase=turn_end`（带 reason） | 若 `reason.kind==="error"` → 记 pendingError | **不能靠退出码** |
| `type=final`（带 text） | `text.delta{channel:"assistant"}` + `run.finished` | text 为空也要发 finished |
| 未知 type | `adapter.warn{code:"dsh.unknown_event"}`，每种一次 | 前向兼容 |

**待补**：成功运行时大概率还有文本增量与工具调用事件。E1 的第一步就是**录一份成功流**（见 E1-1），
按实际字段补齐映射，而不是现在猜。

---

## 5. 错误与取消

- 进程退出码 0 但出现 `turn_end.reason.kind==="error"` → `run.finished{failed, error: message}`
- 进程非 0 退出且有 stderr → `failed`，error 取 stderr 最后 5 行
- `interrupt()` → SIGTERM；500ms 后仍存活 → SIGKILL；outcome `cancelled`
- 超时不由 adapter 负责（B2 的 deadline 调 interrupt）

---

## 6. 任务清单

| # | 任务 | 验收 |
| --- | --- | --- |
| **E1-1** | 录一份**成功**的 `--json` 流（需要 `DEEPSEEK_API_KEY`），落 `test/fixtures/dsh/*.jsonl` | 文件里注明录制时间与命令；不得手工伪造 |
| **E1-2** | NDJSON 解析器 + 事件映射（含未知类型） | 回放 E1-1 的录制，事件序列快照 |
| **E1-3** | 错误判定：exit 0 + reason.kind=error → failed | 用本机真实失败流做测试（现成） |
| **E1-4** | interrupt 杀进程 + 无残留 | SIGTERM 后 `pgrep` 为空 |
| **E1-5** | `lifecycle` 与 `interruptedBy` 两处抽象扩展 | 类型 + A 层回归测试仍绿 |
| **E1-6** | 两跳：lead(codex/ACP) → worker(dsh) 真跑 | 若环境缺凭证，如实标注 |

---

## 7. 验收

```bash
npm test && npm run typecheck
# 真机（需要 DEEPSEEK_API_KEY）
DEEPSEEK_API_KEY=… node apps/server/dist/index.js --config ./orbit.config.dsh.json
```

配置示例（`orbit.config.json` 增加一段）：

```json
"harnesses": {
  "dsh": { "command": "dsh", "args": [] }
},
"seats": [
  { "seatId": "agent://dsh/worker-1", "harness": "dsh", "cwd": "/abs/proj", "role": "worker" }
]
```

判据：一句话让 lead 派活给 dsh 座位，dsh 的 final.text 出现在 lead 的回答里，任务状态走完 queued→running→done。

---

## 8. 我审查时会盯的点

1. 是否把退出码当成成功判据（最大的坑）
2. 未知事件的告警是否每种一次（不是每条一次）
3. `interrupt` 之后进程是否真的没了（含孙进程）
4. seat 空闲时 `health()` 返回 idle 而不是 offline
5. 事件映射里有没有塞 ACP 词汇（抽象污染的迹象）
6. 录制夹具是否是真跑出来的（文件头要有命令与时间）
7. 一个任务一个进程时，stderr 是否被收集（诊断全靠它）

---

## 9. 完成 E1 之后

六家里有了两类完全不同的接入方式（ACP 长连接 / one-shot CLI），`AgentEvent` 的抽象才算被证明。
之后 OpenCode / OpenClaw / Hermes 都是同一层里的第三种形态，成本会低很多。
M0a 的真机验收仍然是最高优先级——E1 不替代它。
