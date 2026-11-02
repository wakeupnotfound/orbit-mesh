# F2 规格 — 消息路由、流式渲染与纸飞机动画

- 日期：2026-11-02
- 目标：修掉"结果重复""没有主导权""动画不像飞出去"
- 原则：**主聊天只属于 lead**，worker 的一切都是证据，不是发言

---

## 0. 一句话设计

现在系统里所有 Agent 共用一个聊天区，谁说话都往里扔，所以 worker 说一遍、lead 再说一遍。
F2 之后：**主聊天 = lead 的独白**，worker 的输出折叠进任务卡，只有 lead 复核后才能出现在主画面。

---

## 1. 消息路由（修 #1 与 #3）

### 1.1 让每条事件知道"谁在跑"

`run.started` 增加 `seatId`（向后兼容的可选字段）：

```ts
// packages/protocol
{ type: "run.started", runId, taskId, seatId?: string }
```

ACP/DSH 适配器发 `run.started` 时带上自己的座位 id。
前端 reducer 维护 `runId → seatId`，之后所有 `text.delta / tool.* / report` 都按这个映射归属。

（若无 `seatId`，退化为"归属 lead"，保证老数据不炸。）

### 1.2 消息分成两条流

```ts
// state/reduce.ts
messages: ChatMessage[];                    // 只放 lead 的（主聊天）
subThreads: Record<string, ChatMessage[]>;  // taskId → worker 的输出（子线程）
```

规则：
- 事件归属 lead → 进 `messages`
- 归属 worker → 进 `subThreads[taskId]`
- 主聊天里只留一条**占位卡**："已派活给 dsh/worker-1 · 运行中 3.2s"，点开看子线程

### 1.3 lead 必须复核（#3 的核心）

三层保证，从软到硬：

1. **提示词**：`renderPrompt` 增加一段给 lead 的固定约束
   ```text
   子 Agent 的回报是素材，不是结论。你必须：
   - 核对它的结论与证据是否一致（数量、路径、报错都要看）
   - 用你自己的话给出最终答复，禁止原样转贴
   - 如果证据不足，明确指出缺什么，而不是直接采信
   ```
2. **UI 状态**：worker 跑完但 lead 还没开口时，主聊天显示
   `worker-1 已交付 · 等待主 Agent 复核…`（带转圈），而不是直接甩出 worker 原文
3. **兜底**：lead 的 run 结束时若一条自己的文本都没产生，系统追加一条
   `⚠ 主 Agent 未给出结论，以下为原始回报（点击展开）`，并把子线程入口指过去

### 1.4 去重（修 #1 的另一半）

`WsTransport` 目前只记录 `lastReceivedSeq` 用于重连补洞，但没有丢弃旧帧。改：

```ts
// 收到帧时
if (frame.type === "snapshot") { this.lastReceivedSeq = frame.payload.lastSeq; accept(); }
else if (frame.seq > this.lastReceivedSeq) { this.lastReceivedSeq = frame.seq; accept(); }
else { /* 丢弃重复帧 */ }
```

配合：`close code 1008`（token 失效）时**停止重连**，页面顶部弹一条"连接已失效，点击刷新"，
不要再每 500ms 建一条新连接（我实测旧 token 下 60 秒建了 76 条）。

---

## 2. 流式渲染（#2）

**结论：本来就在流式**（实测 40+ 个 delta，间隔 30–50ms），只是被两件事掩盖了：
worker 文本混进主聊天、词级 chunk 一次跳好几个字。

### 2.1 平滑模式（新增，默认开启）

在前端渲染层加一个吐字缓冲，**不改数据层**：

```ts
// components/useTypewriter.ts
// 输入：target 文本（来自 reduce 的累积结果）
// 输出：displayed 文本，按 45 字/秒匀速增长
// 约束：永远不落后 target 超过 600ms；积压超过 200 字直接冲刷到最新
```

- 实现用 `requestAnimationFrame`，不要 `setInterval`
- 只对 `channel === "assistant"` 生效；工具卡、报告卡不套
- 顶栏加开关"平滑打字（默认开）"，关掉就退回"收到即渲染"

### 2.2 光标

正在输出的气泡末尾显示一个 2px 竖条（每 500ms 闪烁），结束时移除。
这是"它还在说话"的最强视觉信号，比转圈更直观。

---

## 3. 纸飞机动画（#4）

把现在的光点替换成纸飞机 + 虚线拖尾。**这是这次唯一需要动视觉的部分**。

### 3.1 形态

