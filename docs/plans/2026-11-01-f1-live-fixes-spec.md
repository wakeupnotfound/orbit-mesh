# F1 规格 — 修复实机测试暴露的 6 个问题

- 日期：2026-11-01
- 前置：无（当前 main 即可开工）
- 判定：用同一套 Puppeteer 脚本复测，6 条全过

---

## P0-1　帧走正规 reducer（一次性解锁 3/4/5）

**问题**：`App.tsx` 用 `Object.assign(state, …)` 改 React state，且 effect 闭包捕获的是首次渲染的旧对象。

**改法**：把 reducer 从"只认 AgentEvent"升级成"认整个 ServerFrame"。

```tsx
// apps/web/src/state/reduce.ts
export type UiAction =
  | { kind: "frame"; frame: ServerFrame }
  | { kind: "local"; message: ChatMessage };   // 本地回显用，见 P0-2

export function reduceAction(state: StoreState, action: UiAction): StoreState {
  if (action.kind === "local") {
    return { ...state, messages: [...state.messages, action.message] };
  }
  const f = action.frame;
  switch (f.type) {
    case "event":    return reduceEvent(state, { ...f.payload, seq: f.seq });
    case "task":     return reduceTask(state, f.payload);
    case "seat":     return reduceSeat(state, f.payload);
    case "snapshot": return applySnapshot(state, f.payload);   // 整体替换，不要 mutate
    case "hello":    return { ...state, lastSeq: f.seq };
  }
}
```

```tsx
// App.tsx
const [state, dispatch] = useReducer(reduceAction, initialStoreState);
// effect 里只 dispatch，不读 state
const unsub = transport.onFrame((frame) => dispatch({ kind: "frame", frame }));
```

**验收**：
- 任务从 queued→running→done 时，右栏卡片实时变色（不是刷新后才对）
- 发消息瞬间左栏 lead 座位变 working
- `.packet-layer circle` 在派活后 100ms 内计数 ≥ 1

⚠️ 注意：`reduceTask` 现在只更新 tasks，**不产生 packet、不改 seat 状态**。
修完状态通道后，把这些副作用补进 reducer：
- task 变 running → 目标座位 working + push dispatch packet（跨 harness 520ms / 同 harness 240ms）
- run.finished → 座位回落 + push return packet

---

## P0-2　用户消息本地回显

- `handleSendMessage` 先 `dispatch({ kind: "local", message: { sender: "You", channel: "user", text } })`，再发 WS 帧
- 渲染时 `sender === "You"` 的气泡右对齐、用中性色，与 Agent 明显区分

**验收**：回车后 < 50ms 出现自己的气泡。

---

## P0-3　首 token 前的反馈

三个层次，缺一不可：

1. **发送即进入"提交中"**：输入框清空、按钮进 loading 态、禁止重复提交
2. **typing 指示**：lead 座位转 working 后，聊天区底部出现 `Agent 正在思考… 3.2s` 的计时行（每秒更新）
3. **首字到达时**：typing 行消失，文本开始追加

**验收**：从点击到第一个字之间，屏幕上始终有一个会动的元素，且计时器在走。

---

## P1-1　角色与 leader 管理（对应你的 1、2）

### 后端

| 方法 | 路由 | 作用 |
| --- | --- | --- |
| `POST` | `/api/seats` | 新增座位 `{ seatId, harness, cwd, role, label }` → `adapter.createSeat` + `registry.addSeat` |
| `PATCH` | `/api/seats/:id` | 改 `role`（内部走 `registry.setRole`，返回 `{previousLead,newLead}`） |
| `DELETE` | `/api/seats/:id` | `adapter.dispose` + 移除 |
| `POST` | `/api/leader` | 等价于 PATCH role=lead，单独留一个语义清晰的接口 |

每次变更后广播 `seat` 帧（D5 已支持的帧类型），前端无需额外逻辑。

WS 侧可再加 `seat.add / seat.role / leader` 三种 ClientFrame，与 HTTP 二选一即可（建议先 HTTP，简单）。

### 前端（左栏）

- 顶部加 `+ 添加 Agent`：下拉选 harness（只列 probe 成功的）、填 cwd、选 role
- 每张座位卡右上角 `⋯` 菜单：`设为主 Agent` / `改为工作 Agent` / `移除`
- 换帅时播放一次"指挥棒"过渡（读接口返回的 `previousLead/newLead`）

**验收**：不改配置文件、不重启，能在页面上加一个座位、把它设成 lead，然后立刻派活成功。

---

## P1-2　显示真实 Agent 身份（对应你的 6）

ACP `initialize` 已经返回 `agentInfo: {name, version}`（我们只是没往上带）。

- `SeatEntry` 增加 `agentName` / `agentVersion`
- `SeatView` 带上这两个字段
- 左栏主标题显示 `agentName`，副标题显示 `harness · seatId`
- 两者不一致（配置 claude-code，实际 Antigravity）时，在卡片上打一个琥珀色"配置不符"角标，并写进日志

**验收**：左栏显示 "Antigravity"，而不是 "Claude Code"。

---

## P2-1　report 块渲染成卡片

Agent 的回复里如果有 `report` 代码块，从正文里剥离，渲染成结构化卡片（status 徽章 + summary + evidence 列表）。
剥离失败就原样显示（不要丢内容）。

## P2-2　任务卡截断

goal 超过 3 行用 `line-clamp-3`，hover 显示完整；卡片宽度固定在面板内，不允许撑破。

---

## 复测脚本（我会用同一套）

```text
1. 打开 Live 页面 → 发一句话
2. 断言：< 50ms 出现用户气泡；< 1s 座位变 working；typing 计时在走
3. 断言：文本是逐字追加的（每 200ms 采样长度单调递增 ≥ 3 次）
4. 派活场景：断言 packet-layer circle 出现过 ≥ 1 次
5. 页面加一个 dsh 座位并设为主 → 派活成功
6. 左栏显示真实 agentInfo
```

---

## 建议顺序

P0-1 → P0-2 → P0-3 是一次提交（都在 App.tsx + reduce.ts，改完立刻能感知差异）。
P1-1 单独一次（动到 server + protocol）。
P1-2 和 P2 可以合并。

P0 三项加起来预计 2 小时内，做完你那 6 条里 3/4/5 就能明显好转。
