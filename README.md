# Orbit Mesh

[![Version](https://img.shields.io/badge/version-0.2.0-blue.svg)](CHANGELOG.md)
[![A2UI](https://img.shields.io/badge/A2UI-v1.0-purple.svg)]()
[![Node.js](https://img.shields.io/badge/node-20%2B-brightgreen.svg)]()
[![License](https://img.shields.io/badge/license-Apache--2.0-green.svg)](LICENSE)

Orbit Mesh 是一个面向多编码 Agent 的群聊编排工作台与桌面应用（A2UI v1.0），提供 Web 服务与 Tauri v2 原生桌面端两种运行形态。项目通过 ACP、MCP 和通用 PTY 透传层将不同终端 Agent 接入同一工作区，在单界面内完成群聊协作、任务派发、代码差异审查、Git Worktree 隔离、交互式终端和结构化日志排查。

当服务端不可用或使用纯静态构建时，前端会自动切换为浏览器本地沙箱模式，访客数据独立保存在各自浏览器的 `localStorage` 中，并可在设置中填入自有 API Key（BYOK）直接调用兼容大模型接口。

---

## 功能说明

- **多席位群聊与 `@` 路由**：支持同一会话编排多个异构 Agent 成员，通过 `@成员名` 或 `@harness` 定向发送指令，使用 `@all` 全员广播；未指定 `@` 时默认由 Lead 席位响应并复核结果。
- **23 款 Harness 统一接入**：在 `packages/protocol/src/harnesses.ts` 中维护单一目录源，覆盖 Claude Code、OpenAI Codex、Gemini CLI、Grok CLI、DeepSeek Harness (DSH)、Qwen Code、Kimi CLI、Qoder CLI、OpenCode、Aider、Cline CLI、Goose、Kilo Code CLI、OpenClaw、Hermes、Pi、Cursor Agent、GitHub Copilot CLI、Kiro CLI、Amp、Factory Droid、Augment CLI 以及通用自定义 PTY。后端按协议路由至 ACP、DSH 或 PTY，并自动探测本机已安装的命令行工具。
- **开发者工作台**：
  - **差异审查**：支持 Unified / Split 视图切换、文件暂存与提交、查看提交历史，并可针对具体代码行添加审查批注后一键发送给指定 Agent。
  - **Git Worktree 隔离**：为不同 Agent 席位创建和绑定独立 Git Worktree 目录，避免多 Agent 同时改代码互相覆盖；支持将 Worktree 变更合并回主分支，发生冲突时返回 409 并保留现场。
  - **文件浏览与快捷命令**：浏览当前工作区或选中 Worktree 的源码并引用指定行号至对话栏；一键执行预设脚本或自定义命令。
  - **交互式 PTY 终端**：基于 `@orbit/adapter-pty` 与 `/ws/pty` 在面板内打开原生交互式 Shell 或命令行 Agent（支持 `Ctrl+C`、ANSI 色彩解析、窗口自适应缩放、缺失 CLI 安装引导与输出截取发送）。
  - **实时运行日志**：按 `DEBUG / INFO / WARN / ERROR` 与模块分类检索 `.orbit/logs/orbit.log.jsonl`，支持导出或直接发给 Agent 协助定位错误。
- **可拖拽面板布局**：群聊会话、差异审查、群成员窗口支持边缘拖拽调宽（双击还原默认）与标题栏拖拽调整排列顺序，Diff 文件列表与源码目录树同样支持内部分隔条调整。
- **MCP 编排与 A2UI v1.0 渲染**：内置 `mesh.list_agents`、`mesh.delegate`、`mesh.status`、`mesh.cancel`、`mesh.render_ui` 工具；Agent 返回的结构化清单与操作按钮可渲染为可交互卡片并回传操作结果，高危动作会触发审批弹窗等待确认。
- **事件账本与凭证脱敏**：所有对话帧和状态变更按单调递增 `seq` 持久化至 `.orbit/events.jsonl`，重启后原位恢复；账本、WebSocket 广播与日志系统均自动遮蔽 API Key、Token 等敏感字段。

---

## 架构与模块说明

```text
Orbit Mesh Workspace
  ├── Web / Desktop UI (apps/web: React 19 + Tailwind CSS v4 + @a2ui/react)
  │     └── HTTP / WebSocket (/ws, /ws/pty, /ws/logs)
  └── Orbit Server (apps/server: Fastify 5 + MCP Server + Bun Sidecar)
        ├── GroupChat & TaskRouter   @mention 解析、全员广播与主从派发
        ├── EventBus & Journal       .orbit/events.jsonl 账本 + 脱敏
        ├── OrbitLogger              .orbit/logs/orbit.log.jsonl 轮转日志
        ├── PtySessionManager        /ws/pty 交互式伪终端会话管理
        ├── Workspace Dev Services   Git Diff、Worktree 隔离、文件树与命令执行
        └── Adapter Layer            ACP / DSH / PTY 多引擎适配
```

| 路径 | 包名 | 职责 |
| :--- | :--- | :--- |
| `apps/web` | `@orbit/web` | 前端工作台、A2UI 渲染、开发者面板、PTY 终端与日志视图 |
| `apps/server` | `@orbit/server` | Fastify HTTP/WS/MCP 服务端、账本回放、Git/Worktree/PTY 接口与日志服务 |
| `apps/desktop` | `@orbit/desktop` | Tauri v2 桌面端外壳与 Bun 单文件 Sidecar 编译脚本 |
| `packages/protocol` | `@orbit/protocol` | 消息 Schema、23 款 Harness 目录定义与敏感信息脱敏规则 |
| `packages/projection` | `@orbit/projection` | 前端与服务端共享的纯函数状态投影引擎 |
| `packages/orchestrator` | `@orbit/orchestrator` | EventBus、席位注册表、任务路由与并发调度器 |
| `packages/a2ui` | `@orbit/a2ui` | A2UI v1.0 协议目录、工作区界面定义与 `<a2ui>` DSL 编译器 |
| `packages/adapter-sdk` | `@orbit/adapter-sdk` | ACP/JSON-RPC 连接、适配器公共抽象与测试桩 |
| `packages/adapter-acp` | `@orbit/adapter-acp` | 基于 ACP 协议的命令行 Agent 适配器（如 Claude Code、Codex） |
| `packages/adapter-dsh` | `@orbit/adapter-dsh` | DeepSeek Harness NDJSON 适配器 |
| `packages/adapter-pty` | `@orbit/adapter-pty` | 通用伪终端透传适配器（Python3 PTY 桥接与 Pipe 兜底，无原生 `.node` 依赖） |

---

## 快速开始

### 前置依赖

- Node.js 20 及以上
- Git（如使用差异审查与 Worktree 隔离功能）
- Python 3（可选，用于桌面与本地终端提供原生核态 PTY）
- 本地安装至少一个 Agent CLI（如 `claude`、`codex`、`dsh`、`gemini`、`opencode` 等）
- 构建 Tauri 桌面安装包时还需 Rust 工具链与 Bun

### 1. 安装依赖与初始化配置

```bash
npm install
cp orbit.config.example.json orbit.config.json
```

编辑 `orbit.config.json` 填入所需环境变量或使用系统环境变量占位符（`${ANTHROPIC_API_KEY}`）。

### 2. 类型检查、测试与构建

```bash
# 类型检查
npm run typecheck

# 运行全部工作区测试与压力测试
npm test

# 构建前端、服务端与桌面端 Sidecar 二进制
npm run build
```

### 3. 启动 Web 服务模式

```bash
npm start
```

启动后终端会输出带鉴权 Token 的本地访问地址（默认监听 `127.0.0.1:53292`）。

### 4. 运行与打包 Tauri v2 桌面端

```bash
# 开发模式启动桌面端
npm run desktop

# 构建平台原生安装包（如 macOS .dmg / .app）
npm run build:app -w @orbit/desktop
```

也可直接从 [GitHub Releases](https://github.com/wakeupnotfound/orbit-mesh/releases) 下载对应平台的预编译桌面安装包。

### 5. 构建纯静态版本（浏览器本地沙箱）

```bash
npm run build:qoder
```

构建生成的 `apps/web/dist` 为纯静态资源，可部署至静态托管站点直接访问。注意：如随后需要在本机启动 Node 服务端模式，请重新执行 `npm run build -w @orbit/web` 还原服务端模式前端资源。

---

## 配置示例 (`orbit.config.json`)

仓库根目录的 [`orbit.config.example.json`](orbit.config.example.json) 提供了常见 ACP、DSH 与 PTY CLI 的参考配置。配置文件默认通过 `.gitignore` 忽略，建议密钥使用环境变量引用：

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
      "transport": "acp",
      "env": {
        "CLAUDE_CONFIG_DIR": "./.claude-home",
        "ANTHROPIC_API_KEY": "${ANTHROPIC_API_KEY:-}"
      }
    },
    "codex": {
      "command": "npx",
      "args": ["-y", "@zed-industries/codex-acp"],
      "transport": "acp",
      "env": {
        "CODEX_HOME": "./.codex-home"
      }
    },
    "gemini": {
      "command": "gemini",
      "args": ["-p", "{prompt}"],
      "transport": "pty"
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
  },
  "logging": {
    "level": "info",
    "maxFileBytes": 5242880,
    "maxRotatedFiles": 3
  }
}
```

---

## 已知边界

1. **宿主环境要求**：桌面端已将服务端通过 Bun 编译为单文件二进制内置打包，但各类外部 Agent 适配器仍依赖本机安装的 Node.js 20+ 与对应的 CLI 程序。
2. **macOS 未签名说明**：v0.2.0 桌面安装包暂未配置 Apple 开发者签名与公证。首次打开若被系统拦截，可在终端运行：
   ```bash
   xattr -d com.apple.quarantine /Applications/Orbit\ Mesh.app
   ```
3. **网络范围**：默认监听本机回环地址 `127.0.0.1`，面向本地开发与单机多 Agent 协作场景，不包含跨主机分布式节点调度。
4. **上下文统计依赖**：成员上下文使用率条仅在底层 Harness 上报相关 usage 字段时显示精确数值，未上报的引擎以占位形式展示。

---

## 许可证

Apache-2.0
