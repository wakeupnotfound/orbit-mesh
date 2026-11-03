# Orbit Mesh

[![Version](https://img.shields.io/badge/version-0.1.0-blue.svg)](CHANGELOG.md)
[![License](https://img.shields.io/badge/license-Apache--2.0-green.svg)](LICENSE)
[![Test](https://img.shields.io/badge/tests-164%20passed-brightgreen.svg)]()

> **左边一个 Claude Code，右边一个 Codex，中间一句自然语言，任务飞过去、干完、回来，全程可见。**

Orbit Mesh 是面向异构 AI Agent 的多席位协作编排系统与桌面控制台（SwarmDeck）。它让不同的编码 Agent（Claude Code、Codex、DeepSeek Harness 等）通过标准化协议（ACP / MCP）组成编排网格，在同一舞台上实现分工派活、任务级联、成果复核与全程动效可视化。

---

## 核心特性

- ✈️ **SwarmDeck 空间动效系统**：米白画布与点阵网格，2.5D 折纸立体纸飞机滑翔派活（S 曲线弹射、蓄力后倾、三级残影、到站微倾与着陆冲击波双层涟漪）。
- 👑 **主从协作与任务级联**：Claude Code 作为 Lead 领衔规划，通过标准 MCP 工具（`mesh.delegate`）自动向 Codex、DSH 等 Worker 席位派发子任务，子任务证据流与主对话流隔离，报告自动复核聚合。
- 📜 **M1 事件溯源与持久化账本**：全系统状态基于不可篡改的事件帧（Frame-level Ledger）构建；重启、断电或页面刷新，对话历史、任务拓扑图与展开证据毫秒级 100% 原位恢复。
- 🖥️ **Tauri v2 原生桌面应用**：基于 Bun 编译的 63MB 独立单文件后端（Sidecar），动态端口防冲突、Stdin 看门狗防孤儿、双实例防重收编，开箱即用。

---

## 实机双活验证实录（Claude Code → Codex）

本项目已在本机环境完成 **Claude Code (Lead) 与 Codex (Worker) 两个真实存活 Agent** 的全流程端到端跨 Harness 派活协作验证：

```text
1. 用户输入：
   "请使用 mesh.delegate 委派 agent://codex/worker-1 统计 packages 目录下有多少个 .ts 文件"

2. Claude Code (Lead):
   • 接收任务，调用 MCP 工具 mesh.delegate 委派给 agent://codex/worker-1
   • 纸飞机从左侧 Leader 挥出，穿越中央 Hub 飞向右侧 Worker

3. Codex (Worker):
   • 接收到子任务，独立规划执行：
     find packages -name node_modules -prune -o -type f -name '*.ts' -print | wc -l
   • 执行获得准确输出：47 个 TypeScript 文件
   • 格式化交付标准 report 成果卡片，回传纸飞机带回交付证据

4. Claude Code (Lead) 复核汇报：
   • 收到 Codex 的成果后在本地独立验证核对
   • "packages 目录下共有 47 个 .ts 文件。我把任务委派给了 codex/worker-1，并在同一工作目录里重跑复核，结果一致。"
   • 形成最终成果汇报
```

---

## 架构拓扑

```text
┌───────────────────────────────── Orbit Mesh Desktop ─────────────────────────────────┐
│                                                                                       │
│   Webview GUI (React 19 + GSAP + Tailwind v4 + SwarmDeck Design System)               │
│     │                                                                                 │
│     └── WebSocket / HTTP / MCP ────────────────────────────────────────┐              │
│                                                                        │              │
│   orbit-server (Fastify 5 + Bun Single Executable Sidecar)             ▼              │
│     ├── EventBus & Monotonic Seq Counter ───────────────────► .orbit/events.jsonl     │
│     ├── @orbit/projection (Zero-fork 共享领域投影机)                (0600 持久化账本) │
│     ├── TaskRouter & Dispatcher (并发队列与任务状态机)                                │
│     └── SeatRegistry & ACP Adapters                                                   │
│           ├── agent://claude-code/lead   ──► npx @zed-industries/claude-code-acp      │
│           ├── agent://codex/worker-1     ──► npx @zed-industries/codex-acp            │
│           └── agent://dsh/worker-1       ──► DeepSeek Harness CLI                     │
│                                                                                       │
└───────────────────────────────────────────────────────────────────────────────────────┘
```

---

## 快速开始

### 前置依赖
- Node.js 20+
- 已安装对应的 Agent CLI（如 `claude`、`codex`）

### 1. 安装与构建

```bash
# 1. 安装依赖
npm install

# 2. 编译所有包与 Web 前端
npm run build

# 3. 运行全仓 150+ 测试
npm test
```

### 2. 启动服务（Web 模式）

```bash
npm start
```
终端输出：
```text
==================================================
  ORBIT MESH SERVER STARTED
  Console URL: http://127.0.0.1:53292/?t=...
==================================================
```
在浏览器中打开链接，即可进入完整编排控制台。

### 3. 启动桌面应用（Tauri v2 模式）

```bash
cd apps/desktop
npm run tauri dev
```
即可弹出原生 macOS 窗口，自动管理后台 Server 生命周期。

---

## 席位配置 (`orbit.config.json`)

```json
{
  "server": {
    "host": "127.0.0.1",
    "port": 53292,
    "token": "auto"
  },
  "harnesses": {
    "claude-code": {
      "command": "npx",
      "args": ["-y", "@zed-industries/claude-code-acp"],
      "env": {
        "ANTHROPIC_BASE_URL": "http://127.0.0.1:8045",
        "ANTHROPIC_API_KEY": "sk-...",
        "ANTHROPIC_MODEL": "claude-sonnet-5-5"
      }
    },
    "codex": {
      "command": "npx",
      "args": ["-y", "@zed-industries/codex-acp"],
      "env": {
        "CODEX_HOME": "./.codex-home"
      }
    }
  },
  "seats": [
    {
      "seatId": "agent://claude-code/lead",
      "harness": "claude-code",
      "cwd": ".",
      "role": "lead",
      "label": "claude-lead"
    },
    {
      "seatId": "agent://codex/worker-1",
      "harness": "codex",
      "cwd": ".",
      "role": "worker",
      "label": "codex-worker"
    }
  ]
}
```

---

## 已知限制与边界 (Known Limitations)

1. **宿主运行时依赖**：桌面端 Sidecar 采用独立二进制编译，但外部 Agent 适配器需要本地已安装 Node.js 20+ 及对应 CLI 工具（如 Claude Code CLI、Codex CLI 或 DeepSeek Harness）。
2. **macOS 未签名提示**：v0.1.0 构建产物未附带 Apple 开发者签名。在独立分发双击提示拦截时，请在终端执行：
   ```bash
   xattr -d com.apple.quarantine /Applications/Orbit\ Mesh.app
   ```
3. **单机架构设计**：v0.1.0 专注于单机进程编排网格（运行于 `127.0.0.1`，不暴露公网未授权端口）；跨机多节点 Relay 规划于后续演进。
4. **上下文指标上报**：席位上下文仪表依赖底层 Harness 是否支持 ACP `usage_update` 上报（Codex 与 DSH 正常上报；部分版本如当前 Claude Code ACP v0.16 未发送此事件，席位卡片会以 `—` 或说明空态展示）。

---

## 许可证

Apache-2.0
