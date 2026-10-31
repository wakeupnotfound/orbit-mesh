# D5 规格 — 前端原型与动效定稿（apps/web）

- 日期：2026-10-31
- 模块：`apps/web`（新包 `@orbit/web`）
- 前置：B1（含 S1/S3 修复）
- 交付物：一个**不连后端**、用脚本化假事件驱动的可跑原型。目标是把"手感"定下来

---

## 0. 为什么先做这一块

到 B1 为止，系统的正确性已经能用测试证明。剩下的部分是**唯一无法用测试证明的**：它看起来是否像一个真实的控制台，
派活的那一下是否有"任务真的飞出去了"的实感。

这类东西的迭代周期最长（改一版动效要重新感受一遍），而 C 层（HTTP/WS/MCP）是机械劳动、风险最低。
所以顺序上先 D5：**先把脸做出来，再把神经接上**。

同时，D5 会顺手冻结 WS 信封——C1 之后只是把假数据源换成真连接，UI 一行不用改。

---

## 1. 技术栈与目录

```text
apps/web/
├── index.html
├── vite.config.ts
├── src/
│   ├── main.tsx
│   ├── App.tsx
│   ├── transport/           # 数据源抽象
│   │   ├── types.ts         # ServerFrame / ClientFrame
│   │   ├── fake.ts          # 脚本化场景回放
│   │   └── ws.ts            # 预留，D5 不实现
│   ├── state/
│   │   ├── store.ts         # seats / tasks / messages / seq
│   │   └── reduce.ts        # AgentEvent -> store 的纯函数
│   ├── components/
│   │   ├── HarnessRail.tsx
│   │   ├── ChatPanel.tsx
│   │   ├── TaskGraph.tsx
│   │   ├── ApprovalInbox.tsx
│   │   └── PacketLayer.tsx  # SVG overlay 动效层
│   └── scenes/
│       ├── single-hop.ts
│       ├── three-hop.ts
│       └── failure.ts
```

React 19 + Vite + TypeScript + Tailwind v4 + Framer Motion。图用原生 SVG（不引 React Flow，原型阶段不需要）。

---

## 2. 冻结 WS 信封（C1 将照此实现）

```ts
type ServerFrame =
  | { v: 1; seq: number; type: "hello";     payload: { serverId: string; resumed: boolean } }
  | { v: 1; seq: number; type: "snapshot";  payload: { seats: SeatView[]; tasks: TaskView[]; lastSeq: number } }
  | { v: 1; seq: number; type: "event";     payload: AgentEvent };

type ClientFrame =
  | { v: 1; type: "send";   payload: { text: string } }
  | { v: 1; type: "resume"; payload: { lastSeq: number } }
  | { v: 1; type: "approval"; payload: { approvalId: string; optionId: string } };
```

要点：
- `seq` 由服务端单调分配，客户端用 `resume.lastSeq` 补洞；补不上时服务端回 `snapshot`
- 所有 `event.payload` 必须能被 `AgentEventSchema.parse` 通过——**D5 的假数据也必须过这一关**（防止假数据与真实协议漂移）

---

## 3. 布局

```text
┌───────────────┬───────────────────────────────┬──────────────────┐
│ Harness Rail  │  Lead Chat                    │  Task Graph      │
│ 264px         │  flex                          │  320px           │
│ 每 harness 一  │  流式文本 / 工具卡 / 派活卡     │  DAG + 审批抽屉   │
│ 组座位，可折叠 │  底部输入框                     │                  │
└───────────────┴───────────────────────────────┴──────────────────┘
```

响应式：< 1200px 收起右栏（抽屉）；< 900px 侧栏变顶部横向条。

**视觉方向**：深色"控制台"质感，不用通用后台配色。
- 画布 `#0B0E14`，面板 `#12161F`，分隔线 `#1E2430`
- 每个 harness 一个识别色（Claude 琥珀 / Codex 青绿 / Hermes 金 / DSH 蓝 / OpenClaw 橙 / OpenCode 紫）
- 数字一律 `font-variant-numeric: tabular-nums`（计时器跳动不抖）
- 发光只用 1px 内阴影 + 低透明度外发光，不要大面积 blur

---

## 4. 五种座位状态

| 状态 | 视觉 | 动效 |
| --- | --- | --- |
| `idle` | 半透明实心点 6px | 无 |
| `working` | 实心环 + harness 色发光 | 呼吸 1.8s + 三段均衡器（60ms 错峰） |
| `waiting` | 琥珀环 | 2s 低频脉冲 |
| `error` | 红点 + 感叹 | 单次 180ms 抖动 |
| `offline` | 空心灰环 | 无 |

状态只从 `AgentEvent` 推导（`run.started / approval.requested / run.finished`），**不允许轮询，不允许本地猜测**。

---

## 5. 四组动效（精确参数，照着实现）

