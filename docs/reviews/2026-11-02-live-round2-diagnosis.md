# 实机诊断（第二轮）— 重复输出 / 流式 / 主导权（2026-11-02）

- 实例：`127.0.0.1:53292`，lead = claude-code，worker = dsh
- 方式：拿到有效 token（`/api/bootstrap` 里直接返回）后，Puppeteer 实跑一次派活

## 证据

一次"让 dsh 数一下 .ts 文件"的请求，产生了 **两个 run**，两段文本都进了主聊天：

```text
run A (dsh worker)  → "69 ⏎ report{summary: '递归排除任意层级 node_modules…'}"   296 字
run B (claude lead) → "69 ⏎ report{summary: '.ts 文件共 69 个，含 .d.ts…'}"      315 字
```

页面上的气泡：

```text
You  10:30:37 让 dsh 数一下…
TOOL mcp__orbit-mesh__mesh_delegate
TOOL mcp__orbit-mesh__mesh_delegate SUCCESS
AGENT 10:30:45 69 [交付成果回报 DONE] 递归排除任意层级 node_modules…
AGENT 10:30:47 69 [交付成果回报 DONE] .ts 文件共 69 个…
```

## 结论

**#1 重复、#3 主导权、#4 动画是同一个设计缺口**：主聊天区没有区分"谁在说话"。

`ChatPanel` 就是 `messages.map(… )`，没有任何按座位或角色的过滤；而 reduce 里 `text.delta` 无条件生成一个 AGENT 气泡。
于是：

- worker 的流式输出直接进了主画面（而且比 lead 的总结**更早**出现）
- lead 又把同样的结论复述一遍
- 用户看到的就是"同一件事说了两遍"

## 顺带发现

| 问题 | 说明 |
| --- | --- |
| `/api/bootstrap` 明文返回 token | 本机任何进程都能拿到控制权；至少应只允许同源请求 |
| 旧 token 会无限重连 | 我拿昨天的 URL 测试时，60 秒内建立了 **76 条** WS 连接（1008 关闭后不停重试） |
| `agentName` 显示为 `@zed-industries/claude-code-acp` | 这是适配器包名，不是 Agent 身份；真正的 "Antigravity" 从 ACP 里拿不到 |

## 关于 #2「字符可以流式输出吗」

**已经在流式**：实测一次回复有 40+ 个 `text.delta`，间隔 30–50ms。

但观感不像打字机，原因有两个：
1. ACP 给的是**词级 chunk**（一次几个字），不是单字符；
2. 两个 run 的输出交错进同一个聊天区，视觉上是"整段整段跳出来"。

真正的"逐字"需要前端加一层渲染缓冲（收到即入队，按 30–50 字/秒匀速吐），代价是人为增加延迟。建议做成可开关的"平滑模式"，默认关闭。

## 修复方向

见 `docs/plans/2026-11-02-f2-message-routing-spec.md`。
