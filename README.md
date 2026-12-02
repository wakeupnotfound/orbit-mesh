# Orbit Mesh

[![Version](https://img.shields.io/badge/version-0.1.0-blue.svg)](CHANGELOG.md)
[![A2UI](https://img.shields.io/badge/A2UI-v1.0-purple.svg)]()
[![Node.js](https://img.shields.io/badge/node-20%2B-brightgreen.svg)]()
![License](https://img.shields.io/badge/license-Apache--2.0-green.svg)

> **让异构编码 Agent 在同一个多席位工作区协同作战——`@` 点名路由、MCP 主从派活、A2UI v1.0 实时交互渲染与全程事件溯源。**

**Orbit Mesh** 是面向异构 AI Agent 的多席位协作编排平台与桌面 / Web 工作区。它通过标准化协议（ACP / MCP）与 **A2UI v1.0**，将 **Claude Code**、**Codex**、**DeepSeek Harness (DSH)**、**OpenCode**、**OpenClaw** 等不同编码 Agent 接入同一协作网格，在统一工作台中完成群聊点名、任务拆解派发、并发执行、审批交互与成果复核。

---

## 核心特性

- 💬 **多 Agent 群聊工作区与 `@` 点名路由**：在同一会话中编排多个异构 Agent 席位，支持 `@席位名` / `@harness` 定向提问、`@all` / `@所有人` 全员广播；未指定 `@` 时默认由 Lead 席位接管响应。
- 🧩 **A2UI v1.0 交互式工作区渲染**：内置 `@orbit/a2ui` 与 `@a2ui/react`，支持 Agent 通过 MCP 工具 `mesh.render_ui` 或内联 `<a2ui>...</a2ui>` Express 语法动态生成结构化卡片与交互组件，并集成多模态附件上传、审批收件箱（Approval Inbox）与席位实时遥测。
- 👑 **主从协作与标准 MCP 编排**：提供 `mesh.list_agents`、`mesh.delegate`、`mesh.status`、`mesh.cancel`、`mesh.render_ui` 标准 MCP 工具，支持 Lead 自动拆解并向 Worker 席位派发子任务、追踪或取消任务，并在完成后统一复核聚合。
- 📜 **事件溯源、持久化账本与自动脱敏**：全系统状态基于不可篡改的事件日志 `.orbit/events.jsonl`（单调自增 `seq`）与共享纯函数投影库 `@orbit/projection` 构建，服务重启或页面刷新后 100% 原位恢复；协议层内置敏感信息脱敏（自动屏蔽 API Key、Bearer Token 等凭证）。
- 🖥️ **Tauri v2 原生桌面端与动态席位管理**：基于 Bun 编译单文件后端 Sidecar（动态端口防冲突、Stdin EOF 看门狗防孤儿进程、单实例聚焦），并支持在 Web / 桌面端设置抽屉中动态管理席位、模型配置与 Harness CLI 版本探测。

---

## 架构与目录结构

```text
┌────────────────────────────── Orbit Mesh Workspace ──────────────────────────────┐
│                                                                                  │
│   Web / Desktop UI (apps/web: React 19 + Tailwind CSS v4 + @a2ui/react)          │
│     │                                                                            │
│     └── WebSocket / HTTP ───────────────────────────────────────────┐            │
│                                                                     ▼            │
│   Orbit Server (apps/server: Fastify 5 + MCP Server + Bun Sidecar)               │
│     ├── GroupChat Router ─────────► @mention 解析 / 广播 / 默认 Lead 路由         │
│     ├── EventBus & Seq Ledger ────► .orbit/events.jsonl (持久化账本 + 脱敏)        │
│     ├── @orbit/projection ────────► Web 与 Server 共享的纯函数状态投影             │
│     ├── @orbit/a2ui ──────────────► A2UI v1.0 线协议与 <a2ui> Express 编译器      │
│     └── TaskRouter & SeatRegistry ► ACP / DSH 适配器连接多 Harness 席位          │
│           ├── agent://claude-code/lead   ──► Claude Code ACP                     │
│           ├── agent://codex/worker-1     ──► Codex ACP                           │
│           └── agent://dsh/worker-1       ──► DeepSeek Harness CLI                │
│                                                                                  │
└──────────────────────────────────────────────────────────────────────────────────┘
```

### Monorepo 模块一览

| 路径 | 包名 | 职责说明 |
| :--- | :--- | :--- |
| `apps/web` | `@orbit/web` | React 19 + Tailwind v4 工作区前端，集成 A2UI v1.0 渲染、群聊面板、审批收件箱与设置抽屉 |
| `apps/server` | `@orbit/server` | Fastify 5 服务端，提供 HTTP/WS API、GroupChat 路由、MCP 工具服务与持久化账本 |
| `apps/desktop` | `@orbit/desktop` | Tauri v2 桌面壳与 Bun Sidecar 打包脚本 |
| `packages/a2ui` | `@orbit/a2ui` | A2UI v1.0 表面管理、组件目录与 `<a2ui>` Express DSL 编译 |
| `packages/protocol` | `@orbit/protocol` | 协议 Schema（Zod）、事件帧定义与敏感信息脱敏 (`redact`) |
| `packages/projection` | `@orbit/projection` | 零分叉共享领域投影器，将事件流还原为会话、消息、任务与 UI 状态 |
| `packages/orchestrator` | `@orbit/orchestrator` | EventBus、SeatRegistry、TaskRouter 与并发调度器 Dispatcher |
| `packages/adapter-sdk` | `@orbit/adapter-sdk` | Agent 适配器公共 SDK 与 ACP 客户端/会话转换封装 |
| `packages/adapter-acp` | `@orbit/adapter-acp` | 通用 ACP 适配器（Claude Code、Codex 等） |
| `packages/adapter-dsh` | `@orbit/adapter-dsh` | DeepSeek Harness (DSH) 专用适配器 |

---

## 实机协作流程示例（Claude Code → Codex）

```text
1. 用户输入：
   "请使用 mesh.delegate 委派 agent://codex/worker-1 统计 packages 目录下的 .ts 文件数量"

2. Claude Code (Lead)：
   • 接收请求后，调用 MCP 工具 mesh.list_agents / mesh.delegate 将子任务委派给 agent://codex/worker-1
   • 可选通过 mesh.render_ui 在工作区中展示结构化任务卡片或进度视图

3. Codex (Worker)：
   • 接收子任务，在指定工作区独立执行统计命令并返回结果与执行证据

4. Claude Code (Lead) 复核汇报：
   • 接收 Worker 回传结果并在本地核对验证后，向用户输出最终汇总结论
```

---

## 快速开始

### 前置依赖
- **Node.js 20+**
- 本地已安装并认证所需的 Agent CLI（如 `claude`、`codex`、`dsh`、`opencode`、`openclaw` 等）
- 如需构建或运行 Tauri 桌面端，另需 Rust 工具链及对应平台依赖

### 1. 安装依赖与初始化配置

```bash
# 安装全仓依赖
npm install

# 复制示例配置并按需填写本地环境变量 / 模型与席位
cp orbit.config.example.json orbit.config.json
```

### 2. 编译、类型检查与测试

```bash
# 编译前端、服务端与桌面端 Sidecar
npm run build

# 全仓 TypeScript 类型检查
npm run typecheck

# 运行全仓单元测试
npm test
```

### 3. 启动 Web 服务模式

```bash
npm start
```
该命令会以 `./orbit.config.json` 启动 `apps/server/dist/index.js`，终端将打印本地控制台访问地址（含鉴权 Token），在浏览器中打开即可使用。

### 4. 启动桌面应用（Tauri v2 模式）

```bash
# 开发模式启动桌面端
npm run desktop

# 打包桌面端发布产物
npm run desktop:build
```

---

## 席位配置 (`orbit.config.json`)

可基于仓库根目录的 [`orbit.config.example.json`](orbit.config.example.json) 创建本地 `orbit.config.json`（已默认被 `.gitignore` 忽略）。建议使用环境变量注入密钥，避免将真实 API Key 写入配置文件：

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
        "CLAUDE_CONFIG_DIR": "./.claude-home",
        "ANTHROPIC_API_KEY": "${ANTHROPIC_API_KEY}"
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
  ],
  "dispatcher": {
    "globalConcurrency": 4,
    "maxQueuePerSeat": 8
  }
}
```

---

## 已知限制与边界 (Known Limitations)

1. **宿主运行时依赖**：桌面端 Sidecar 采用单文件二进制编译，但外部 Agent 适配器仍依赖本地已安装的 Node.js 20+ 与对应的 Agent CLI 工具。
2. **macOS 未签名提示**：v0.1.0 桌面端构建产物未附带 Apple 开发者签名。若首次打开遇到系统拦截提示，可在终端执行：
   ```bash
   xattr -d com.apple.quarantine /Applications/Orbit\ Mesh.app
   ```
3. **单机环回架构**：当前版本专注于单机本地进程编排（默认绑定 `127.0.0.1`），跨机多节点远程 Relay 尚在后续演进规划中。
4. **上下文指标上报**：席位上下文仪表依赖底层 Harness 是否上报 ACP `usage_update` 事件；对于未主动上报该事件的 Harness/版本，界面会以空态或占位符展示。

---

## 许可证

Apache-2.0