| 场景 | 动效 | 参数 |
| --- | --- | --- |
| 派活·同 harness | 光点从 lead 卡片边缘沿贝塞尔短弧飞向目标座位 | 240ms，`cubic-bezier(.22,1,.36,1)`，光点 8px + 32px 彗尾 |
| 派活·跨 harness | 先飞到中央 Mesh 节点"跃迁"，再飞向目标 | 520ms，45% 处节点闪一次（120ms） |
| 接单 | 目标环外扩 2 次，切 `working` | 400ms ×2 |
| 干活 | 环形 conic-gradient 旋转 + 均衡器 | 1.8s linear 循环 |
| 回报 | 反向光点（青）+ 报告卡弹性入聊天区 | 360ms，`spring(stiffness 260, damping 24)` |
| 失败 | 红边 + 抖动 + 连线断裂 | 180ms，±3px |
| 并发多单 | 光点 60ms 错峰，最多 8 个，超出合并为一次爆点 | — |
| 降级 | `prefers-reduced-motion`：150ms 淡入，无位移 | — |

**工程约束**（这几条是审查重点）：
- 单一 `<svg class="packet-layer" pointer-events="none">` 覆盖层，坐标由 `getBoundingClientRect` + `ResizeObserver` 计算
- 只动 `transform` / `opacity`，禁止动 `left/top/width/height`
- 卡片重排用 Framer Motion 的 `layoutId`
- **动画被中断必须复位**（关掉一个正在飞的光点、切走页面、reduced-motion 切换）

---

## 6. 三个脚本化场景

用 `FakeTransport` 按时间轴回放，每个场景一键重放：

| 场景 | 内容 | 验证点 |
| --- | --- | --- |
| `single-hop` | lead(codex) 派活给 hermes，12 秒完成，回报 | 光点飞行、接单、呼吸、回报卡 |
| `three-hop` | lead → A(hermes) → B(codex)，B 失败后 A 重试成功 | 任务树、并发光点、失败抖动、状态回落 |
| `failure` | 审批请求 → 用户拒绝 → 任务 cancelled → 座位 offline | 审批抽屉、错误态、灰色断线 |

每个脚本的每条事件都必须先过 `AgentEventSchema.parse`，不过就抛出——**假数据不许绕过协议**。

---

## 7. 任务清单

| # | 任务 | 验收 |
| --- | --- | --- |
| **D5-0** | 修 B1 的 S1（submit 挂起）与 S3（取消误杀下一任务）+ 给 FakeAdapter 加 `interruptDelayMs` | 评审的 3 条探针进仓库 |
| **D5-1** | `apps/web` 脚手架 + Tailwind 主题变量 | `npm run dev -w @orbit/web` 起得来 |
| **D5-2** | `Transport` 抽象 + `FakeTransport` + 三个场景脚本 | 事件全部过 zod，重放可暂停/单步 |
| **D5-3** | 三栏布局 + 五个状态点 + 响应式 | 1200/900 两个断点不破版 |
| **D5-4** | 对话流：流式追加、自动滚动（用户上滑时暂停）、工具卡折叠 | 长文本不抖 |
| **D5-5** | 动效层四组 + reduced-motion 降级 | 见 §5 参数 |
| **D5-6** | 任务树 + 审批抽屉 | DAG 布局稳定，节点不重叠 |
| **D5-7** | 性能与录屏 | DevTools 60fps；产出一段 20s 的 demo 录屏 |

---

## 8. 验收

```bash
npm run dev -w @orbit/web     # 打开 /demo
npm test                       # 全仓绿（含 D5-0 的修复）
```

硬指标：
1. 三个场景可一键重放，状态与事件严格一致（不出现"已结束还在转圈"）
2. 连续重放 5 次无内存增长、无动画残留
3. 开 reduced-motion 后无位移、无循环
4. 1920 与 1280 两个宽度下不破版
5. 录屏 20s，能看出"派活→干活→回报"的完整节奏

---

## 9. 我审查时会盯的点

1. 动画中断后是否真的复位（切场景时最容易看出）
2. 有没有动 `width/height/top` 触发重排
3. 状态是推出来的还是被本地"乐观更新"过
4. 事件乱序/重复到达时 UI 是否稳定（用 seq 去重）
5. 对话自动滚动是否会在用户阅读时把人拽回底部
6. 颜色对比度（深色底上的灰色小字最容易不达标）
7. 键盘可达性：审批抽屉能否 Tab 操作、Esc 关闭
8. 假数据是否严格过 schema（这条会决定 C 层接入时会不会爆）

---

## 10. 完成 D5 之后

只剩两块：C（HTTP/WS + MCP 工具 + 启动器，把真数据接进这个 UI）与 E（DSH 跨协议验证）。
M0a 的"两跳"到那时就能在真实 harness 上跑通。
