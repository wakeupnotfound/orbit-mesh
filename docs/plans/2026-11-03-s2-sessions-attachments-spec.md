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
