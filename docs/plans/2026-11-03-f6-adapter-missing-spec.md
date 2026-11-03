# F6 规格 — “添加席位报 Adapter not available” 的根因与修复

- 日期：2026-11-03
- 现象：新开客户端后添加席位，提示 `Adapter for harness "claude-code" not available`

## 结论：不是添加席位坏了，是**那个服务实例根本没有 harness 配置**

我复现了：用一个**没有任何配置文件**的目录启动服务，然后调用同一个接口：

```text
bootstrap.harnesses = []
POST /api/seats → {"error":"Adapter for harness \"claude-code\" not available"}
```

## 三个叠加的原因

### 1. 配置查找在“没有配置”时静默降级为空

`apps/server/src/config.ts:76`：

```ts
if (explicitPath) … else if (./orbit.config.json 存在) … else if (~/.orbit/config.json 存在) …
return OrbitConfigSchema.parse({});   // ← 什么都没找到时：harnesses = {}
```

`harnesses` 的默认值是 `{}`，所以**零适配器**，但启动日志不会大喊大叫。

### 2. 桌面端的 sidecar 没有拿到 `--config`（最可能的触发路径）

`main.rs` 启动 sidecar 的参数是：
`--sidecar --web-dist … --home … --port 0 --ready-json`——**没有 `--config`**。

而 Finder 启动的 app 工作目录是 `/`，于是：
- `./orbit.config.json` 找不到
- `~/.orbit/config.json` 通常也不存在
- → 空配置 → 零 harness

（如果你是在终端 `npm run tauri dev`，cwd 是 `apps/desktop/src-tauri`，同样找不到仓库根目录的配置。）

### 3. 前端下拉框是**硬编码**的，给了不存在的选项

`apps/web/src/components/HarnessRail.tsx:81`：

```ts
availableHarnesses = ["claude-code", "codex", "dsh"],   // 写死
```

即使 `/api/bootstrap` 已经返回 `harnesses: []`，下拉框照样列出 Claude Code，用户选完点“添加”才报错。

---

## 修法

### P0-1 配置缺失时大声说出来（服务端）

`loadConfig()` 返回时附上 `source: "explicit" | "cwd" | "home" | "default"`；启动时如果 `harnesses` 为空：

```text
[warn] No harness configured. Searched:
  - ./orbit.config.json
  - ~/.orbit/config.json
  Orbit will start with 0 agents. Copy orbit.config.example.json to
  ~/.orbit/config.json (or pass --config) to enable agents.
```

并且把 `POST /api/seats` 的错误信息补全：

```json
{ "error": "Harness \"claude-code\" 未在当前服务配置中",
  "available": [],
  "hint": "在 orbit.config.json 的 harnesses 里添加该 harness，然后重启服务" }
```

### P0-2 桌面端必须带配置启动（Tauri）

`main.rs` 增加：

1. 首次运行时，把内置的 `orbit.config.example.json` 复制到 `<appData>/orbit.config.json`（不存在才复制）
2. 启动 sidecar 时显式传 `--config <appData>/orbit.config.json`
3. 该文件对用户可见、可编辑；设置抽屉里加一个"打开配置文件"按钮

这样桌面端永远不会落到"零 harness"的状态。

### P1 前端下拉框改成"服务端有什么就列什么"

- `HarnessRail` 的 `availableHarnesses` 默认值删除，改为从 `/api/bootstrap` 注入
- 列表为空时，弹窗直接显示空态：

```text
当前服务未配置任何 harness。
请在 orbit.config.json 中添加，或点击"打开配置文件"。
                                    [ 关闭 ]
```

- 对"已配置但探测失败"的 harness（`/api/harnesses` 里 `status = "error"`），
  下拉里显示但置灰，旁边标注原因（例如 "缺少 API Key"）

### P2 文案

"适配器未就绪"这种内部词汇不要直接抛给用户。统一成：
**"该 harness 未在当前服务中启用"** + 下一步该做什么。

---

## 验收

1. 无配置文件启动 → 启动日志明确列出搜索路径与后果；UI 添加弹窗显示空态而不是可选列表
2. 桌面端首次启动 → `<appData>/orbit.config.json` 自动生成，且 claude-code 可用
3. 配置里有 claude-code 但探测失败 → 下拉里置灰并显示"探测失败：<原因>"
4. 直接调 `POST /api/seats` 用未配置的 harness → 返回 `available` 列表与 hint，而不是一句干巴巴的英文

## 一句话

这次报错的本质是：**服务端静默地接受了"没有配置"这个状态，而前端又假装配置存在。**
两边各补一句诚实的话，这个问题就不会再出现。
