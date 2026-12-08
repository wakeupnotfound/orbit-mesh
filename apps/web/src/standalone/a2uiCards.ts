import { A2UI_PROTOCOL_VERSION, BASIC_CATALOG_ID } from "@orbit/a2ui";

export type A2uiWireMessage = Record<string, unknown>;

export interface CardActionButtonSpec {
  id: string;
  label: string;
  eventName: string;
  variant?: "primary" | "borderless";
  context?: Record<string, unknown>;
}

interface BuildCardOptions {
  surfaceId: string;
  iconName: string;
  title: string;
  subtitle: string;
  bodyMarkdown: string;
  actions: CardActionButtonSpec[];
}

function buildStandardCardMessages(opts: BuildCardOptions): A2uiWireMessage[] {
  const components: Record<string, unknown>[] = [
    {
      id: "hdr_icon",
      component: "Icon",
      name: opts.iconName,
    },
    {
      id: "hdr_title",
      component: "Text",
      text: opts.title,
      variant: "body",
    },
    {
      id: "hdr_sub",
      component: "Text",
      text: opts.subtitle,
      variant: "caption",
    },
    {
      id: "hdr_titles",
      component: "Column",
      children: ["hdr_title", "hdr_sub"],
    },
    {
      id: "hdr_row",
      component: "Row",
      children: ["hdr_icon", "hdr_titles"],
      align: "center",
    },
    {
      id: "div_top",
      component: "Divider",
    },
    {
      id: "body_md",
      component: "Text",
      text: opts.bodyMarkdown,
      variant: "body",
    },
  ];

  const colChildren = ["hdr_row", "div_top", "body_md"];

  if (opts.actions.length > 0) {
    components.push({ id: "div_bottom", component: "Divider" });
    colChildren.push("div_bottom");

    const btnIds: string[] = [];
    for (const act of opts.actions) {
      const labelId = `${act.id}_label`;
      components.push({
        id: labelId,
        component: "Text",
        text: act.label,
      });
      components.push({
        id: act.id,
        component: "Button",
        child: labelId,
        variant: act.variant ?? "borderless",
        action: {
          event: {
            name: act.eventName,
            context: act.context ?? {},
          },
        },
      });
      btnIds.push(act.id);
    }

    components.push({
      id: "footer_actions",
      component: "Row",
      children: btnIds,
      justify: "end",
    });
    colChildren.push("footer_actions");
  }

  components.push({
    id: "col_main",
    component: "Column",
    children: colChildren,
  });

  components.push({
    id: "root",
    component: "Card",
    child: "col_main",
  });

  return [
    {
      version: A2UI_PROTOCOL_VERSION,
      createSurface: {
        surfaceId: opts.surfaceId,
        catalogId: BASIC_CATALOG_ID,
        components,
      },
    },
  ];
}

export function buildRagEvaluationCard(
  surfaceId: string,
  stateTag: "benchmarked" | "dry_run" = "benchmarked",
): A2uiWireMessage[] {
  const subtitle =
    stateTag === "benchmarked"
      ? "已完成文献梳理与本地消融实验基线对比"
      : "未执行实机跑分脚本，以下为基于论文指标的理论对比矩阵";

  const bodyMarkdown = [
    "| 检索策略 | Recall@5 | Faithfulness | 单次延迟 | 适用科研场景 |",
    "| --- | --- | --- | --- | --- |",
    "| Dense Baseline (BGE-M3) | 74.2% | 0.81 | 42 ms | 通用概念问答 |",
    "| Hybrid (BM25 + Dense) | 82.6% | 0.86 | 58 ms | 含公式/专有名词论文 |",
    "| Hybrid + CrossEncoder Rerank | **89.4%** | **0.92** | 135 ms | 严谨综述与引文核验 |",
    "",
    "**协作结论**：推荐在开题阶段采用 **Hybrid + Rerank** 两阶段架构，并开启段落级引用锚点校验，可将幻觉率降低约 38%。",
  ].join("\n");

  return buildStandardCardMessages({
    surfaceId,
    iconName: "search",
    title: "### RAG 论文综述与基线评估面板",
    subtitle,
    bodyMarkdown,
    actions: [
      {
        id: "btn_bib",
        label: "生成 BibTeX 引文核验清单",
        eventName: "generate_bib_checklist",
        variant: "borderless",
        context: { topic: "rag-eval", mode: stateTag },
      },
      {
        id: "btn_plan",
        label: "导出开题实验计划",
        eventName: "export_study_plan",
        variant: "primary",
        context: { track: "rag-eval", architecture: "hybrid-rerank" },
      },
    ],
  });
}

