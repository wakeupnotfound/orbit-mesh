# S2 规格 — 会话（新建 / 历史）与附件（图片 / 文件）

- 日期：2026-11-03
- 现状：单本账、单一聊天流；`ChatMessage` 无附件字段；`TaskEnvelope` 无附件；`JournalRecord` 无 `sessionId`

---

## 一、会话

### 1.1 数据模型

```ts
// 账本记录增加会话维度
interface JournalRecord {
  seq: number; ts: string; bootId: string;
  sessionId: string;          // 新增
  frame: ServerFrame;
}

// ORBIT_HOME/sessions.json
interface SessionMeta {
  id: string;                 // sess_<ts>_<rand>
  title: string;              // 默认取首条用户消息前 40 字
  createdAt: string; updatedAt: string;
  lastSeq: number;            // 该会话最后一条记录的 seq，用于补洞
  archived?: boolean;
}
```

**迁移**：现有 `events.jsonl` 里的记录没有 `sessionId`，启动时统一归入 `sess_legacy`（标题"历史会话"），不改写原文件，只在读取时补默认值。

### 1.2 语义（三个必须说清的点）

1. **seq 仍然全局单调**，跨会话连续；每个会话只记自己的 `lastSeq` 用于断线补洞。
2. **座位（seats）是全局的，任务是会话的**。切换会话不重启 Agent；A 会话里在跑的任务继续跑，事件只进 A。
3. **"新会话"清的是 Orbit 的对话上下文，不是 Agent 的记忆**。同一个 seat 的 ACP/DSH 会话默认复用——
   否则每开一个新会话都要重建 ACP session（慢 + 贵）。UI 上要写一句提示，别让用户误以为换会话 = 换脑子。

### 1.3 服务端

| 方法 | 路由 | 说明 |
| --- | --- | --- |
| POST | `/api/sessions` | 新建，返回 `{ id }` |
| GET | `/api/sessions` | 列表（id/title/updatedAt/messageCount/runningTasks） |
| PATCH | `/api/sessions/:id` | 重命名 |
| DELETE | `/api/sessions/:id` | 归档（软删，账本保留） |

- WS 握手改为 `/ws?t=&session=<id>`；不带 session 时用最近一个会话，没有就新建
- `snapshot` 只带该会话的 `messages / subThreads / tasks / lastSeq`
- **事件路由**：bus 广播前按 `frame.sessionId` 过滤，只推给订阅该会话的连接（不要靠前端过滤，会泄漏）
- 投影：每个会话独立 fold，按 `sessionId` 缓存，新帧到达增量更新

### 1.4 前端

- 左栏顶部 `＋ 新会话`
- 会话列表：标题 / 相对时间 / 消息数 / 运行中圆点；按 `updatedAt` 倒序
- 点击切换：断开旧订阅 → 连新 session → 收 snapshot → 复位动画层（飞行中的纸飞机必须清掉）
- 标题双击可改；空会话显示引导语

---

## 二、附件

### 2.1 存储与限制

```text
\${ORBIT_HOME}/attachments/<sessionId>/<sha256>.<ext>
```

| 限制 | 值 | 理由 |
| --- | --- | --- |
| 单文件 | 20 MB | 再大就该给路径而不是上传 |
| 单条消息合计 | 30 MB | 防止一次拖 10 个视频 |
| 图片 | ≤ 8 MB（超过自动压缩到长边 2048 / JPEG q80） | ACP 要 base64 内联，模型侧有 token 成本 |

文件名净化（去 `..`、去路径分隔符），同一内容按 sha256 去重。

### 2.2 API

| 方法 | 路由 | 说明 |
| --- | --- | --- |
| POST | `/api/attachments?session=<id>` | multipart 上传 → `{ id, name, mime, size, kind, sha256 }` |
| GET | `/api/attachments/:id` | 下载/预览（同源 + token） |

### 2.3 协议

```ts
AttachmentSchema = { id, name, mime, size, kind: "image" | "file", sha256 }
ChatMessage.attachments?: Attachment[]
// send 帧：文本可为空，只要有附件
ClientFrame.send = { text: string; attachments?: string[] }   // id 数组
```

### 2.4 真正送到 Agent 手里（关键，别只做 UI）

`session/prompt` 本来就支持 `ContentBlock[]`，现在只发了 text。改成：

