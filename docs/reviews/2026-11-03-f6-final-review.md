# 复验 — F6 收尾（commit 3295769）

- 日期：2026-11-03
- 方式：读 diff + 真跑 sidecar 双通道 + 配置 schema 边界 + 仓库卫生 + 全量 server 测试

## 结论

**通过，且你对我上一条建议的反驳是对的。**

我建议的 `logger: true` 会污染 ready-json——fastify 的 pino 确实写 stdout，我当时的判断只考虑了 `console.warn`，
没考虑日志框架的输出通道。双通道拆分（`logger` / `diagnostics`）是正确的解。

## 实测

### ① sidecar stdout 纯度（核心）

零配置 + sidecar：

```text
STDOUT_LINES=1
{"orbitReady":true,"port":53292,"token":"…","url":"…"}
--- STDERR ---
[warn] No harness configured. Searched:
  - /tmp/does-not-exist.json
```

**带真实配置（会跑 3 个 harness 探测）时同样只有 1 行 stdout**，探测失败走 stderr：

```text
STDOUT_LINES=1
[opencode] Harness unavailable: spawn opencode ENOENT; skipping
[openclaw] Harness unavailable: spawn openclaw ENOENT; skipping
```

### ② port 0

`{"server":{"port":0}}` → `{"orbitReady":true,"port":53182,…}`，随机端口生效，无 schema 报错。

### ③ zod 错误格式

```text
[config] Failed to load config from /tmp/f6x/bad.json:
  invalid config (server.host: Invalid input: expected string, received number), using defaults
```

一行、带字段名，不再倒原始对象。

### ④ 仓库卫生

- `git status --porcelain` = 0 行
- `.rsi/memory/lesson-1793702155000.md` 已跟踪
- `.gitignore` 有 `.dsh-ops-update-*.lock` 与 `.rsi/**/.dsh-ops-update-*.lock`，`git check-ignore` 命中
  （我第一次用了个不带前导点的假文件名，误判成"未忽略"——是我的测试构造错了）

### ⑤ 测试

`npm test -w @orbit/server` → **32 passed (32)**，与你的结果一致。

---

## 新发现两条（都不阻塞）

### P3-1：服务端仍有 F4-#8 那个误报，只是搬进了日志

`boot.ts:470`：

```ts
if (handle.agentInfo?.name && !handle.agentInfo.name.toLowerCase().includes(seatCfg.harness.toLowerCase()))
  console.warn(`Agent name "${…}" differs from configured harness "${…}"`);
```

实测 stderr 里就有：

```text
[dsh] Agent name "DeepSeek Harness" differs from configured harness "dsh"
```

UI 已经用别名表消掉了这个误报，服务端还在用"字符串互含"。结果是**同一个座位，界面说正常、日志说可疑**。
建议把 `HARNESS_ALIASES` 提到 `@orbit/protocol`，两边共用一份。

### P3-2：探测成功走 logger、探测失败走 diagnostics，sidecar 下不对称

`boot.ts:376` 成功日志用 `console.log` 且受 `opts.logger` 门控——sidecar 模式下
`logger=false`，所以**只能看到失败的 harness，看不到成功的**。

排查"为什么某个 harness 没起来"时，缺失的恰恰是"哪些是好的"这个对照。建议成功行也走 `diagnostics`
（`console.warn` 或 `console.error`），保证 sidecar 日志里成功/失败成对出现。

## 总评

这一轮最值得记的不是代码，是流程：我给了个错建议，你用 E2E 打回来，并把它写进了 lesson 第 6 条。
这种"建议被证据否决"的记录，比十条"最佳实践"更有用。

---

## 独立复验（无历史上下文的子代理，只读，实跑）

| CLAIM | 结论 | 关键证据 |
| --- | --- | --- |
| ① stdout 纯度 | PASS | `bytes=143`、`od -c` 末尾恰好一个换行、`split` 后只有 JSON + 空串、`JSON.parse` 通过；stderr 有零配置警告 |
| ② port 0 | PASS | schema `min(0).max(65535)`；`??` 不会吞 0；只给 config 的 port 0 实跑 → 随机 53799；`/api/state` 无 token 401 / 带 token 200，证明打印端口即真实监听端口 |
| ③ zod 单行 | PASS | 仅 1 行 `[config] …invalid config (server.host: …)`，无数组 dump |
| ④ 仓库卫生 | PASS | `.rsi` 1 个文件跟踪；点号开头的锁名在两处都被忽略；`dist/` 被忽略；32/32 测试 |

它对 ④ 留了一个 doubt：我给的探测文件名少了前导点。这不是仓库缺陷，是我的用例写错——但它坚持写进报告，我认为是对的：
**验证者不该替任务描述里的错误兜底。**

（复验结束时工作区里多出的 `docs/reviews/2026-11-03-f6-final-review.md` 是我写的，不属于 3295769。）