export function buildCodeReviewCard(
  surfaceId: string,
  applied = false,
): A2uiWireMessage[] {
  const statusBadge = applied ? "已生成补丁并完成静态复核" : "待应用 3 项关键优化";
  const bodyMarkdown = [
    `**检查目标**：\`train_loop.py\` 课程大作业训练管线（${statusBadge}）`,
    "",
    "1. **数据泄露风险（高优先级）**：`StandardScaler` 在划分 `train/val` 前拟合了全量特征，应改为仅在训练集 `fit_transform`。",
    "2. **梯度爆炸隐患（中优先级）**：缺少 `torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)`。",
    "3. **实验可复现性（建议补齐）**：未固定 `torch.manual_seed` 与 `DataLoader` worker seed，影响消融对比公平性。",
  ].join("\n");

  return buildStandardCardMessages({
    surfaceId,
    iconName: "settings",
    title: "### 课程项目 Code Review 诊断单",
    subtitle: "代码实验员-Codex 审查 + 文献速读-DSH 规范复核",
    bodyMarkdown,
    actions: [
      {
        id: "btn_ablation",
        label: "生成消融实验对照表",
        eventName: "generate_ablation_plan",
        variant: "borderless",
        context: { target: "train_loop" },
      },
      {
        id: "btn_patch",
        label: applied ? "再次验证修复补丁" : "生成一键修复 Diff",
        eventName: "apply_code_patches",
        variant: "primary",
        context: { target: "train_loop", applied },
      },
    ],
  });
}

export function buildExamSprintCard(
  surfaceId: string,
  checkedDay = 0,
): A2uiWireMessage[] {
  const day1Status = checkedDay >= 1 ? "已完成打卡" : "今日待学";
  const bodyMarkdown = [
    "| 阶段 | 核心考点 | 每日投入 | 当前状态 |",
    "| --- | --- | --- | --- |",
    `| Day 1-2 | 操作系统：进程调度、死锁与虚拟内存页表 | 2.5 小时 | **${day1Status}** |`,
    "| Day 3-4 | 计算机网络：TCP 拥塞控制、HTTP/3 与路由算法 | 2.5 小时 | 待解锁 |",
    "| Day 5-6 | 高频大题专练 + 错题本二刷 | 3.0 小时 | 待解锁 |",
    "| Day 7 | 全真模拟卷限时测试与公式速记 | 2.0 小时 | 待解锁 |",
  ].join("\n");

  return buildStandardCardMessages({
    surfaceId,
    iconName: "calendarToday",
    title: "### 7 天期末冲刺作战看板",
    subtitle: "操作系统 + 计算机网络 双科联动复习规划",
    bodyMarkdown,
    actions: [
      {
        id: "btn_quiz",
        label: "生成 Day 1 随堂自测题",
        eventName: "generate_mock_quiz",
        variant: "borderless",
        context: { subject: "os-net", day: 1 },
      },
      {
        id: "btn_checkin",
        label: checkedDay >= 1 ? "Day 1 已打卡 (生成 Day 2)" : "完成 Day 1 打卡",
        eventName: "checkin_day1",
        variant: "primary",
        context: { day: 1, alreadyChecked: checkedDay >= 1 },
      },
    ],
  });
}

export function buildActionFollowupCard(
  surfaceId: string,
  title: string,
  subtitle: string,
  summaryMd: string,
  actions: CardActionButtonSpec[],
  iconName = "info",
): A2uiWireMessage[] {
  return buildStandardCardMessages({
    surfaceId,
    iconName,
    title: title.startsWith("#") ? title : `### ${title}`,
    subtitle,
    bodyMarkdown: summaryMd,
    actions,
  });
}
