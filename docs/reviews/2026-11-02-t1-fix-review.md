# 代码审查 — T1 修复与实机编译（commit b3d963d）

- 审查人：架构/评审
- 日期：2026-11-02
- 方式：**运行编译出的 `orbit-desktop` 二进制** + 进程级观测 + 源码复核

## 结论

**P1 的两个问题都修对了，App 现在能真正起窗口、能拉起 sidecar 和 Agent。**
但实测暴露了一个新的 P1：**App 被异常终止时，sidecar 服务器本身不会跟着退出，下次启动会变成两个 server 写同一本账。**

## 实机验证记录

| 步骤 | 观测 |
| --- | --- |
| 启动 `orbit-desktop` | ✅ 进程存活，sidecar 被拉起 |
| sidecar 参数 | ✅ `--web-dist …/target/debug/web --home ~/Library/Application Support/com.orbit.mesh --port 0 --ready-json` |
| ACP Agent | ✅ 2 个 `claude-code-acp` 进程被正常拉起 |
| `windows: []` | ✅ 生效，无 label 冲突（窗口能建） |
| 单实例插件 | ✅ 已编译进二进制（Cargo 依赖 + plugin 注册都在） |

P1-1（窗口冲突）与 P1-2（退出钩子）的代码都改对了；PATH 也改成 `-lc` + 取最后一行；失败路径有诊断窗口；图标与 `frontendDist` 都按规格收拾过。

## P1（新发现）：sidecar 不随父进程死亡

我用 `SIGTERM` 结束 `orbit-desktop` 后：

```text
after_desktop_kill: server=1  acp=2  desktop=0
```

**server 活着，agent 也活着。** 重新启动 App 后：

```text
51691  orbit-server …          ← 上一次的孤儿，仍在跑
52362  orbit-server …          ← 新的
```

两个 server 用的是**同一个 `--home`**。也就是说两个进程同时往同一本 `events.jsonl` 追加、各自分配 seq —— 这是 M1 账本最怕的场景，会直接破坏 seq 单调与投影一致性。

`children.json` 的清缴只覆盖"Agent 子进程"，**没有覆盖 server 自己**。

### 修法（建议 A + C 一起做）

**A. sidecar 自杀看门狗（覆盖 SIGKILL）**
Tauri 与 sidecar 之间是管道通信，父进程一死，sidecar 的 stdin 就会 EOF：

```ts
process.stdin.on("end", () => shutdown("parent gone"));
process.stdin.resume();   // 必须 resume 才会收到 end
```

这是唯一能覆盖 `kill -9` 的手段——父进程都无法执行清理代码。

**C. 启动时收编同 home 的旧 server（兜底）**
在 `ORBIT_HOME` 写 `server.json { pid, port, startedAt }`；启动时若发现该 pid 仍存活且 cmdline 是 orbit-server，
先 `SIGTERM` 它、等它退出，再继续。这样"上一次没死干净"永远不会变成"两个 server 抢一本账"。

## P2

**1. `libc::kill(-pid)` 大概率是空操作。** Tauri 的 shell 插件 spawn 子进程时没有 `setsid`，
sidecar 不是进程组组长，负 PID 会返回 ESRCH。真正起作用的是 `child.kill()` + 服务端自己的 SIGTERM handler。
要么显式 `setsid`，要么删掉这行以免给人"组杀已生效"的错觉。

**2. 真实关窗路径仍未验证。** 我只能发 SIGTERM，无法模拟点红色按钮。需要你手动点一次窗口关闭按钮，确认：
`win.on_window_event(CloseRequested) → app.exit(0)` 是否真的触发了 `RunEvent::ExitRequested`
（`app.exit(0)` 在某些 Tauri 版本会直接退出、跳过 ExitRequested）。稳妥做法是关窗时**先** `kill_sidecar_group` 再 `exit(0)`。

**3. 我的运行环境有 WebKit 沙箱报错**（`~/Library/WebKit/... permission denied`），这是沙箱限制，你本机正常运行时应该没有；这里仅说明我没能目视确认窗口内容。

## 总评

从"能编译"到"能起窗口"，这一步跨过去了，而且 sidecar 参数、资源路径、PATH 全对——这些是最容易在真机上翻车的地方。

现在剩下的是**生命周期闭环的最后一环**：父进程死了，子进程也得死。
桌面应用和命令行服务最大的区别就在这里——命令行里用户按 Ctrl+C 一切结束，而 GUI 可能被强制退出、被系统回收、被用户从"活动监视器"里杀掉，没有任何清理代码会执行。

补上 stdin 看门狗 + 启动收编，这一环就闭合了。
