# T1 规格 — Tauri v2 桌面应用打包

- 日期：2026-11-02
- 目标：把 "npm install → build → node dist → 复制 URL" 四步，变成双击一个 App
- 前置：M1（已封版）

---

## 0. 可行性：已经实测过了

| 项 | 结果 |
| --- | --- |
| Bun 编译服务端为单文件 | ✅ `bun build --compile` 产出 **62MB** 可执行文件，构建 **~100ms** |
| 该二进制能否直接跑 | ✅ 起服务、`/healthz` 200、静态托管 200、成功拉起 `npx claude-code-acp` |
| 本机 Rust 工具链 | ❌ 未安装（需 `rustup` + `cargo-tauri`） |
| macOS | 27.0.1，有 Command Line Tools（Tauri 打包够用） |

所以路线是通的，只差工程装配。

---

## 1. 形态选择

| 方案 | 做法 | 结论 |
| --- | --- | --- |
| A. 纯壳 | Tauri 只包前端，服务端仍靠用户手动起 | ❌ 没解决"开箱即用" |
| **B. sidecar（选它）** | Tauri 启动内嵌的 `orbit-server` 二进制，窗口加载 `http://127.0.0.1:<port>/?t=<token>` | ✅ 同源、现有 token/WS/静态托管零改动 |
| C. 逻辑搬进 Rust | 用 Rust 重写编排层 | ❌ 几个月的工作量，收益为零 |

**为什么窗口加载 localhost 而不是打包前端资源**：我们刚给 `/api/bootstrap` 加了 Origin 校验，
`tauri://localhost` 会被 403；而加载 `http://127.0.0.1` 天然同源，现有的鉴权、WS、静态资源全部照旧。

---

## 2. 架构

```text
┌──────────────────────── Orbit Mesh.app ────────────────────────┐
│  Tauri (Rust)                                                  │
│   ├─ 解析登录 shell 的 PATH                                     │
│   ├─ spawn sidecar: orbit-server --web-dist <resource> …        │
│   ├─ 读 sidecar stdout 的 ready 行 → 得到 port/token            │
│   ├─ 建窗口 → http://127.0.0.1:<port>/?t=<token>                │
│   └─ 退出时 SIGTERM sidecar（含子进程组）                        │
│                                                                │
│  sidecar: orbit-server (62MB, Bun 编译)                         │
│   ├─ Fastify + WS + MCP + Journal                              │
│   └─ spawn ACP agents: npx claude-code-acp / dsh acp …          │
└────────────────────────────────────────────────────────────────┘
```

---

## 3. 服务端要补的 4 个开关（T1-1，先做）

| 开关 | 现状 | 需要改成 |
| --- | --- | --- |
| `--web-dist <dir>` | 写死 `cwd/apps/web/dist` | 可传入；打包后指向 Tauri 的 resource 目录 |
| `--home <dir>` | journal 用 `cwd/.orbit` | 默认 `~/Library/Application Support/orbit-mesh`，可覆盖 |
| `--port 0` | `parseInt` 后直接 listen | 支持 0 = 由内核分配，并把**实际端口**回报 |
| `--ready-json` | 无 | 监听成功后向 stdout 打**一行**：`{"orbitReady":true,"port":53292,"token":"…"}` |

ready 行是 Rust 侧唯一可靠的启动信号，不要去解析日志文本。

---

## 4. 工程结构

```text
apps/desktop/
├── package.json            # @tauri-apps/cli, @tauri-apps/api
├── src-tauri/
│   ├── Cargo.toml
│   ├── tauri.conf.json
│   ├── capabilities/default.json
│   ├── binaries/orbit-server-aarch64-apple-darwin   # build 产物（勿提交）
│   └── src/main.rs
└── scripts/build-sidecar.mjs   # bun build --compile + 重命名成 target-triple
```

`tauri.conf.json` 关键段（v2）：

```json
{
  "bundle": {
    "externalBin": ["binaries/orbit-server"],
    "resources": { "../../web/dist": "web" },
    "macOS": { "minimumSystemVersion": "11.0" }
  },
  "plugins": { "shell": { "open": false } }
}
```

`capabilities/default.json` 必须放行 sidecar 的 **spawn**（不是 execute）：

```json
{ "permissions": ["core:default", { "identifier": "shell:allow-spawn",
  "allow": [{ "name": "binaries/orbit-server", "sidecar": true }] }] }
```

---

## 5. Rust 侧启动流程

```rust
// 1. 取登录 shell 的 PATH（关键，见 §6.1）
let path = login_shell_path();  // $SHELL -ilc 'printf %s "$PATH"'

// 2. 起 sidecar
let (mut rx, child) = app.shell().sidecar("orbit-server")?
    .env("PATH", path)
    .env("ORBIT_HOME", app_data_dir)
    .args(["--web-dist", resource_web_dir, "--port", "0", "--ready-json"])
    .spawn()?;

// 3. 等 ready 行（超时 20s）
let mut port = 0; let mut token = String::new();
while let Some(ev) = rx.recv().await {
    if let CommandEvent::Stdout(line) = ev {
        if let Some(r) = parse_ready(&line) { port = r.port; token = r.token; break; }
    }
}

// 4. 建窗口
WebviewWindowBuilder::new(&app, "main", WebviewUrl::External(
    format!("http://127.0.0.1:{port}/?t={token}").parse()?)).build()?;
```

