# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.0] - 2026-12-08

### Added
- **开发者工作台 (`DevWorkbenchPanel`)**：
  - Git 差异审查：支持 Unified / Split 双栏对比、文件暂存/取消暂存/丢弃、最近提交记录查看、提交信息生成以及行级审查批注（可直接附带代码位置发送给指定 Agent）；
  - Git Worktree 隔离管理：支持为不同成员创建和绑定独立 Worktree 目录、按 Worktree 检查变更与提交、合并回主分支（冲突时返回 409 并保留现场）及删除清理；
  - 工作区文件树与代码预览：支持路径搜索与行范围选取引用至对话输入框；
  - 交互式 PTY 终端（`@orbit/adapter-pty` + `/ws/pty`）：基于标准库 Python3 PTY 桥接与 Pipe 兜底实现原生伪终端交互，支持登录 Shell `PATH` 继承、缺失 CLI 预检提示、常用 CLI 速启按钮以及终端输出发送给 Agent；
  - 快捷命令运行与实时运行日志面板（`LogsViewerPanel`）。
- **23 款 Harness 统一目录化适配**：
  - 在 `@orbit/protocol` 的 `HARNESS_CATALOG` 中统一维护 23 款主流 CLI / Agent 元数据（国际旗舰：`claude-code`、`codex`、`gemini`、`grok`；国产模型：`dsh`、`qwen-code`、`kimi`、`qoder`；开源项目：`opencode`、`aider`、`cline`、`goose`、`kilo`、`openclaw`、`hermes`、`pi`；IDE 与商业工具：`cursor`、`copilot`、`kiro`、`amp`、`droid`、`auggie`；自定义 `pty`）；
  - 后端支持按传输协议自动路由至 ACP / DSH / PTY，并对本机已安装的 CLI 执行零配置发现与运行时热注册；设置抽屉新增搜索框与分类筛选。
- **窗口布局拖拽与持久化**：
  - 群聊会话、差异审查工作台与群成员面板均支持边缘拖拽调整宽度（双击还原默认）、标题栏拖拽调整面板顺序，以及 Diff 文件列表和文件目录树的内部分隔条调整。
- **结构化日志与压力测试**：
  - 新增 `OrbitLogger`（`.orbit/logs/orbit.log.jsonl`，`0600` 权限、按体积轮转、敏感凭证脱敏与启动恢复）、`/api/logs*`、`/ws/logs`、MCP/工作区/浏览器错误采集，以及涵盖日志写入、WS 广播、HTTP 并发、多 Agent 调度和 PTY 上限回收的 5 项自动化压测。
- **纯静态沙箱与 BYOK 模式**：
  - 支持通过 `npm run build:qoder` 构建纯前端产物；无后端环境下自动进入浏览器本地隔离模式（内置演示场景并支持配置阿里云百炼 / DeepSeek / OpenAI 兼容 API Key）。
- **跨平台发布工作流**：
  - 新增 GitHub Actions `.github/workflows/release.yml`，打 `v*` 标签后自动构建 macOS / Windows / Linux 桌面安装包并上传至 Release。

### Fixed
- 修复终端中启动未安装 CLI 时暴露 Python `FileNotFoundError` Traceback 并产生无效会话标签的问题，改为预检返回结构化提示与安装命令。

## [0.1.0] - 2026-11-03

### Added
- **异构多 Agent 编排 (Mesh Orchestration)**：
  - 支持 Claude Code (Lead) 与 Codex (Worker) 及 DeepSeek Harness (Worker) 协同工作；
  - 基于模型上下文协议 (MCP) 的标准工具派活 (`mesh.delegate`)、任务状态查询 (`mesh.status`) 与任务取消 (`mesh.cancel`)；
  - 主从复核链与任务拓扑级联树。
- **SwarmDeck 空间动效系统**：
  - 米白画布与点阵网格设计系统；
  - 2.5D 折纸立体纸飞机滑翔派活（S 曲线弹射、蓄力后倾、三级残影、到站微倾与着陆双层涟漪冲击波）；
  - 主对话流与子任务执行细节隔离抽屉。
- **会话与工作区管理 (S2)**：
  - 多会话隔离、会话归档与历史切换；
  - 会话级工作区目录绑定，支持路径校验与 Git 仓库探测；
  - 1:1 Agent 记忆映射（新建会话默认重置底层上下文）与可选“继承记忆 (Fork Memory)”；
  - 席位上下文使用率仪表条展示与 >80% 预警提示。
- **多模态附件送达 (S2)**：
  - 聊天面板支持文件拖拽、剪贴板截图粘贴与附件上传（20MB 单文件限制，防路径泄漏）；
  - ACP 适配层支持 `ContentBlock[]` 多模态图片 Base64 与文件资源链接送达；
  - DSH 适配层支持自动复制附件到工作区 `.orbit-attachments/` 沙箱。
- **M1 事件溯源与持久化账本**：
  - 基于 `.orbit/events.jsonl` 的不可篡改事实帧记录；
  - 统一单调自增 `seq` 计数器，跨服务重启自增不归零；
  - `@orbit/projection` 纯函数共享投影库（Web 与 Server 零分叉同源）；
  - 崩溃一致性（丢弃断电残半行）与重启 100% 原位恢复对话及任务图。
- **Tauri v2 原生桌面端 (T1)**：
  - 基于 Bun 编译的 63MB 独立单文件后端 Sidecar；
  - 动态内核端口 (`--port 0`) 与纯净 `--ready-json` 启动握手；
  - Stdin EOF 看门狗覆盖 `kill -9` 强杀宿主场景；
  - `server.json` 启动收编旧服务（防抢账冲突）与负 PID 进程组终止；
  - `tauri-plugin-single-instance` 单实例聚焦。
- **Harness 版本同步 (S1)**：
  - 顶栏精简为生产态（品牌 / seq / 设置）；
  - 右侧抽屉支持 5 家 Harness CLI 版本旁路探测与 10 分钟本地缓存；
  - 演示剧本收纳至 `?demo=1` 调试入口。

### Fixed
- 修复服务重启后历史消息时间戳退化为重启时刻的问题，严格继承写入时间戳。
- 修复外部 API 响应中泄露服务端绝对文件路径的问题。
- 修复 `!isTTY` 导致的非 TTY/自托管/Docker 环境下服务端误自杀问题，改为显式 `--sidecar` opt-in。
- 修复 Tauri 窗口标签冲突 (`windows: []` 动态建窗)。
- 过滤 Harness 本地运行时无害告警前缀（如 `Model metadata not found`），避免侵占上下文预算与污染正文。
