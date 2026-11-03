# F5 规格 — 界面图标系统（harness 标识 + 按钮）

- 日期：2026-11-03
- 现状：界面 chrome 里有 33 处 emoji（👑 🤖 ⚙ 📎 ✕ ▾ ⋯ ＋ ⚠️ 📁 …），分布：
  `HarnessRail 10 · ChatPanel 8 · NewSessionModal 7 · App 5 · SettingsDrawer 2 · ApprovalInbox 1`
- 目标：把 emoji 全部换成统一图标系统，并让每个 harness 有**一眼可辨**的标识

![图标系统 mock](assets/icon-system-mock.png)

---

## 1. 图标来源

**Lucide**（ISC，可商用）：24px 网格、2px 描边、圆角端点——和我们现有的瑞士排版最合。

```bash
npm i lucide-react -w @orbit/web
```

统一封装一个薄组件，杜绝"这次 14px、下次 18px、描边有的 1.5 有的 2"：

```tsx
// components/Icon.tsx
export function Icon({ icon: LucideIcon, size = 16, className, label }) {
  return (
    <LucideIcon
      size={size}
      strokeWidth={1.75}
      className={className}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    />
  );
}
```

---

## 2. Harness 标识（重点）

emoji 的问题是：🤖 出现在三个 harness 上，等于没有标识。三个方案：

### A. 字母 monogram + 品牌色（**推荐**）

```text
┌──┐ ┌──┐ ┌──┐ ┌──┐ ┌──┐ ┌──┐
│ C│ │ X│ │ D│ │ O│ │ K│ │ H│     ← 字母 + 各自品牌色，lead 带皇冠角标
└──┘ └──┘ └──┘ └──┘ └──┘ └──┘
```

- 34×34 圆角 10px，背景是品牌色 10% 混合白，边框 32%
- 字母用 mono 粗体 14px
- **lead 右上角一个 15px 皇冠徽章**（Lucide `crown`，琥珀色）
- 优点：辨识度最高、缩到 20px 仍分得清、不涉及任何品牌 logo 版权

### B. 语义图标 + 品牌色

| harness | 图标 |
| --- | --- |
| claude-code | `sparkles` |
| codex | `terminal` |
| dsh | `audio-lines` |
| opencode | `code` |
| openclaw | `feather` |
| hermes | `bot` |

优点是有语义；缺点是 C 和 K 两个暖色+曲线图标在小尺寸下容易混。

**建议 A**，B 的图标可以留作"未识别的 harness"的兜底。

### 品牌色表

```ts
const HARNESS_COLOR = {
  "claude-code": "#C2703E",  // 陶土
  "codex":       "#0E9F6E",  // 松绿（与 App 图标同源）
  "dsh":         "#2563EB",  // 深蓝
  "opencode":    "#7C3AED",  // 紫
  "openclaw":    "#EA580C",  // 橙
  "hermes":      "#B45309",  // 赭
};
```

---

## 3. 按钮映射

| 现在 | 换成 | 用在哪 |
| --- | --- | --- |
| `⚙` | `settings` | 顶栏设置 |
| `＋` / `+ 新建` | `plus` | 新建会话 / 添加 Agent |
| `⋯` | `ellipsis` | 座位卡菜单 |
| `✕` | `x` | 关闭抽屉 / 归档会话 |
| `▾ ▴` | `chevron-down` / `chevron-up` | 展开折叠 |
| `⟳ 同步版本` | `refresh-cw` | 设置抽屉 |
| `复制` | `copy` | 安装命令 |
| `删除 / 归档` | `trash` | 会话归档 |
| `📁 / 浏览` | `folder-open` | 工作区 |
| `📎` | `paperclip` | 附件 |
| `发送` | `send` | 输入框右侧（图标按钮，32×32，墨绿底） |
| `⚠️` | `circle-alert` | 配置不符 / 错误 |
| `✓` | `check` | 校验通过 / 已选定 |
| `👑` | `crown` | lead 角标 |
| `▶` | `chevron-right` | 展开子线程 |

**图标按钮必须有 `aria-label`**，纯图标不留文字的地方（如 ✕、⋯、⚙）尤其重要。

---

## 4. 尺寸与状态

| 场景 | size | 说明 |
| --- | --- | --- |
| 工具栏按钮 | 16 | 与 12px mono 文字并排 |
| 行内小图标 | 13–14 | 工具 chip、状态点旁 |
| 空态/大按钮 | 20 | 新建、浏览 |
| 描边 | 统一 1.75 | 细于 2 更接近 SwarmDeck 的发丝线 |

- 默认 `#2b302c`，次要 `#6b7280`，强调用品牌色
- 焦点态：`outline: 2px solid #0E9F6E; outline-offset: 2px`（现在键盘操作看不到焦点）

---

## 5. 实施顺序

| # | 任务 | 涉及文件 |
| --- | --- | --- |
| F5-1 | 装 `lucide-react` + `Icon` 封装 + 品牌色表 | 新增 `components/Icon.tsx` |
| F5-2 | harness 磁贴组件（A 方案 + 皇冠角标） | `HarnessRail`、`SettingsDrawer` |
| F5-3 | 替换 `HarnessRail` 的 10 处 emoji | 座位卡、菜单、空态 |
| F5-4 | 替换 `ChatPanel` 的 8 处（📎 发送 附件 chip 工具 chip） | 输入框、气泡 |
| F5-5 | 替换 `NewSessionModal` 7 处 + `App` 5 处 + `SettingsDrawer` 2 处 + `ApprovalInbox` 1 处 | 抽屉、弹窗 |
| F5-6 | 焦点环 + aria-label 补齐 | 全局 |

---

## 6. 验收

1. `grep -rn "⚙\|📎\|✕\|▾\|⋯\|👑\|🤖\|📁\|⚠️" apps/web/src` **零命中**（消息正文里的用户内容不算）
2. 座位卡在 20px 缩放下仍能区分 6 个 harness
3. 键盘 Tab 走一遍所有按钮，都能看到焦点环
4. 所有纯图标按钮在无障碍树里有名字

---

## 7. 一条纪律

**emoji 只允许出现在"内容"里（用户消息、Agent 输出），不允许出现在"界面 chrome"里。**
原因是 emoji 的渲染由系统字体决定：同一份代码在 macOS / Windows / Linux 上是三种长相，
而 chrome 需要的是稳定、可对齐、可配色的图形。
