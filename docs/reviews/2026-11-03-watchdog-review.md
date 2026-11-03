# 代码审查 — 看门狗 opt-in 修复（commit 2cf4fee）

- 审查人：架构/评审
- 日期：2026-11-03
- 方式：三组对照实验（非 TTY / 管道断开 / 伪 sidecar）+ 桌面 `kill -9` 复测

## 结论

**通过。** 三组实验全部符合预期，之前那个"非 TTY 启动即自杀"的问题彻底消失了。

## 对照实验

| 场景 | 参数 | 预期 | 实测 |
| --- | --- | --- | --- |
| A. 自托管（非 TTY） | 无 `--sidecar`，stdin=`/dev/null` | 持续存活 | ✅ 跑满 6s（exit 124） |
| B. 桌面（管道断开） | `--sidecar`，stdin=pipe，1s 后关闭 | 优雅退出 | ✅ exit 0，日志见 graceful |
| C. 误用（`--sidecar` + 非 FIFO） | `--sidecar`，stdin=`/dev/null` | 不挂看门狗 | ✅ 跑满 6s（exit 124） |

C 这一组是我故意构造的"参数传了但环境不对"，`isFIFO()` 的第二道校验把它挡住了——这正是双重保险的价值：
**参数表达意图，fstat 表达现实，两者都对才挂看门狗。**

## 桌面链路复测

```text
启动 orbit-desktop → server=1 acp=2
kill -9 宿主        → server=0 acp=0
```

`--sidecar` 已加进 Tauri 的 args（main.rs:111），`kill -9` 依旧干净。桌面与自托管两条路径现在互不干扰。

## 仍未闭环的一件事（M1 遗留）

`boot.ts:127-134` 回放时传的是 `record.frame`，**没有带上 `record.ts`**：

```ts
serverProjection = reduceAction(serverProjection, { kind: "frame", frame: record.frame });
```

而投影里时间是 `formatTimestamp(event.ts)`，`ts` 缺失就回落到 `new Date()`。
所以每次重启，历史消息的时间都会变成重启时刻（我上一轮实测到 `08:46:03 → 08:47:32`）。

一行修：

```ts
frame: { ...record.frame, payload: { ...record.frame.payload, ts: record.ts } }
```

## 总评

这一轮改得干净：不是把 `!isTTY` 换成另一个隐式判断，而是加了显式开关 + 物理校验两层。
"显式意图 + 双重验证"这个模式，值得在别的地方继续用（比如将来加 `--headless`、`--ci` 这类模式开关时）。
