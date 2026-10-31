# 实机诊断报告 — 127.0.0.1:53292（2026-11-01）

- 方式：Puppeteer 接管你们的运行中实例，抓 WS 帧 + 逐 100ms 采样 DOM + 截图
- 配置：lead = `agent://claude-code/lead`，worker = `agent://dsh/worker-1`

## 一句话结论

你报的 6 个问题，**真正独立的根因只有 3 个**，其余是它们的症状：

| # | 你的描述 | 真正原因 |
| --- | --- | --- |
| 1 | 不能自定义 Agent 角色 | 没有这个功能（无 API 无 UI） |
| 2 | 不能选 leader | 后端有能力，但没暴露（无 API 无 UI） |
| 3 | 没有流式、等很久 | ①首 token 真的慢（~9.5s）②期间零反馈 ③你的消息根本没显示 |
| 4 | 动画没有体现 | **React 状态被绕过**，动画数据从未进入 state |
| 5 | 发消息后没马上反馈 | 用户消息不回显 + 无 typing 提示 |
| 6 | Agent 命名有问题 | 显示配置名，忽略 ACP 握手的真实 agentInfo |

---

## 根因 A：`App.tsx` 直接改写 React state（最严重）

```tsx
// apps/web/src/App.tsx:53-58
} else if (frame.type === "task") {
  Object.assign(state, reduceTask(state, frame.payload));   // ← 直接改 React 持有的对象
  dispatch({ type: "seat.ready", seatId: "" } as any);      // ← 假事件骗重渲染
}
```

而这个 effect 的依赖是 `[mode, activeScene]`（第 84 行），所以回调里闭包捕获的是**首次渲染时的 state 对象**。
第一次 `snapshot` 恰好作用在"当前对象"上所以生效；之后所有 `task` / `seat` 帧都在改一个**已经被替换掉的旧对象**，改动直接丢失。

**实测证据**：

- 任务跑了 2 个，`.packet-layer circle` 在 40 秒内采样 **最大值为 0**（动画数据没进 state）
- 左栏座位状态全程没有变成 working（seat 帧同样丢失）
- 右栏能看到任务，是因为它们来自连接时的 snapshot，不是之后的帧

**这一条同时解释了你说的 4 和 5 的一半**：不是动画写得不好，是动画从来没被触发。

---

## 根因 B：用户消息不回显

翻译层把 ACP 的 `user_message_chunk` 丢弃（防双份，设计如此），但前端**也没有本地回显**——
`handleSendMessage`（App.tsx:132）只往 WS 发了帧，没往 messages 里 push。

**实测**：整段会话里 `chat.innerText` 始终不包含我发的那句话。用户看到的是：打字 → 回车 → 屏幕毫无变化 → 9 秒后突然冒出 Agent 的回复。

---

## 根因 C：首 token 延迟 ~9.5 秒且无任何提示

实测时间线（t=0 为点击发送）：

```text
t=0.25s  task queued → running，run.started
t=4.5s   出现第一个工具卡（grep）
t=9.76s  第一个 text.delta
t=12s    回复完成
```

服务端是**即时**响应的（248ms 就把任务推进到 running），慢的是 Agent 本身（npx 冷启动 + 模型首 token）。
问题在于这 9.5 秒里 UI 什么都不显示：没有用户气泡、没有"正在思考"、座位也不亮。

---

## 其它可以直接确认的缺陷

| 现象 | 原因 |
| --- | --- |
| 回复里露出 `report` JSON 代码块 | 报告块被当普通文本渲染，没有解析成卡片 |
| 右栏任务卡文字溢出、把面板撑破 | 长 goal 没有 `line-clamp` |
| 座位显示 "Claude Code"，但 Agent 自称 "Antigravity" | 用的是配置里的 harness 名；ACP `initialize` 返回的 `agentInfo` 被丢弃 |

---

## 关于 1 和 2

- `SeatRegistry.setRole` 已经实现（含单 lead 不变量），但**没有任何入口**：HTTP 只有 `/api/bootstrap /healthz /api/state /api/send`，
  WS 的 `ClientFrame` 只有 `send / resume / approval`。
- 新增座位、指定 leader、移除座位，全都要改配置文件再重启。

也就是说：后端能力有 70%，缺的是"把它暴露出来"和"让用户能操作"。

---

## 修复优先级

| 优先级 | 内容 | 影响 |
| --- | --- | --- |
| **P0** | 帧走正规 reducer（删掉 `Object.assign(state)`） | 一次性修好动画、座位状态、任务实时更新 |
| **P0** | 用户消息本地回显 | 发消息立刻有反馈 |
| **P0** | 首 token 前的 typing 指示 + 计时 + 座位立即 working | 把 9.5 秒的空白变成"看得见的等待" |
| **P1** | 角色 / leader 管理（HTTP + WS + 左栏 UI） | 你的 1、2 |
| **P1** | 显示 ACP `agentInfo`，与配置名不一致时提示 | 你的 6 |
| **P2** | report 块渲染成卡片、任务卡截断 | 观感 |

具体改法见 `docs/plans/2026-11-01-f1-live-fixes-spec.md`。
