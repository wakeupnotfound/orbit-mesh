import type { AgentReport, SeatView } from "@orbit/protocol";
import {
  buildActionFollowupCard,
  buildCodeReviewCard,
  buildExamSprintCard,
  buildRagEvaluationCard,
  type A2uiWireMessage,
} from "./a2uiCards.js";

export const STUDYHACK_WORKSPACES = [
  {
    path: "~/StudyHack/rag-survey",
    label: "科研综述 · RAG 评估",
    hint: "文献检索对比、开题实验设计与引文核验",
  },
  {
    path: "~/StudyHack/ml-course-project",
    label: "课程大作业 · ML 训练管线",
    hint: "多模型 Code Review、数据泄露排查与消融实验",
  },
  {
    path: "~/StudyHack/exam-sprint",
    label: "期末冲刺 · 408 核心课",
    hint: "操作系统 / 计网 7 天刷题打卡与自测题生成",
  },
  {
    path: "~/StudyHack/thesis-draft",
    label: "毕业论文 · 实验与排版",
    hint: "图表复核、LaTeX 结构检查与答辩提纲生成",
  },
];

export const DEFAULT_STUDYHACK_SEATS: SeatView[] = [
  {
    seatId: "agent://claude-code/lead",
    harness: "claude-code",
    role: "lead",
    label: "科研导师-Lead",
    model: "claude-sonnet-4",
    status: "idle",
    cwd: "~/StudyHack/rag-survey",
    contextUsed: 18_400,
    contextSize: 200_000,
    reportsUsage: true,
  },
  {
    seatId: "agent://codex/worker-1",
    harness: "codex",
    role: "worker",
    label: "代码实验员-Codex",
    model: "codex-mini",
    status: "idle",
    cwd: "~/StudyHack/rag-survey",
    contextUsed: 12_200,
    contextSize: 128_000,
    reportsUsage: true,
  },
  {
    seatId: "agent://dsh/worker-1",
    harness: "dsh",
    role: "worker",
    label: "文献速读-DSH",
    model: "deepseek-chat",
    status: "idle",
    cwd: "~/StudyHack/rag-survey",
    contextUsed: 9_600,
    contextSize: 128_000,
    reportsUsage: true,
  },
];

export interface StarterScenarioSpec {
  id: "rag_survey" | "code_review" | "exam_sprint";
  tag: string;
  title: string;
  description: string;
  prompt: string;
}

export const STUDYHACK_STARTER_SCENARIOS: StarterScenarioSpec[] = [
  {
    id: "rag_survey",
    tag: "主从委派 + 审批流",
    title: "科研文献综述与基线实验",
    description: "科研导师拆解任务给文献速读与代码实验员，触发脚本审批并输出对比看板。",
    prompt: "帮我调研近两年 RAG 检索增强生成的关键改进方向，对比不同检索策略，并生成可交互的开题实验基线评估面板。",
  },
  {
    id: "code_review",
    tag: "@多成员协同",
    title: "课程大作业 Code Review",
    description: "同时点名 Codex 与 DSH 排查训练代码数据泄露与梯度隐患，交付修复卡片。",
    prompt: "@代码实验员-Codex @文献速读-DSH 请协同审查我的机器学习课程大作业 train_loop.py，排查数据泄露与可复现性问题，并输出诊断卡片。",
  },
  {
    id: "exam_sprint",
    tag: "A2UI 交互打卡",
    title: "7 天期末冲刺与自测",
    description: "制定操作系统与计算机网络 7 天冲刺计划，可直接在卡片内点击打卡和出题。",
    prompt: "帮我制定一份操作系统与计算机网络 7 天期末冲刺计划，并生成带打卡与随堂自测按钮的交互看板。",
  },
];

export interface ScenarioWorkerStep {
  seatId: string;
  goal: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  toolOutput: Record<string, unknown>;
  replyChunks: string[];
  report?: AgentReport;
  requiresApproval?: {
    title: string;
    detail: string;
  };
}

