# v0.1.0 双模式验收 — Web 与 Desktop

- 日期：2026-11-03
- 方式：Web 用无头浏览器发真实消息；Desktop 跑编译产物并观测 sidecar 生命周期

## 结论

**Web 模式：完全通过。Desktop 模式：通过**（默认数据目录在我的沙箱里被拦，换 HOME 后全链路正常）。

![web 模式](assets/v010-web.png)

## Web 模式

| 检查 | 结果 |
| --- | --- |
| `npm run build` + `npm start` | ✅ |
| 打开 `/?`（不带 token） | ✅ 自动取 token 连接，seq 增长 |
| 顶栏 | ✅ `SWARMDECK · MESH · 📁 orbit-mesh ▾ · seq · ⚙` |
| 会话列表 | ✅ "历史会话 3 轮对话" / "verify-s2 0 轮对话"（文案已改） |
| 座位卡 | ✅ model 胶囊 + 上下文空态（"该 harness 不上报" / "—"） |
| **发消息 → 回复** | ✅ "只回复两个字：收到" → AGENT 回复"收到" |
| 浏览器报错 | ✅ 0 条 |

## Desktop 模式

| 检查 | 结果 |
| --- | --- |
| 直接运行 `orbit-desktop`（默认 HOME） | ⚠️ 我的沙箱拦截 `~/Library/Application Support/.../events.jsonl`（EPERM）→ sidecar 报 Fatal 并退出 |
| 宿主对 sidecar 失败的处理 | ✅ 捕获 stderr、检测到 premature exit、走错误窗口分支 |
| 用 `HOME=<workspace>` 重跑 | ✅ desktop / sidecar / 3 个 agent 全部起来 |
| sidecar 参数 | ✅ `--sidecar --web-dist …/target/debug/web --home … --port 0 --ready-json` |
| 应用数据 | ✅ `events.jsonl / sessions.json / server.json{pid,port}` 全部生成 |
| `kill -9` 宿主 → 清理 | ✅ **t+6s** sidecar 与 agent 全部归零 |

第一条的 EPERM 是**我的运行沙箱**（workspace-write）拦了家目录写入，不是产品问题——你在本机跑是正常的。
但它顺带验证了失败路径：sidecar 起不来时，宿主不会静默，会拿到 stderr 并走错误窗口。

## P2：关停是串行逐座位，且 `session/close` 没设超时

`boot.ts:513` 的关停循环：

```ts
for (const seat of registry.list()) {
  await adapter.dispose(seat.handle).catch(() => {});   // 串行
}
```

而 `session.close()` 里的 `session/close` 请求走的是连接默认超时（15~30s）。

- 现状：3 个座位实测 ~6s 退出，还没撞上 10s 看门狗
- 风险：座位再多（或某个 ACP 不回 `session/close`），就会撞到 `process.exit(1)` 硬退，
  可能留下 agent 子进程

建议两行改动：

1. `Promise.allSettled(registry.list().map(s => adapter.dispose(s.handle)))` 并发关
2. `session/close` 显式传 `{ timeoutMs: 1500 }``

## 总评

两种模式都真的跑起来了：Web 是"打开就能用"，Desktop 是"双击就能用"。

`kill -9` 后 6 秒归零这件事值得记一笔：它证明看门狗确实在工作，但也说明**优雅关停本身有点慢**。
发布版不急着改，但你下次加 harness 时它会变成真问题——三个座位 6 秒，六个座位就 12 秒，正好撞线。