| 元素 | 规格 |
| --- | --- |
| 机身 | 纸飞机 SVG（16×16），白色描边 + 目标 harness 识别色填充，带 2px 发光 |
| 朝向 | 沿轨迹切线旋转：`rotate(atan2(dy, dx))` |
| 拖尾 | 从起点到当前位置的虚线，`stroke-dasharray: 5 6`，宽 1.5px，透明度 0.55 → 0 |
| 尾迹上限 | 只保留最近 240px，更早的部分渐隐（避免长距离拖一条脏线） |

### 3.2 轨迹

```ts
// 二次贝塞尔：控制点在两点连线中点上抬
const cx = (fromX + toX) / 2;
const cy = (fromY + toY) / 2 - 90;      // 上抬弧度，跨列时更明显
const point = (t) => ({ x: (1-t)**2*fromX + 2*(1-t)*t*cx + t**2*toX,
                        y: (1-t)**2*fromY + 2*(1-t)*t*cy + t**2*toY });
```

- 同 harness：控制点上抬 60px
- 跨 harness：轨迹先经过中央 Mesh 节点，经过时节点闪一次（120ms），再飞向目标
- 起点为"用户输入框"时（console → lead）：从输入框上沿起飞，不要从空白处冒出来

### 3.3 时序

| 事件 | 时长 | 缓动 |
| --- | --- | --- |
| 派活（dispatch） | 720ms | `cubic-bezier(.2,.8,.2,1)` |
| 回报（return） | 640ms | 同上，反向 |
| 到达瞬间 | 目标座位环 ping 一次（400ms）+ 卡片上抬 2px 回弹 | — |
| 并发上限 | 8 架，60ms 错峰；超出合并为一次爆点 | — |
| reduced-motion | 不位移，目标处 150ms 淡入 | — |

### 3.4 实现要点

- 每架飞机一个 `<g transform="translate(x,y) rotate(a)">`，内含 plane path；拖尾单独一个 `<path d="M… L…">`
- `stroke-dashoffset` 随 t 递减，产生"虚线流动"感（比静态虚线更像速度）
- 全程只改 `transform` / `opacity` / `stroke-dashoffset`
- 飞机离开屏幕或被中断时必须复位（切换场景、断线）

---

## 4. 顺手要修的

| 项 | 说明 |
| --- | --- |
| `/api/bootstrap` 泄露 token | 至少加 `Origin` 校验；更稳的是让前端从 cookie 读，不下发 JSON |
| 座位显示名 | 加 `displayName`（用户可编辑），默认取配置 label；`agentName` 只作副标题技术信息 |
| 任务卡展开 | 现在只有标题；改成点开就是子线程（worker 的完整输出 + 工具调用） |

---

## 5. 任务清单

| # | 任务 | 验收 |
| --- | --- | --- |
| F2-1 | protocol：`run.started.seatId` + 适配器带上 | 老事件仍可解析 |
| F2-2 | reducer：`runId→seatId`、`messages` vs `subThreads` 分流 | worker 文本不再进主聊天 |
| F2-3 | 主聊天占位卡 + 任务卡展开子线程 | 派活后主聊天只多一张卡 |
| F2-4 | lead 复核提示词 + "等待复核"状态 + 兜底提示 | worker 完成后不直接出结论 |
| F2-5 | WsTransport seq 去重 + 1008 停止重连 | 旧 token 不再狂建连接 |
| F2-6 | 平滑打字 + 光标 + 开关 | 观感连续，关掉退回即时 |
| F2-7 | 纸飞机动画（含拖尾、旋转、hub 闪、reduced-motion） | 截帧能看到飞机与虚线 |
| F2-8 | bootstrap token 收紧 + displayName | — |

---

## 6. 验收脚本

```text
1. 发"让 dsh 数 .ts 文件"
2. 断言：主聊天出现用户气泡 + 一张"已派活"卡；**不出现 worker 的原始文本**
3. 断言：worker 完成后出现"等待主 Agent 复核…"
4. 断言：lead 的最终答复只出现一次（文本长度与 delta 之和一致，无重复气泡）
5. 断言：派活瞬间 packet-layer 里出现 paper-plane path，带 dasharray 的 trail
6. 断言：重复刷新/重连后历史不重复追加
```

---

## 7. 建议顺序

F2-1 → F2-2 → F2-3 是一条链（先能分流，才谈复核和动画归属）；
F2-4 紧跟；F2-5 独立可并行；F2-7 纯视觉，可以最后做但最出彩。