export interface ScenarioExecutionPlan {
  scenarioId: string;
  leadIntroChunks: string[];
  workerSteps: ScenarioWorkerStep[];
  buildLeadSummary: (approved: boolean) => {
    chunks: string[];
    surfaceId: string;
    surfaceTitle: string;
    messages: A2uiWireMessage[];
    report: AgentReport;
  };
}

export function buildScenarioPlan(
  text: string,
  seats: SeatView[],
  explicitMentions?: string[],
): ScenarioExecutionPlan {
  const cleanLower = text
    .replace(/@[^\s@,:;，。：；)）\]】]+/g, " ")
    .toLowerCase();
  const lead = seats.find((s) => s.role === "lead" && !s.disabled) ?? seats[0]!;
  const codex =
    seats.find((s) => s.harness === "codex" && !s.disabled) ??
    seats.find((s) => s.seatId !== lead?.seatId && !s.disabled) ??
    lead;
  const dsh =
    seats.find((s) => s.harness === "dsh" && !s.disabled) ??
    seats.find(
      (s) => s.seatId !== lead?.seatId && s.seatId !== codex?.seatId && !s.disabled,
    ) ??
    codex;

  // Case 1: Coursework Code Review
  if (
    cleanLower.includes("code review") ||
    cleanLower.includes("审查") ||
    cleanLower.includes("train_loop") ||
    cleanLower.includes("大作业") ||
    cleanLower.includes("数据泄露") ||
    cleanLower.includes("重构")
  ) {
    const surfaceId = `code-review-${Date.now()}`;
    return {
      scenarioId: "code_review",
      leadIntroChunks: [
        "已启动双视角代码评审：由 **代码实验员-Codex** 检查训练管线工程缺陷，**文献速读-DSH** 对照顶会实验可复现规范核验。",
      ],
      workerSteps: [
        {
          seatId: codex.seatId,
          goal: "静态扫描 train_loop.py 的数据预处理、梯度裁剪与随机种子设置",
          toolName: "code.static_audit",
          toolInput: { file: "src/train_loop.py", checks: ["data_leakage", "grad_clip", "determinism"] },
          toolOutput: { issuesFound: 3, severityHigh: 1, linesFlagged: [42, 118, 17] },
          replyChunks: [
            "静态审计发现 **3 处影响成绩与实验结论的问题**：\n",
            "1. 第 42 行：`StandardScaler().fit_transform(X)` 发生在 `train_test_split` 之前，存在验证集分布泄露；\n",
            "2. 第 118 行：`loss.backward()` 后直接 `optimizer.step()`，缺少梯度范数裁剪；\n",
            "3. 第 17 行：仅设置了 `random.seed`，未同步固定 `torch.manual_seed` 与 `cudnn.deterministic`。",
          ],
          report: {
            status: "partial",
            summary: "定位 train_loop.py 中 1 处高危数据泄露及 2 处稳定性/复现性隐患",
            evidence: ["src/train_loop.py:L42 fit_transform 先于 split", "src/train_loop.py:L118 无 clip_grad_norm_"],
            artifacts: [],
            confidence: "high",
          },
        },
        {
          seatId: dsh.seatId,
          goal: "核对课程实验报告可复现性清单与消融对照规范",
          toolName: "rubric.verify_reproducibility",
          toolInput: { rubric: "ML-Course-NeurIPS-Checklist" },
          toolOutput: { missingItems: ["3-seed variance", "ablation without scaler leak"] },
          replyChunks: [
            "对照课程实验报告评分细则，建议补充 **3 组随机种子均值 +/- 标准差**，并在修复数据泄露后重跑基线对照。",
          ],
        },
      ],
      buildLeadSummary: () => ({
        chunks: [
          "双视角审查已完成，我已将修复优先级整合为交互式 **Code Review 诊断单**，点击卡片上的「生成一键修复 Diff」即可直接输出可复制补丁：",
        ],
        surfaceId,
        surfaceTitle: "课程项目 Code Review 诊断单",
        messages: buildCodeReviewCard(surfaceId, false),
        report: {
          status: "done",
          summary: "完成训练代码双视角审查，输出 3 项关键修复建议与交互卡片",
          evidence: ["静态扫描定位 3 处隐患", "对照 ML 实验可复现清单核验"],
          artifacts: [{ path: "surface:" + surfaceId, kind: "a2ui" }],
          confidence: "high",
        },
      }),
    };
  }

  // Case 2: 7-Day Exam Sprint
  if (
    cleanLower.includes("期末") ||
    cleanLower.includes("冲刺") ||
    cleanLower.includes("操作系统") ||
    cleanLower.includes("计网") ||
    cleanLower.includes("复习") ||
    cleanLower.includes("打卡") ||
    cleanLower.includes("408")
  ) {
    const surfaceId = `exam-sprint-${Date.now()}`;
    return {
      scenarioId: "exam_sprint",
      leadIntroChunks: [
        "收到期末冲刺规划请求！我来协调 **文献速读-DSH** 梳理操作系统与计网高频考点，再一起生成可交互打卡看板。",
      ],
      workerSteps: [
        {
          seatId: dsh.seatId,
          goal: "提炼操作系统与计算机网络近 5 年高频大题考点权重",
          toolName: "syllabus.extract_hotspots",
          toolInput: { subjects: ["Operating Systems", "Computer Networks"], days: 7 },
          toolOutput: { highWeightTopics: ["Page Replacement & TLB", "Banker Algorithm", "TCP Reno/CUBIC"] },
          replyChunks: [
            "已按分值权重排好序：前 4 天主攻 **PV 同步/死锁/三级页表计算** 与 **TCP 拥塞窗口演进/子网划分**，后 3 天集中刷综合应用题。",
          ],
        },
      ],
      buildLeadSummary: () => ({
        chunks: [
          "已为你生成 **7 天期末冲刺作战看板**！你可以直接在下方卡片点击「完成 Day 1 打卡」或「生成 Day 1 随堂自测题」与 Agent 团队实时互动：",
        ],
        surfaceId,
        surfaceTitle: "7 天期末冲刺作战看板",
        messages: buildExamSprintCard(surfaceId, 0),
        report: {
          status: "done",
          summary: "生成 7 天操作系统 + 计网冲刺计划与可交互打卡/出题面板",
          evidence: ["覆盖 OS + CN 高频大题模块", "支持卡片内按钮实时触发自测与打卡"],
          artifacts: [{ path: "surface:" + surfaceId, kind: "a2ui" }],
          confidence: "high",
        },
      }),
    };
  }

  // Case 3: RAG Survey & Benchmark
  if (
    cleanLower.includes("rag") ||
    cleanLower.includes("文献") ||
    cleanLower.includes("综述") ||
    cleanLower.includes("开题") ||
    cleanLower.includes("检索")
  ) {
    const surfaceId = `rag-eval-${Date.now()}`;
    return {
      scenarioId: "rag_survey",
      leadIntroChunks: [
        "收到科研调研需求。我将把任务拆解为两路并行推进：\n",
        `- 委派 **${dsh.label || "文献速读-DSH"}** 提炼近两年 RAG 检索策略演进脉络；\n`,
        `- 委派 **${codex.label || "代码实验员-Codex"}** 准备基线评测与延迟对比实验。`,
      ],
      workerSteps: [
        {
          seatId: dsh.seatId,
          goal: "提炼 RAG 检索策略（Dense / Hybrid / Rerank）核心文献结论与指标",
          toolName: "literature.scan",
          toolInput: { query: "Hybrid RAG CrossEncoder Rerank faithfulness 2024-2026", limit: 12 },
          toolOutput: { papersMatched: 12, keyFindings: 3, citationIntegrity: "verified" },
          replyChunks: [
            "已完成 12 篇近两年 RAG 高引论文结构化提炼：\n",
            "1. **Dense Baseline** 在跨领域长尾专有名词上召回偏弱；\n",
            "2. **BM25 + Dense 混合检索** 显著补足公式与术语精确匹配；\n",
            "3. **CrossEncoder 二阶段重排** 是当前将 Faithfulness 稳定提升至 0.90+ 的最高性价比方案。",
          ],
          report: {
            status: "done",
            summary: "完成 12 篇 RAG 核心文献指标提炼，明确 Hybrid + Rerank 为最优基线",
            evidence: ["ACL/EMNLP 2024-2026 检索增强论文集 (12 篇)", "引文段落锚点置信度 0.94"],
            artifacts: [{ path: "notes/rag_literature_matrix.md", kind: "markdown" }],
            confidence: "high",
          },
        },
        {
          seatId: codex.seatId,
          goal: "运行 RAG 三组检索策略本地基线跑分并采集 Recall@5 与延迟数据",
          toolName: "workspace.run_benchmark",
          toolInput: { script: "scripts/eval_rag_baselines.py", dataset: "scifact-mini", topK: 5 },
          toolOutput: {
            recallAt5: { dense: 0.742, hybrid: 0.826, hybridRerank: 0.894 },
            latencyMs: { dense: 42, hybrid: 58, hybridRerank: 135 },
          },
          requiresApproval: {
            title: "确认执行本地评测脚本 scripts/eval_rag_baselines.py",
            detail: "代码实验员-Codex 申请在沙箱工作区 ~/StudyHack/rag-survey 运行只读基线评测（预计消耗 12 秒，不修改源码）。",
          },
          replyChunks: [
            "沙箱基线评测执行完毕，三组策略实测对比如下：\n",
            "- `Dense (BGE-M3)`: Recall@5 = **74.2%**, P50 = 42 ms\n",
            "- `Hybrid (BM25+Dense)`: Recall@5 = **82.6%**, P50 = 58 ms\n",
            "- `Hybrid + Rerank`: Recall@5 = **89.4%**, P50 = 135 ms",
          ],
          report: {
            status: "done",
            summary: "完成 3 组 RAG 检索管线基线跑分，Hybrid + Rerank 召回率提升 +15.2%",
            evidence: ["eval_rag_baselines.py --dataset scifact-mini", "Recall@5: 89.4% / Faithfulness: 0.92"],
            artifacts: [{ path: "reports/rag_benchmark.json", kind: "json" }],
            confidence: "high",
          },
        },
      ],
      buildLeadSummary: (approved) => ({
        chunks: [
          approved
            ? "已汇总 **文献速读-DSH** 的论文综述与 **代码实验员-Codex** 的实测跑分，为你生成了可交互的 **RAG 评估看板**（点击下方按钮可继续生成 BibTeX 核验清单或导出实验计划）："
            : "你选择了跳过实机跑分脚本，我已结合 **文献速读-DSH** 的论文调研结论为你整理理论对比矩阵，可随时点击下方按钮生成开题计划：",
        ],
        surfaceId,
        surfaceTitle: "RAG 论文综述与基线评估面板",
        messages: buildRagEvaluationCard(surfaceId, approved ? "benchmarked" : "dry_run"),
        report: {
          status: "done",
          summary: approved
            ? "完成文献综述与实测基线聚合，输出交互式 RAG 评估卡片"
            : "完成文献综述理论聚合（已按审批策略跳过本地跑分）",
          evidence: [
            "文献速读-DSH: 12 篇高引论文策略矩阵",
            approved ? "代码实验员-Codex: scifact-mini 实测基准" : "审批拒绝后自动降级为理论对比模式",
          ],
          artifacts: [{ path: "surface:" + surfaceId, kind: "a2ui" }],
          nextSuggestions: ["点击卡片按钮生成 BibTeX 引文核验清单", "导出 4 周开题实验时间表"],
          confidence: "high",
        },
      }),
    };
  }

  // Generic / Custom StudyHack Fallback (handles any user prompt & @mentions cleanly)
  const mentionedSeats =
    explicitMentions && explicitMentions.length > 0
      ? seats.filter((s) => explicitMentions.includes(s.seatId) && !s.disabled)
      : [];

  const targetWorkers =
    mentionedSeats.length > 0
      ? mentionedSeats
      : [dsh, codex].filter((s, idx, arr) => s && arr.findIndex((x) => x.seatId === s.seatId) === idx);

  const surfaceId = `study-card-${Date.now()}`;
  const trimmedGoal = text.trim().slice(0, 80);

  return {
    scenarioId: "custom_studyhack",
    leadIntroChunks:
      mentionedSeats.length > 0
        ? []
        : [
            `已收到你的问题：「${trimmedGoal}${text.trim().length > 80 ? "..." : ""}」。\n`,
            `我来统筹拆解任务，由 **${targetWorkers.map((w) => w.label || w.seatId).join("** 与 **")}** 协同分析并返回结构化结果。`,
          ],
    workerSteps: targetWorkers.map((w) => ({
      seatId: w.seatId,
      goal: `围绕「${trimmedGoal}」提供${w.harness === "codex" ? "工程实现与验证思路" : "方法梳理与要点提炼"}`,
      toolName: w.harness === "codex" ? "study.design_experiment" : "study.analyze_concepts",
      toolInput: { topic: trimmedGoal, mode: "studyhack-sandbox" },
      toolOutput: { ok: true, structuredPoints: 3 },
      replyChunks:
        w.harness === "codex"
          ? [
              `从工程落地与代码验证角度看，建议把「${trimmedGoal}」拆成最小可复现验证脚本（输入样例 -> 核心处理 -> 断言指标），避免直接在大工程里盲改。`,
            ]
          : [
              `从理论框架与学习路径看，围绕「${trimmedGoal}」最关键的是先对齐核心概念边界，再用对比表格梳理不同做法的适用条件与取舍。`,
            ],
    })),
    buildLeadSummary: () => ({
      chunks: [
        "团队协作分析已完成！我将核心行动项整理为下方 **A2UI 行动卡片**，你可以继续点击按钮让指定成员展开细化（或在右上角「设置」填入你自己的 API Key 开启实时大模型对话）：",
      ],
      surfaceId,
      surfaceTitle: "StudyHack 协作任务卡片",
      messages: buildActionFollowupCard(
        surfaceId,
        "StudyHack 协作任务推进卡",
        `围绕「${trimmedGoal}」的多 Agent 协同结论`,
        [
          `1. **概念与边界梳理**（${dsh.label || "文献速读-DSH"}）：先用 3 条核心问题明确问题定义与输入输出约束。`,
          `2. **最小实验验证**（${codex.label || "代码实验员-Codex"}）：编写 30 行以内的基线脚本跑通端到端链路并记录指标。`,
          "3. **真实大模型接入提示**：当前运行于**免登录浏览器隔离沙箱**；如需让席位调用真实 LLM，点击右上角设置填入百炼 / DeepSeek / OpenAI Key 即可。",
        ].join("\n"),
        [
          {
            id: "btn_deep_code",
            label: "请 Codex 给出可执行代码模板",
            eventName: "followup_code_template",
            variant: "borderless",
            context: { topic: trimmedGoal },
          },
          {
            id: "btn_deep_plan",
            label: "细化为三步学习清单",
            eventName: "followup_three_step_plan",
            variant: "primary",
            context: { topic: trimmedGoal },
          },
        ],
        "info",
      ),
      report: {
        status: "done",
        summary: `完成关于「${trimmedGoal}」的多席位协同分析`,
        evidence: targetWorkers.map((w) => `${w.label || w.seatId}: 已交付分项建议`),
        artifacts: [{ path: "surface:" + surfaceId, kind: "a2ui" }],
        confidence: "high",
      },
    }),
  };
}
