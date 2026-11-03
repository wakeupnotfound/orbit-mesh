# S1 规格 — Harness 版本同步 + 顶部栏精简

- 日期：2026-11-03
- 目标：能一眼看到每个 harness 的真实版本；把"演示用"的开关从产品界面撤掉

---

## 1. 顶部栏精简

### 现状（要删的）

- 模式切换：`🟢 真实服务 (Live WS)` / `🎭 演示场景 (Demo)`
- Demo 专属控件：场景选择器、暂停 / 单步 / 重置
- `✨ 平滑打字: 开/关`

### 目标

顶栏只剩三样：**品牌 / seq / ⚙ 设置**。

- **Live 成为唯一模式**：启动时若 URL 带 `?t=` 就用它，否则调 `GET /api/bootstrap` 取 token 再连（同源请求会被 Origin 校验放行）。
- **平滑打字默认常开**，不再暴露开关。保留一个调试后门 `?typing=off` 即可。
- **Demo 不删代码，只藏入口**：改成 `?demo=1` 才启用（`web.test.ts` 里有 6 条用例依赖 FakeTransport 与三个场景，删代码会连带删测试）。正式界面不再出现任何"演示"字样。

---

## 2. Harness 版本同步

### 2.1 为什么不能只靠 ACP 的 agentInfo

ACP `initialize` 返回的 `agentInfo` 是**适配器**身份（`@zed-industries/claude-code-acp 0.16.1`），
不是底层 CLI（`claude 2.1.309`）。而且 npx 启动的 harness，直接跑 `<command> --version` 拿到的是 npx 的版本，不是 CLI 的。

所以：**在配置里显式声明版本命令**。

```json
"claude-code": { "command": "npx", "args": ["-y", "@zed-industries/claude-code-acp"],
                 "versionCommand": ["claude", "--version"] },
"codex":       { "versionCommand": ["codex", "--version"] },
"dsh":         { "versionCommand": ["/Applications/DeepSeek Harness.app/…/bin/dsh", "--version"] },
"opencode":    { "versionCommand": ["opencode", "--version"] },
"openclaw":    { "versionCommand": ["openclaw", "--version"] }
```

### 2.2 解析规则（有实测依据）

三条真实输出：

```text
claude --version  →  2.1.309 (Claude Code)
codex  --version  →  WARNING: proceeding, even though we could not create PATH aliases…
                     codex-cli 0.153.4
dsh    --version  →  0.2.1-rc.5
```

规则：

1. **取最后一行非空输出**（codex 会先打一行 WARNING，取第一行必错）
2. 正则提 `\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?`（要支持 `-rc.5` 这种预发布）
3. 超时 **5s**，超时/ENOENT 记录状态而不是抛异常
4. 结果缓存 **10 分钟**，只在手动"同步"时强制刷新

### 2.3 API

```ts
// GET /api/harnesses  →  { harnesses: HarnessView[] }
// POST /api/harnesses/refresh （鉴权）→ 立即重跑探测并返回

interface HarnessView {
  id: string;                 // claude-code / codex / dsh / opencode / openclaw
  configured: boolean;
  status: "ok" | "missing" | "error";
  cliVersion?: string;        // 2.1.309
  adapterName?: string;       // @zed-industries/claude-code-acp
  adapterVersion?: string;    // 0.16.1（来自 ACP agentInfo）
  checkedAt: string;
  error?: string;
}
```

**不要在 boot 时全量探测**：那会给启动加 4~5 个进程和最多 20 秒。改为**惰性**——设置面板第一次打开时触发，之后走缓存。

### 2.4 UI

顶栏 ⚙ → 右侧抽屉「设置 · Harness」：

```text
┌ Harness 版本 ──────────────── [同步版本] ┐
│ Claude Code   claude 2.1.309   ● 正常    │
│               claude-code-acp 0.16.1     │
│ Codex         codex-cli 0.153.4 ● 正常   │
│ DSH           dsh 0.2.1-rc.5    ● 正常   │
│ OpenCode      未安装            ○ 缺失   │
│ OpenClaw      未安装            ○ 缺失   │
└──────────────────────────────────────────┘
```

- 未安装的给一行安装命令（可复制）
- 同步中按钮转圈，完成后就地更新，不整页刷新
- 座位卡片 hover 时也带出 `model` 与 `cliVersion`

---

## 3. 任务清单

| # | 任务 | 验收 |
| --- | --- | --- |
| S1-1 | 配置 schema 增加 `versionCommand`，示例补齐 5 个 harness | 缺省时不报错（该 harness 显示"未配置版本命令"） |
| S1-2 | `probeHarnessVersion()`：取最后一行 + 版本正则 + 5s 超时 + 10min 缓存 | 4 条单测：警告前缀 / 预发布 / 命令缺失 / 超时 |
| S1-3 | `GET /api/harnesses` 结构化 + `POST /api/harnesses/refresh` | 返回 5 个 harness，缺的标 missing |
| S1-4 | 顶栏精简 + ⚙ 设置抽屉 | 顶部只剩 brand / seq / ⚙ |
| S1-5 | Live 唯一模式：token 从 URL 或 bootstrap 取 | 不带 token 打开也能连上 |
| S1-6 | Demo 改为 `?demo=1` | 默认打开无演示痕迹；`?demo=1` 仍可跑三场景，现有 6 条测试仍绿 |

---

## 4. 验收

1. 打开页面：顶部只有品牌、seq、⚙；无任何"真实/演示/平滑打字"字样
2. 点 ⚙ → 显示 5 个 harness，claude 2.1.309 / codex 0.153.4 / dsh 0.2.1-rc.5、opencode 与 openclaw 显示未安装
3. 点"同步版本" → 按钮转圈 → 数字更新
4. 把某个 `versionCommand` 改成不存在的命令 → 该项显示"缺失"，其余不受影响，页面不崩
5. `?demo=1` 仍能完整演示；不带参数打开则不会出现 demo 控件

---

## 5. 注意

- 同步会并发 spawn 最多 5 个 `--version` 进程，务必带超时，且**用户点一次只跑一轮**
- 版本命令失败**不能**影响 harness 本身可用性（探测是旁路，不参与座位创建）
- 删掉 UI 开关后，检查 `web.test.ts` 里是否有断言依赖"模式切换"按钮的文字（没有最好，有就一起改）