退出：`RunEvent::ExitRequested` 里 `child.kill()`；服务端自身有 10s 看门狗。

---

## 6. 五个必须解决的坑

### 6.1 PATH（最大的坑）

从 Finder / Dock 启动的 App，PATH 只有 `/usr/bin:/bin:/usr/sbin:/sbin`：
找不到 nvm 的 `node`、也找不到 `~/.local/bin/claude`、`dsh`。

**做法**：启动时执行 `$SHELL -ilc 'printf %s "$PATH"'`，把结果合并进 sidecar 的 env。
拿不到就退回当前 PATH，并在 UI 的"环境自检"里明确列出缺少的命令。

### 6.2 打包后没有 Node 也能运行吗

**不能。** sidecar 是 Bun 编译的，不需要 Node；但 **ACP adapter 需要**（`npx @zed-industries/claude-code-acp`、`hermes acp`、`dsh` 都是外部命令）。

v1 的取舍：**明确要求用户装 Node 20+ 与对应 harness CLI**，并在首启显示自检页（检测 4 个命令 + 一键复制安装命令）。
想要真正零依赖，需要把 node 与各 adapter 的 node_modules 一起塞进资源目录——留到 T2。

### 6.3 静态资源路径

打包后 `cwd` 是 `/`，现在写死的 `cwd/apps/web/dist` 必然找不到。
用 `--web-dist` 指向 Tauri 的 resource 目录；找不到时**不要静默 404**，直接在终端打印期望路径并退出。

### 6.4 进程回收

上次验证过：优雅关停干净（0 残留），`SIGKILL` 会留下 `npm exec` → `node .bin/claude-code-acp` 整条链。

打包后必须补两件事：
1. sidecar 用 `detached: true` 起，退出时 `kill(-pgid)` 杀整组；
2. 启动时读 `.orbit/children.json`，把上次残留的 pid 清掉。

### 6.5 数据目录

journal 不能再落在 `cwd/.orbit`。默认 `~/Library/Application Support/orbit-mesh/`，并在首启日志打印绝对路径（已有）。

---

## 7. 非目标（v1 明确不做）

- **代码签名与公证**：本地自用不需要；分发给别人需要 Apple Developer ID + notarization，另立 T3
- **自动更新**（tauri-plugin-updater）
- **Windows / Linux 打包**：Bun 编译与路径逻辑都是跨平台的，但 v1 只验 macOS
- **把 Node 一起打包**（见 6.2）

---

## 8. 任务清单

| # | 任务 | 验收 |
| --- | --- | --- |
| T1-1 | server 四个开关（web-dist / home / port 0 / ready-json） | `--port 0` 时 stdout 有 ready 行，端口正确 |
| T1-2 | `build:sidecar` 脚本：bun compile + target-triple 重命名 | 产出 `binaries/orbit-server-aarch64-apple-darwin` |
| T1-3 | 安装 rustup + tauri-cli，`npx tauri init` 出骨架 | `tauri dev` 能弹窗 |
| T1-4 | Rust 起 sidecar + 读 ready + 建窗口 | 窗口出现在随机端口上 |
| T1-5 | PATH 解析 + 环境自检页 | 从 Finder 启动也能拉起 claude-code |
| T1-6 | 退出回收（SIGTERM + 组杀） | 退出后 `pgrep -f claude-code-acp` 为 0 |
| T1-7 | `npx tauri build` 出 .app / .dmg | 双击可运行，数据写在 App Support |
| T1-8 | 单实例插件 | 二次启动聚焦已有窗口，不起第二个 server |

---

## 9. 验收

```text
1. 双击 .app（从 Finder，不经过终端）→ 5 秒内出窗口
2. 发一句话 → 纸飞机 → lead 回复（证明 PATH 与 adapter 都对）
3. 关闭窗口 → 进程全清（server + 全部 acp 子进程）
4. 重新打开 → 历史对话还在（M1 生效）
5. 断网重启 App → 正常出窗口并提示离线
```

第 3 条是这一轮最容易翻车的：**打包应用最容易变成"关窗后后台还挂着一堆进程"**。

---

## 10. 风险

| 风险 | 影响 | 对策 |
| --- | --- | --- |
| 用户机器没有 Node | 首启失败 | 自检页 + 明确指引；T2 再考虑内置 |
| WKWebView 与 Chrome 差异 | 动效/字体略有不同 | 在 Tauri 窗口里跑一次 25ms 采样回归 |
| 62MB sidecar + Bun 运行时 | 安装包 ~80MB | 可接受；Electron 同规模是 150MB+ |
| 未签名 | 别人打开会被 Gatekeeper 拦 | 文档写明 `xattr -d com.apple.quarantine` |
| 固定端口冲突 | 启动失败 | 用 `--port 0`，永不冲突 |
