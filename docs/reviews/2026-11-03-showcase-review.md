# 代码审查 — 收尾三件套与双活验证（commit cd320f7）

- 审查人：架构/评审
- 日期：2026-11-03
- 方式：起真服务复跑一次 Claude→Codex 派活 + 读账本还原链路 + 重启验时间戳 + 审查仓库凭据

## 结论

**功能上，这是这个项目的里程碑：跨 harness 双活协作真的跑通了，我独立复现了。**
**但有一个必须先处理的 P0：真实的 Anthropic API Key 被提交进了仓库，而且从 `cf0e22e` 起就在 git 历史里。**

---

## P0（安全）：`orbit.config.json` 里有明文 API Key

```json
"ANTHROPIC_API_KEY": "sk-REDACTED-ROTATE-ME"
```

- 文件是**被追踪**的（`git ls-files` 有它），从 `cf0e22e` 起进入历史
- 你之前给过 `github.com/wakeupnotfound/orbit-mesh` 的链接——**如果推过，这把 key 必须当作已泄露**

### 处置顺序（按优先级）

1. **先吊销并换新 key**（唯一能真正止损的动作，改代码是其次）
2. 配置里改成读环境变量 `ANTHROPIC_API_KEY`，启动时解析，配置只留占位符
3. 把 `orbit.config.json` 加进 `.gitignore`，仓库里只留 `orbit.config.example.json`
4. 若已推送：用 `git filter-repo` 或 BFG 清历史；否则至少从 HEAD 移除 + 确认旧 key 已失效

好消息：`.claude-home/ .codex-home/ .dsh-home/ .orbit/` 都已正确 gitignore，没有别的凭据泄漏。

---

## 双活验证（我复现的）

从 `.orbit/events.jsonl` 还原出的任务链：

```text
seq 398  queued   agent://user/console        → agent://claude-code/lead
seq 399  running  agent://user/console        → agent://claude-code/lead
seq 406  queued   agent://claude-code/lead    → agent://codex/worker-1
seq 407  running  agent://claude-code/lead    → agent://codex/worker-1
seq 800  task done
```

两个 run 的实际产出：

| run | seat | 长度 | 内容摘要 |
| --- | --- | --- | --- |
| …3909871 | claude-code/lead | 1270 | "packages 目录下共有 47 个 .ts 文件。我自己用 find 重跑了一遍，结果和 worker 一致" |
| …3916625 | codex/worker-1 | 2212 | 规划 + 执行 find 计数 + 交付 |

**复核机制确实在工作**：lead 不是转贴，而是自己重跑了一遍 `find` 再下结论。这是这个产品最核心的那条价值链，现在有证据了。

## 回放时间戳（M1 遗留）已闭环

重启服务后读 snapshot：

```text
You   08:45:56  当前目录有多少个 markdown 文件
Agent 08:46:03  orbit-mesh 目录下共有 31 个 markdown 文件…
```

时间保持不变，不再退化为重启时刻。`record.ts` 注入那一行改对了。

## P2

**1. 座位身份/模型在 UI 上不可见。**
worker 每次输出开头都是 `Model metadata for gemini-3.8-flash not found`——
标着 "codex" 的座位，实际跑的是 Gemini。这次是 **lead 自己在 openQuestions 里发现并标注的**：

> worker 输出出现 gemini-3.8-flash 模型提示，与 codex 座位标注不符，是否符合预期？

复核机制抓到了这个异常，很漂亮；但也说明产品层缺一个字段：**每个座位当前用的是什么模型**。
建议 `SeatView` 增加 `model`，卡片上显示，与配置不符时打角标——和之前 agentName 的处理一致。

**2. harness 的告警文本混进了 resultText。**
那段 "Model metadata … not found" 是作为 agent 正文流进来的，占了 8KB 预算，还得让 lead 花推理判断它是不是噪音。
建议在翻译层维护**已知前缀白名单**（只过滤确定无害的），命中就转成 `adapter.warn` 而不是正文。

## 总评

README 那段"左边一个 Claude Code，右边一个 Codex"这次是名副其实的——我第一次能用账本证明这件事真的发生了，而不是听描述。

把 key 换掉、配置改成环境变量之后，这个项目就可以拿出去见人了。
