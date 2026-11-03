# F4 规格 — 实机反馈的 8 个问题（诊断 + 修法）

- 日期：2026-11-03
- 来源：用户实机截图与描述
- 结论：**6 个是 bug（含 2 个功能错误），2 个是信息展示不诚实**

---

## 1. 新建会话后仍显示上一会话的消息（P0）

**根因**（已定位到代码）：`projection.applySnapshot` 第 177-179 行——

```ts
let mergedMessages = state.messages;
if (snapshot.messages && snapshot.messages.length > 0) {  // ← 空会话直接跳过
  ...
}
```

新会话的 snapshot 里 `messages = []`，于是**保留了旧会话的消息**。

**修法**：以 `sessionId` 为准，切换会话时**无条件**用 snapshot 覆盖 `messages` / `subThreads` / `tasks`；
本地未发送的草稿与已发送但未确认的消息按 `clientMsgId` 单独合并。

**验收**：新建会话 → 聊天区立即为空；切回旧会话 → 历史完整。

---

## 2. 工具调用太吵，应该折叠成一行（P2）

**现状**：每个 `tool.call` 都渲染成一个块，命令全文直接铺在屏幕上（截图 1）。

**修法**：默认折叠成单行 chip：

```text
[ TOOL ] Terminal · find . -name '*.md' … · SUCCESS  ▾
```

- 命令摘要截断到 60 字符，hover 显示全文
- 点击展开才显示完整 Input / Output
- 连续多个 tool 调用可合并成一组"执行了 3 个工具"

**验收**：一次任务后主聊天区纵向长度减少一半以上。

---

## 3. "Terminal" 是什么？Input 里为什么是 `{}`（P1）

`Terminal` 是 ACP `tool_call.title` 字段的原值（Claude Code 对 shell 工具的命名），不是我们的 bug；
但**展示成用户看不懂的英文名词**是我们的事。

**Input 为空**：ACP 的 `tool_call` 有时不带 `rawInput`，真实参数在后续 `tool_call_update` 的 `content / rawOutput` 里。我们现在只读了前者。

**修法**：
1. 工具名做映射：`Terminal → 终端`、`edit → 编辑文件`、`read → 读取文件`、`grep → 搜索`
2. `tool_call_update` 到达时回填 input / output（按 `toolCallId` 合并到同一条消息）
3. **参数为空时不要渲染 "Input: {}"**，显示"无参数"或直接隐藏该区块

**验收**：任何工具卡展开后要么看到真实命令，要么看到"无参数"，绝不出现空对象。

---

## 4. 自己发的消息是纯黑，不好看（P2）

现在：`bg-[#17191c] text-white`。

建议改 SwarmDeck 的墨绿：`bg-[#2f3a34] text-[#f3f5f2]`，或更轻的 `bg-[#eef2ec] text-[#1a1d1a]` 配 1px 边框。
前者与米白画布对比更强、又不刺眼，推荐前者。

---

## 5. 工作区只能手填，不能选文件夹（P2）

浏览器出于安全**无法**拿到本地绝对路径，所以"文件夹选择器"必须由服务端提供：

**Web 模式**：加目录浏览接口

```ts
GET /api/fs/dirs?path=<abs>  →  { path, parent, dirs: [{name, path}] }
// 限制：只列目录、跳过隐藏项与 node_modules、禁止越出用户 home、符号链接不跟随
```

前端做一个"选择工作区"弹窗：面包屑 + 目录列表 + 上一级 + 确认。

**Tauri 模式**：用 `tauri-plugin-dialog` 的原生目录选择器（能调则优先调，失败回退到服务端浏览）。

**验收**：不手打路径也能选中 `~/projects/xxx`。

---

## 6. 动画位置不对，飞机飞出屏幕（P0，根因已找到）

我实测了一次飞行，拿到坐标：

