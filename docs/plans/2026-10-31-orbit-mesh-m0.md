# M0 实施计划 — 打通两跳

- 日期：2026-10-31
- 依赖：`2026-10-31-orbit-mesh-design.md` v0.2（决策 D1–D4 已锁定）
- 目标：在 UI 里对主 Agent 说一句话，它把活派给另一个 harness 的 Agent，做完回报，全程状态与动效正确

---

## 0. 环境事实（已实测，非假设）

| 项 | 结论 |
| --- | --- |
| Node | v20.20.1 |
| npm | 10.8.2 安装崩溃（arborist peer 解析缺陷）→ **必须用 npm ≥ 11**，实测 11.21.1 正常 |
| registry | npmmirror，安装 40 包 / 6s |
| pnpm | corepack 需写 `~/.cache/node/corepack`，受限沙箱 EPERM → 放弃 pnpm，改 npm workspaces |
| 已装依赖 | zod 4.6.7 / vitest 5.0.5 / typescript 5.9.3 |

启动方式统一为：`npm install`（首次可能需 `npx -y npm@11 install`）+ `npx vitest run`。

---

## 1. 任务分解（每个任务 2–5 分钟，TDD：先红后绿）

### Phase A · 协议与传输

- [x] **A1 协议 schema**：Seat / TaskEnvelope / AgentReport / AgentEvent + 状态推导
  - 验收：`vitest run --root packages/protocol` 14 用例全绿；`tsc --noEmit` 无错
  - 产出：`packages/protocol/src/schemas.ts`
- [ ] **A2 ACP stdio 传输**：spawn 子进程、按行切 JSON-RPC、请求/响应配对、超时
  - 先写测试：对一个假 ACP 进程（`node -e` 脚本）发 `initialize`，断言收到 handshake、未知 id 被丢弃
  - 验收：`initialize` → `agentInfo` 往返成功；进程崩溃时 reject 而非挂死
- [ ] **A3 ACP 会话生命周期**：`session/new` / `session/prompt` / `session/cancel` / `session/load`
  - 验收：一次 prompt 能收到 `session/update` 通知流直到 `stopReason`
- [ ] **A4 ACP → AgentEvent 映射**：message chunk→`text.delta`，tool call→`tool.call`/`tool.result`，permission→`approval.requested`
  - 验收：用录制的 ACP 报文回放，产出的事件序列与快照一致（契约测试）
- [ ] **A5 AcpAdapter**：实现 `AgentAdapter`：probe / createSeat / submit / interrupt / dispose
  - 验收：对 Hermes 实跑 `hermes acp --check`；对 Claude Code 跑 `npx @zed-industries/claude-code-acp`

### Phase B · 编排核心

- [ ] **B1 SeatRegistry**：注册/查找/心跳；每 seat 单飞队列
  - 验收：并发提交 3 个任务到同一 seat，串行执行且顺序正确
- [ ] **B2 TaskRouter**：生成信封、防环（maxHops）、幂等（idempotencyKey）、超时与取消
  - 验收：A→B→A 的环被拒绝并回报 `blocked`；重复 key 只建一个任务
- [ ] **B3 Broker**：事件总线 + 订阅 + 断线重放的 `seq`
  - 验收：断开 3 秒后重连，事件无缺口、无重复

### Phase C · 服务端

- [ ] **C1 HTTP + WS**：Fastify 起服务，`/ws` 推事件、收输入
- [ ] **C2 MCP server**：`mesh.list_agents` / `delegate` / `status` / `report`
  - 验收：用 MCP Inspector 或手写 stdio 客户端列出 4 个工具并能调用
- [ ] **C3 启动器**：`npx orbit-mesh` 一行起服务并打印 URL

### Phase D · 前端

- [ ] **D1 三栏骨架**：Harness Rail / 对话区 / 任务树，状态点五态齐全
- [ ] **D2 对话流**：流式 token 追加、工具卡折叠、自动滚动到底部
- [ ] **D3 派活卡 + 任务树**：内联卡片可展开子 Agent 实时输出
- [ ] **D4 动效层**：SVG overlay、光点飞行、呼吸环、回报弹簧卡（参数见设计文档 §8.3）
  - 验收：60fps；动画中断后状态复位；`prefers-reduced-motion` 下降级为淡入
- [ ] **D5 假数据原型页**：`/proto` 路由，用假事件流把动效调好再接真数据

### Phase E · 跨协议验证（M0b）

- [ ] **E1 DSH adapter**：`dsh headless "<task>"` 解析输出为 AgentEvent
- [ ] **E2 端到端**：Claude Code（主）→ Hermes（子）→ DSH（孙，仅 1 跳验证）

---

## 2. 端到端验收脚本

1. `npx orbit-mesh` → 浏览器打开，侧栏显示已配置的 harness
2. 对主 Agent 说："让 Hermes 那边跑一下 `npx vitest run`，把失败用例贴回来"
3. 观察三件事：光点从主 Agent 飞到 Hermes 座位 / Hermes 状态变 `working` 且呼吸 / 完成后报告卡弹回对话区
4. 刷新页面：状态、任务树、历史消息全部还在
5. 把 lead 移交给 Hermes，重复第 2 步（验证 D2 决策）
6. 拔掉 Hermes 进程：座位应在 2s 内变 `offline`，不残留 `working`

---

## 3. 停点与降级预案

| 触发条件 | 降级动作 |
| --- | --- |
| A2 ACP 握手 30 分钟内不通 | 改用 `claude -p --output-format stream-json`（T2 层），ACP 延后 |
| Claude Code ACP 包行为异常 | 主 Agent 先用 Hermes（原生 ACP），Claude Code 走 JSONL |
| DSH headless 输出无结构 | 改接 `dsh web` 的 HTTP+WS（需 token） |
| 动效影响输入延迟 | 动画与事件解耦，事件立即渲染、动画异步播放 |

---

## 4. 完成定义（DoD）

- 5 条验收脚本全过
- `npm test` 全绿，`npm run typecheck` 无错
- 关键路径有录制回放的契约测试（adapter 层），防止 CLI 升级静默失效
- README 写清：如何配置各 harness、如何新增一家
