# M0a 收官清单 — 真机两跳验收

- 日期：2026-10-31
- 状态：代码就绪 95%，1 个 P1 待修；真实 harness 未验证

---

## 1. 先修这三处（约 1 小时）

| # | 位置 | 改什么 |
| --- | --- | --- |
| 1 | `apps/server/src/boot.ts:113` | `mcpServers` 改成 `{ type: "http", name, url, headers: [] }` |
| 2 | `@orbit/adapter-sdk` `McpServerSpec` | 扩成 ACP 的联合类型（http / sse / stdio），让类型系统拦住形状错误 |
| 3 | `apps/server/src/ws.ts` | 去掉 `send` 处理里手动发的 task 帧，只留广播（消除 duplicate） |

修完后用同一条探针复验：落盘 `session/new` 参数，确认 `mcpServers[0].type === "http"`。

---

## 2. 真机验收（本机沙箱跑不了，需要你在真实环境执行）

### 2.1 装依赖

```bash
# 选两条路，任选其一即可开始；两条都装则能验跨 harness
npm i -g @anthropic-ai/claude-code          # 提供 claude 命令
# 或
pipx install hermes-agent && hermes --version   # 提供 hermes acp
```

### 2.2 配置

```json
{
  "server": { "host": "127.0.0.1", "port": 53290, "token": "auto" },
  "harnesses": {
    "codex":  { "command": "npx", "args": ["-y", "@zed-industries/codex-acp"] },
    "claude": { "command": "npx", "args": ["-y", "@zed-industries/claude-code-acp"] }
  },
  "seats": [
    { "seatId": "agent://codex/lead",     "harness": "codex", "cwd": "/abs/path/proj", "role": "lead" },
    { "seatId": "agent://claude/worker-1","harness": "claude","cwd": "/abs/path/proj", "role": "worker" }
  ]
}
```

### 2.3 跑

```bash
npm run build
node apps/server/dist/index.js --config ./orbit.config.json
# 打开打印出来的 URL（带 ?t=）
```

### 2.4 判据

| # | 观察点 | 通过标准 | 失败时先查 |
| --- | --- | --- | --- |
| 1 | 左栏 | 两个座位都亮，无 offline | harness 命令能否单独跑起来 |
| 2 | 发一句"让 claude 那边统计仓库有多少个 ts 文件" | lead 回复里出现 `mesh.delegate` 调用 | lead 是否真的拿到工具（看它 tools 列表） |
| 3 | 派活动效 | 光点从 lead 飞向 claude 座位 | 事件是否到达（seq 是否增长） |
| 4 | 任务图 | 出现 console→lead、lead→claude 两条，状态最终 done | task 帧是否广播 |
| 5 | 结果 | 聊天区出现 claude 的输出（不是 lead 编的） | `resultText` 是否为空 |
| 6 | 关停 | Ctrl-C 后 `pgrep -f codex-acp` / `pgrep -f claude-code-acp` 为空 | dispose 是否被调用 |

第 2 条是**唯一能证明 M0a 成立的判据**。前五条都过、第 2 条不过，说明 MCP 注入仍没生效，
回到第 1 节的探针重新看 `session/new` 报文，以及 Agent 启动时 stderr 里关于 MCP 的报错。

---

## 3. 已知的"看起来像 bug 但不是"

- **刷新页面聊天区空了**：snapshot 只带 seats/tasks，不带消息历史。M1 做事件溯源时解决。
- **`truncated` 偶尔为 true**：结果恰好 8192 字符时的边界误判，无功能影响。
- **codex-smoke 一直 skip**：受限环境正常现象，不代表失败。

---

## 4. 验收通过之后的两条路

| 选项 | 内容 | 价值 |
| --- | --- | --- |
| **A. E（DSH 跨协议）** | 给 DeepSeek Harness 写 T2 层 adapter（`dsh headless`） | 证明抽象不只对 ACP 有效，覆盖六家里的第二类 |
| **B. M1 地基** | 事件溯源 + 消息历史 + 刷新不丢 + 回放 | 把 demo 变成能天天用的工具 |

**建议 A 先做**：它便宜（一个薄 adapter），而且能验证我们最核心的架构假设——"一套 AgentEvent 能覆盖异构 harness"。
如果 DSH 接进来发现抽象漏了，越早发现越好。B 是纯工程量，早做晚做都会做。

---

## 5. 给下一轮评审的提醒

这一轮暴露出一个反复出现的模式：**测试的两端共享同一个错误假设**。

- A4：夹具的 `usage_update` 形状与真实 schema 不符
- C2：假 Agent 不解析 `mcpServers`，于是"原样透传"的测试无法发现形状错误

对策不是"多写测试"，而是**至少一端来自外部**：真实 schema、真实进程、或官方 SDK 客户端。
我在 C2 评审里已经用官方 MCP SDK 客户端验过 `/mcp` 端点——这一条就该固化成测试，而不是只存在于我的临时脚本里。

---

## 6. 补充：DSH 作为 worker 的两跳配置（E1 之后）

DSH 这一侧不需要安装额外的东西（本机 app 自带 `dsh`），只缺凭证：

```bash
export DEEPSEEK_API_KEY=sk-...        # dsh headless 读不到 GUI 的凭证，必须走环境变量
```

```json
"harnesses": {
  "codex": { "command": "npx", "args": ["-y", "@zed-industries/codex-acp"] },
  "dsh":   { "command": "/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh", "args": [] }
},
"seats": [
  { "seatId": "agent://codex/lead",  "harness": "codex", "cwd": "/abs/proj", "role": "lead" },
  { "seatId": "agent://dsh/worker-1","harness": "dsh",   "cwd": "/abs/proj", "role": "worker" }
]
```

DSH worker 的判据与 §2.4 相同，另加两条 DSH 特有的：

| # | 观察点 | 通过标准 | 失败时先查 |
| --- | --- | --- | --- |
| 7 | 子任务耗时 | 明显比 ACP 慢（一次性进程 + 无增量） | 正常现象，不是 bug |
| 8 | 失败判定 | 凭证错误时任务显示 failed 而不是空结果 | 退出码不可信，看 `turn_end.reason` |

---

## 7. 当前状态（2026-10-31）

| 环节 | 状态 | 证据 |
| --- | --- | --- |
| A 层（传输/会话/翻译/适配器） | ✅ 已验证 | 130 条测试 + 真实 dsh 二进制 |
| B 层（编排/调度） | ✅ 已验证 | 场景测试三跳链路 |
| C 层（服务端/MCP） | ✅ 已验证 | 官方 MCP SDK 客户端实连 + 抓帧 |
| D 层（控制台） | ✅ 已验证 | 浏览器渲染 + Live 模式实连 |
| **真实 harness 两跳** | ❌ **未验证** | 本机沙箱起不了 codex-acp / 无 DEEPSEEK_API_KEY |

一句话：**代码侧全通，产品侧零验证。** §2 的六条判据是这个项目从"架构成立"走到"产品成立"的唯一门槛。
