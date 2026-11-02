# 代码审查 — Sidecar 生命周期闭环（commit 61b8b64）

- 审查人：架构/评审
- 日期：2026-11-02
- 方式：运行编译产物 + `kill -9` 宿主 + 双实例抢同一 home + 非 TTY 启动对照实验

## 结论

**上次的 P1 修好了——而且是真修好了，我复现不出残留了。**

但这次改动引入了一个新的副作用：**看门狗的触发条件太宽，非 TTY 启动会立即自杀**。

## 实测通过

### 1. `kill -9` 宿主 → 子进程跟着死（上次的 P1）

```text
启动 orbit-desktop → server=1 acp=2
kill -9 宿主         → server=0 acp=0 desktop=0
```

stdin EOF 看门狗按预期工作。这是唯一能覆盖 `kill -9` 的机制，方向正确。

### 2. 同 home 双实例收编（方案 C）

```text
A 启动 → server.json = { pid: 73242, port: 61000 }
B 用同一 --home 启动 → A 的 pid 73242 存活检查 = 0，只剩 B 一个 server
```

收编生效，不会再出现"两个 server 抢一本账"。

### 3. P2 两项

- `kill(pid, SIGTERM)` 替代负 PID，语义诚实（不假装有 setsid）
- 关窗先 `kill_sidecar` 再 `exit(0)`，顺序对

## P2（新引入）：非 TTY 启动会立即自杀

看门狗的触发条件写的是：

```ts
if (readyJson || !process.stdin.isTTY) { … process.stdin.on("end", shutdown) }
```

我做了对照实验（stdin 重定向到 `/dev/null`，**不带** `--ready-json`）：

```text
timeout 6 orbit-server --port 0 --web-dist … < /dev/null
→ Received stdin EOF (parent process terminated), shutting down gracefully
→ exit=0
```

也就是说：**任何非 TTY 启动都会瞬间退出**，包括

- `nohup orbit-server … &`
- systemd / launchd / supervisor 托管
- Docker（无 TTY）
- CI / 脚本后台任务
- 你文档里那条验证命令，如果在非交互终端里跑

桌面场景没问题（Tauri 的管道一直开着），但这会让**自托管/服务器部署直接不可用**，而且报错信息写的是"parent process terminated"，排查方向会被带偏。

### 修法

把看门狗改成**显式 opt-in**，而不是靠 `!isTTY` 猜：

```ts
// desktop 侧启动参数里加上 --sidecar
if (args.includes("--sidecar")) {
  process.stdin.resume();
  process.stdin.on("end", () => shutdown("parent pipe closed"));
}
```

或者更精确：判断 fd 0 是不是 FIFO（`fs.fstatSync(0).isFIFO()`），而不是"不是 TTY"。
再加一条测试：`execFile(bin, [...], { stdio: ["ignore", "pipe", "pipe"] })` 应能持续存活超过 3 秒。

## 总评

三件事（看门狗、收编、信号语义）都做对了方向，而且 `kill -9` 这条最难的路径真的通了——
这是桌面应用和命令行服务最大的分野，补上它，App 才敢说自己"关得掉"。

现在只剩一个判断题：**看门狗是"桌面专用"，还是"进程级默认"？**
把这件事显式化（`--sidecar`），比让它靠"是不是 TTY"隐式推断更可靠——隐式推断在容器和 CI 里几乎没有正确答案。
