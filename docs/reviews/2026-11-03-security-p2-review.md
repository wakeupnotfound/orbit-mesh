# 复验 — 凭据处置与两个 P2（commit 1f10b94）

- 日期：2026-11-03
- 方式：仓库凭据扫描 + 起真服务核对 seat.model + 跑 adapter 测试

## 结论

**凭据已从工作区与 HEAD 移除，两个 P2 都落地并实测生效。**

另外要认领一处我自己的失误：**上一轮我在评审文档里引用了那把 Key，并且被提交进了仓库**（`0ddf6c4`）。
已在新提交里把它替换为占位符（`15a4348`）。

## 凭据状态

| 检查 | 结果 |
| --- | --- |
| `orbit.config.json` 是否被追踪 | ✅ 已不在索引（`git ls-files` 只剩 example） |
| `orbit.config.example.json` | ✅ 占位符引用环境变量，支持 VAR:-default 语法 |
| 工作区里还有明文 key 吗 | ✅ 追踪文件中 0 处 |
| git 历史里还有吗 | ⚠️ **有**（`cf0e22e` / `0ddf6c4`） |
| 仓库有远端吗 | ✅ 无（`git remote -v` 为空），未推送过 |

**仍然建议**：

1. 那把 key 还是换掉——它在本地历史里，而且开发过程中被多处引用（`.claude-home/settings.json`、`.codex-home/auth.json` 里也有）；
2. 本地 `orbit.config.json` 里仍写着"带默认值的环境变量表达式"，默认值就是明文 key；建议去掉默认值，只保留变量引用；
3. 将来若推 GitHub，先跑 `git filter-repo --replace-text` 把历史里的 key 换成占位符。

## P2-1 模型标识（实测）

起服务后 `/api/bootstrap` 返回：

```json
[
  { "id": "agent://claude-code/lead", "harness": "claude-code", "model": "claude-sonnet-5-5" },
  { "id": "agent://codex/worker-1",   "harness": "codex",       "model": "gemini-3.8-flash" },
  { "id": "agent://dsh/worker-1",     "harness": "dsh" }
]
```

链路打通：protocol schema → boot 装配 → bootstrap → 前端卡片。
异构判定（harness=codex 但 model 不含 gpt/codex/o1/o3）会点亮琥珀色"异构模型"角标，正好覆盖这次真实遇到的 gemini 场景。

## P2-2 告警前缀过滤（实测）

`adapter-sdk` 61 条测试全绿，含新增用例：`Model metadata for … not found` 与
`WARNING: proceeding, even though…` 命中白名单后不再发 `text.delta`，
转为 `adapter.warn{code:"harness.warning"}`。

这样既保住了审计线索，又不让 8KB 的 `resultText` 预算被噪声吃掉。

## 一个建议

白名单目前是两条正则。建议在 `translate.ts` 旁边留一行注释，说明**什么情况下可以加新规则**：
只加"确定与任务无关的客户端本地告警"，且必须配一条测试。否则半年后这里会变成一锅什么都往里塞的过滤网，
把真正的失败信息也吞掉——那比噪声危险得多。
