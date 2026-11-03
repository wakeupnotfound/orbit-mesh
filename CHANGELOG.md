# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
  - 顶栏精简为纯粹生产态（品牌 / seq / ⚙ 设置）；
  - 右侧抽屉支持 5 家 Harness CLI 版本旁路探测与 10 分钟本地缓存；
  - 演示剧本收纳至 `?demo=1` 调试入口。

### Fixed
- 修复服务重启后历史消息时间戳退化为重启时刻的问题，严格继承写入时间戳。
- 修复外部 API 响应中泄露服务端绝对文件路径的问题。
- 修复 `!isTTY` 导致的非 TTY/自托管/Docker 环境下服务端误自杀问题，改为显式 `--sidecar` opt-in。
- 修复 Tauri 窗口标签冲突 (`windows: []` 动态建窗)。
- 过滤 Harness 本地运行时无害告警前缀（如 `Model metadata not found`），避免侵占上下文预算与污染正文。