```text
座位图标 rect: { x: 25, y: 391, w: 24, h: 24 }     ← 正确
输入框 rect:   { x: 0,  y: 0,   w: 0,  h: 0 }       ← 错！
飞机 transform: translate(5.4, -6.1) …              ← 在视口左上角外
```

**根因**：`PacketLayer` 用 `document.querySelector("form input")` 找输入框，
而页面上**第一个 form 是左栏的"添加 Agent"表单**（折叠时 rect 全 0）。于是飞机从 (0,0) 起飞，
弧高按弦长算出来是负 Y，直接飞出视口——所以"位置不对、什么都看不到"。

**修法**：
1. 给聊天输入框加固定 id：`id="composer-input"`，坐标查询只认它
2. 兜底：rect 面积为 0 时回退到窗口底部中心（`{w/2, h-80}`）
3. 弧高再夹一次：`ctrlY = Math.max(60, midY - arch)`，保证弧顶不出屏

**验收**：发消息后飞机从我输入框上沿起飞、落在目标座位图标上，全程在视口内。

---

## 7. 显示的模型和真实不一致（P1）

`seat.model` 来自**配置**（`orbit.config.json` 的 `model` 字段），但我们把它标成了
"当前运行模型"，还据此点亮"异构模型"角标——**这是把配置值当运行时值展示**，不诚实。

真实模型在 harness 自己手里：Codex 读 `config.toml`，Claude 由 provider 决定。我们拿不到可靠值。

**修法（两步）**：
1. 文案改为 **"配置模型"**，tooltip 注明"来自 Orbit 配置，不代表 harness 实际模型"
2. 只有在 harness **明确上报**了实际模型时才显示"实际"标签与"异构模型"角标；
   上报来源：ACP `session_info_update` / codex 输出里的 `Model metadata for X` 行（我们已经在过滤这行，可以顺手解析出模型名存进 seat）
3. 设置抽屉提供"手动修正模型标签"的输入框

**验收**：界面上不再出现"我以为是 gemini，实际不是"的困惑；拿不到真实值时明确写"配置值"。

---

## 8. DSH 为什么显示"配置不符"（P1）

**根因**（已定位）：`HarnessRail.tsx:353`

```ts
const isMismatch = seat.agentName &&
  !seat.agentName.toLowerCase().includes(seat.harness.toLowerCase().replace("-code", "")) &&
  !seat.harness.toLowerCase().includes(seat.agentName.toLowerCase());
```

DSH 的 `agentName` 是 "DeepSeek Harness"，`harness` 是 "dsh"：
"deepseek harness" 不含 "dsh" → 前半为真；后半也为真 → **误报**。

**修法**：改成别名表匹配

```ts
const ALIASES = {
  "claude-code": ["claude", "anthropic"],
  "codex": ["codex", "openai"],
  "dsh": ["deepseek", "dsh"],
  "opencode": ["opencode"],
  "openclaw": ["openclaw"],
};
// 只有 agentName 与所有别名都不匹配时才标记
```

并且只在**真的可能有问题**时展示（例如 agentName 指向了另一个已知 harness），否则宁可不显示——
误报比不报更伤信任。

**验收**：DSH 卡片不再出现"配置不符"；人为把 claude 座位的命令换成 codex-acp 时会亮。

---

## 优先级

| 级别 | 项 | 理由 |
| --- | --- | --- |
| **P0** | #1 新会话串旧消息、#6 飞机飞出屏幕 | 功能错误，用户第一步就会撞上 |
| **P1** | #8 误报配置不符、#7 模型不诚实、#3 空 Input | 误导信息，损害信任 |
| **P2** | #2 工具卡折叠、#4 气泡配色、#5 目录选择器 | 体验问题，但不影响正确性 |

## 一个共性

#7 和 #8 是同一类错误：**把"我们猜的"当"事实"展示**。
建议定一条规矩，写进前端组件注释：**配置值永远标注来源，运行时值才允许无标注**。
