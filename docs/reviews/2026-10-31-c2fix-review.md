# 代码审查报告 — mcpServers 描述符修复（commit ea78813）

- 审查人：架构/评审
- 日期：2026-10-31
- 方式：抓 `session/new` 真实报文 + WS 抓帧 + 全量测试

## 结论

**通过。** C2 的 P1 已闭环，我用同一套探针复验，报文形状完全正确：

```json
"mcpServers": [{
  "type": "http",
  "name": "orbit-mesh",
  "url": "http://127.0.0.1:53993/mcp?seat=agent%3A%2F%2Fcodex%2Flead&t=devtoken",
  "headers": []
}]
```

## 复核结果

| 项 | 验证 | 结果 |
| --- | --- | --- |
| P1 描述符形状 | 落盘 `session/new` 参数 | ✅ `type: "http"` + url + headers |
| 类型约束 | 读 `McpServerSpec` 联合定义 | ✅ 判别联合，stdio 带 `type: "stdio"` |
| 规范化分支 | 读 `normalizeMcpServers` | ✅ http/sse/stdio 三分支，headers 与 env 都做 Record→数组归一 |
| task 帧重复 | WS 抓帧 | ✅ 无重复，queued→running→done 各一次 |
| 全量测试 | `npm test` | ✅ 124 passed / 2 skipped |

新增的 C2-1 probe 测试断言了 `createSeat` 收到的描述符形状，方向正确——它拦的是"我们发出去的东西"，
这正是上一轮缺失的那一端。

## 一个小观察

`normalizeMcpServers` 里 stdio 分支强制输出 `type: "stdio"`，而 ACP 的 `McpServerStdio` 类型定义里 `type` 可选。
多写一个显式 `type` 通常无害（协议上是可辨识的），但如果某个 Agent 的实现做了严格 schema 校验（不允许 stdio 带 type），
就会被拒。建议在 E1 联调真实 Agent 时留意这一点，必要时把 stdio 的 `type` 去掉。

## 总评

修复干净：类型、规范化、注入点三处一起改，而不是只在 boot 里打补丁。
现在 M0a 的代码侧只剩"真机验证"这一件事了。