| 附件类型 | ACP | DSH headless |
| --- | --- | --- |
| 图片 | `{ type: "image", data: base64, mimeType }` | 落到 `.orbit-attachments/`，prompt 里给绝对路径 |
| 文本/代码文件 | `{ type: "resource_link", uri: "file://…", name }` | 同上 |
| 其它二进制 | prompt 里写路径，让 Agent 自己决定读不读 | 同上 |

`AcpAdapter.submit` 需要从 `seat.session.prompt(promptText)` 改为构造 `ContentBlock[]`（第一块是现有 `renderPrompt` 文本）。
`TaskEnvelope` 增加 `attachments?: Attachment[]`，由 `mesh.delegate` 透传（子任务也能带附件）。

### 2.5 前端

- 输入框：拖拽 / 粘贴 / 📎 选择；上传中显示进度，失败可重试
- 附件 chips：缩略图 + 删除按钮；发送前可移除
- 气泡：图片网格（点击放大），文件 chip（图标 + 名称 + 大小，点击下载）
- 纯附件消息（无文本）也要能发

---

## 三、任务清单

| # | 任务 | 验收 |
| --- | --- | --- |
| S2-1 | 账本加 `sessionId` + 迁移到 `sess_legacy` | 老账本能读，历史会话可见 |
| S2-2 | sessions.json CRUD + 四条 API | 新建/列表/改名/归档 |
| S2-3 | WS 握手带 session + snapshot 按会话裁剪 + 事件按会话路由 | A/B 两会话并发，事件互不串台 |
| S2-4 | 投影按会话缓存 | 切换会话 < 150ms |
| S2-5 | 左栏会话列表 + 新建/切换/改名 | 切换后动画层复位，无残留纸飞机 |
| S2-6 | 附件上传/存储/下载 + 限制校验 | 20MB 文件被拒并给明确错误 |
| S2-7 | `send` 带 attachments + ChatMessage 渲染 | 图片内联、文件 chip |
| S2-8 | ACP/DSH 附件送达 | lead 的回复里能提到图片内容；子任务也能带附件 |
| S2-9 | 孤儿附件 GC | 归档会话后附件在 7 天内被清 |

---

## 四、验收

1. 新建会话 → 空聊天；旧会话还在列表；切回去历史完整
2. 刷新 + 重启服务 → 会话列表与各会话内容都还在
3. 拖一张 png + 一个 pdf 发送 → 气泡显示缩略图与文件 chip → **lead 的回复里能描述图片内容**（这条证明附件真的送到了 Agent，而不只是画在界面上）
4. 会话 A 在跑任务时切到 B → B 看不到 A 的事件；切回 A 任务仍在跑
5. 上传 25MB 文件 → 明确被拒，页面不卡

---

## 五、风险

| 风险 | 对策 |
| --- | --- |
| 图片 base64 撑大 prompt | 超 2MB 先压；单条消息最多 4 张图 |
| 切换会话时 WS 重连，动画残留 | 切换时清空 packet 层（和场景切换同一套复位逻辑） |
| 老账本迁移出错 | 只读兼容（缺 `sessionId` 视为 `sess_legacy`），不改写原文件 |
| 会话多了列表变慢 | 列表只读 sessions.json，不扫账本；messageCount 增量维护 |
| 附件把工作区搞脏 | 存 `ORBIT_HOME` 下，不进仓库；DSH 用的临时目录在会话结束时可清 |

---

## 六、修订 v0.2 —— 记忆策略与工作区（2026-11-03 追加）

### 6.0 先回答一个前提问题：不复用记忆会不会撑爆上下文？

**会，但撑爆的不是 Orbit 的账本，是 harness 自己的会话。**

- Orbit 发给模型的永远只有 `renderPrompt(task)`——**账本里的历史不会回灌给模型**，所以 Orbit 侧不存在"越聊越大"。
- 真正累积的是 **ACP session**（Claude Code / Codex 各自维护的对话上下文）。它随每一轮任务线性增长：
  每次请求都要重发整段历史 → 费用和延迟线性上涨 → 最终触发压缩（有损）或直接失败。
- DSH 是 one-shot，每个任务一个新进程，**天然没有跨任务记忆**（除非我们显式传 `--session-id`）。

所以结论不是"要不要复用"，而是**"什么时候重置"**。

### 6.1 记忆策略（决策）

