# M1 规格 — 事件溯源与历史持久化 (Event Sourcing & Snapshot Messages)

- 日期：2026-11-02
- 目标：解决刷新页面聊天记录丢失问题，为任务回放、成本统计和离线排查提供底层事件账本。
- 原则：**Append-Only 事件是唯一事实源，State / Messages / Tasks 都是事件的投影 (Projection)**。

---

## 0. 架构设计

```text
[ Agent Adapters / User Console ]
               │
               ▼ (AgentEvent)
        [ EventBus ]
        ┌──────┴─────────────────────────────────┐
        ▼                                        ▼
[ In-Memory Ring Buffer ]            [ Append-Only EventStore ]
 (最近 1000 条供实时 WS 广播)        (.orbit/events.jsonl 磁盘顺序写入)
                                                 │
                                                 ▼ (启动时重放)
                                     [ MessageProjection & Tasks ]
                                                 │
                                                 ▼ (WebSocket 连接时下发)
                                      [ Authoritative Snapshot ]
                                  { seats, tasks, messages, subThreads }
```

---

## 1. 协议扩展 (Protocol Layer)

### 1.1 ChatMessageSchema
在 `packages/protocol/src/schemas.ts` 中定义结构化 `ChatMessageSchema`，确保消息序列化与反序列化经过严格 Zod 校验。

### 1.2 增强 Snapshot Payload
```ts
// ServerFrameSchema
z.object({
  v: z.literal(1),
  seq: z.number().int().nonnegative(),
  type: z.literal("snapshot"),
  payload: z.object({
    seats: z.array(SeatViewSchema),
    tasks: z.array(TaskViewSchema),
    lastSeq: z.number().int().nonnegative(),
    messages: z.array(ChatMessageSchema).optional(),
    subThreads: z.record(z.string(), z.array(ChatMessageSchema)).optional(),
  }),
})
```

---

## 2. 存储引擎 (EventStore & Projection)

### 2.1 Append-Only JSONL 存储
- 文件位置：`path.join(orbitHome, "events.jsonl")`（默认 `.orbit/events.jsonl`）
- 单行格式：`{"seq": 1, "ts": "2026-11-02T11:50:00.000Z", "event": { ... }}`
- 写入方式：顺序追加写入，原子刷新。
- 启动重放：按行流式读取，按 sequence 还原 `EventBus.lastSeq`，并把历史事件重放进投影机。

### 2.2 服务端消息投影 (MessageProjection)
- 服务端复用与前端一致的分流投影机逻辑（主聊天归属 Lead，Worker 输出归属 `subThreads[taskId]`）；
- 当新客户端连接时，Snapshot 直接包含已聚合好的 `messages` 与 `subThreads`；
- 刷新页面时客户端瞬间呈现全部历史对话，无需网络往返补充分批请求。

---

## 3. 前端对接 (Web Layer)

### 3.1 applySnapshot 无缝融合
- `applySnapshot` 接收包含 `messages` 和 `subThreads` 的快照帧；
- 若本地已有未完成的用户本地消息，保留本地状态并与服务端权威快照合并；
- 会话刷新后派活卡、展开的子线程、审批卡片与最终答复 100% 还原。

---

## 4. 验收判据

1. **刷新不丢记录**：发一段任务让 lead 派活给 worker，等待交付完成后，在浏览器按 F5 刷新页面：
   - 主聊天立即恢复完整的用户气泡、派活卡片与 lead 最终答复；
   - 派活卡点击仍可正常展开查看子任务原始执行细节；
2. **服务重启恢复**：重启 `apps/server` 服务，从 `.orbit/events.jsonl` 自动恢复历史序列号与记录，不从 0 重新计数；
3. **断网重连补洞**：客户端携带 `resume { lastSeq }` 断线重连时，只补齐断线期间新产生的事件，不重复添加已有消息。