| 策略 | 行为 | 采用 |
| --- | --- | --- |
| **A. 1:1 映射** | 新建 Orbit 会话 ⇒ 新建 harness 会话（`session/new`），旧会话关掉 | ✅ **默认** |
| B. 显式 fork | 新建时可选"继承上一个会话的记忆"（复用同一 ACP session） | ✅ 作为选项 |
| C. 永久复用 | 一个 seat 一个 harness 会话跑到底 | ❌ 上下文必爆 |

**代价澄清**：`session/new` 本身很便宜（~100ms），贵的是模型第一次去读仓库。所以"每个 Orbit 会话一个新 harness 会话"
不会让产品变慢，反而让每轮请求的上下文回到最小。

配套三件事：

1. **上下文仪表**：`usage_update` 已经带 `contextUsed / contextSize`（schema 里已有）。座位卡上显示占比，
   >80% 时提示"该座位的上下文快满了，建议新开会话"。
2. **手动重置**：设置抽屉里每个座位一个"重置 Agent 记忆"按钮。
3. **自动兜底**：单会话任务数超过阈值（默认 40）时，在 UI 提示而不是静默压缩。

### 6.2 工作区选择（新增需求）

**工作区是"会话级"属性，不是座位级。**

```ts
interface SessionMeta {
  /* ...原有字段 */
  workspace: string;    // 绝对路径，新建会话时必须指定
}
```

原因：ACP 的 `cwd` 在 `session/new` 时就固定了，改不了。**换工作区 = 重建 harness 会话**——
这正好和 6.1 的重置是同一个原语。

### 6.3 一个原语同时解决两件事

给 `AgentAdapter` 加一个方法：

```ts
resetHarnessSession(seat: SeatHandle, opts?: { cwd?: string }): Promise<void>;
// ACP: session.close() → client.newSession({ cwd: opts.cwd ?? spec.cwd, mcpServers })
// DSH: 清掉 seat 的 sessionRef（下次 submit 自然开新会话）
```

- "新会话" → 对所有 seat 调这个（cwd 用新会话的 workspace）
- "换工作区" → 同上，只是 cwd 变了
- "重置记忆" → 同上，cwd 不变

### 6.4 冲突规则（必须定，否则会踩坑）

座位是全局的，一个 seat 同一时刻只能有一个 cwd。所以：

> **当另一个会话还有 running 任务时，禁止切换工作区**，UI 给出明确提示
> "会话 A 正在执行任务，完成后才能切换工作区"。

v1 用这条简单规则；M2 再做"每个会话独立 seat 实例"（那时同一个 `agent://codex/worker-1` 可以在两个会话里各有一份
ACP session，互不干扰）。

### 6.5 工作区选择 UI

- **新建会话弹窗**：工作区选择器 + 最近使用列表（最多 8 条）
- **Tauri 桌面端**：`tauri-plugin-dialog` 的目录选择器（原生）
- **Web 端**：路径输入框 + "校验"按钮（服务端检查：绝对路径、存在、是目录、是否 git 仓库）
- **顶栏**显示当前工作区（截断显示 + hover 全路径），点击可直接切换
- 校验接口：`POST /api/workspaces/validate { path }` → `{ ok, isGitRepo, error? }`

### 6.6 附件与工作区的关系

- 附件仍存 `ORBIT_HOME/attachments/<sessionId>/`，**不写进用户工作区**
- 但 DSH 需要给路径时，落一份到 `<workspace>/.orbit-attachments/`（会话结束时清理）
- 这个目录要加进 `.gitignore` 的示例，避免用户误提交

### 6.7 追加任务

| # | 任务 | 验收 |
| --- | --- | --- |
| S2-10 | `resetHarnessSession`（ACP + DSH 两个实现） | 重置后 `sessionRef` 变化，旧 ACP session 被 close |
| S2-11 | 会话 1:1 映射 + "继承记忆"选项 | 默认新会话上下文为空；勾选后沿用旧 session |
| S2-12 | 上下文仪表 + 80% 提示 | 座位卡显示 `12.4k / 200k` |
| S2-13 | 工作区选择（新建弹窗 + 顶栏切换 + 校验接口） | 切到另一个仓库后，Agent 的文件操作落在新目录 |
| S2-14 | 冲突规则：有 running 任务时禁止切工作区 | 提示文案准确，不丢任务 |

### 6.8 追加验收

6. 新建会话（默认）→ Agent 不认识上一个会话里的事；勾"继承记忆"→ 认识
7. 新会话选工作区 `/tmp/other-repo` → 让 Agent 数文件 → 数的是新仓库的
8. 会话 A 跑任务时试图切工作区 → 被拦住并给出提示

