import type { TaskEnvelope } from "@orbit/protocol";
import { generateOrbitA2uiPromptSnippet } from "@orbit/a2ui/agent";
import type { SeatSpec } from "./types.js";

function formatContextValue(val: unknown): string {
  if (val === undefined || val === null) return "无";
  const str = typeof val === "object" ? JSON.stringify(val) : String(val);

  // P2-4: Sanitize against markdown header / section injection:
  // Indent subsequent lines and escape leading '#' so malicious context cannot inject top-level headers.
  return str
    .split("\n")
    .map((line, idx) => {
      const escaped = line.replace(/^(#+)/, "\\$1");
      return idx === 0 ? escaped : `  ${escaped}`;
    })
    .join("\n");
}

export function renderPrompt(
  task: TaskEnvelope,
  seat: SeatSpec,
  options?: { includeA2ui?: boolean },
): string {
  const constraints = task.constraints ?? {};
  const context = task.context ?? {};

  const cwd = constraints.cwd ?? seat.cwd;
  const repo = (context["repo"] as string) ?? "未指定";
  const branch = (context["branch"] as string) ?? "当前分支";

  // Context: filter out repo and branch, sort alphabetically
  const otherKeys = Object.keys(context)
    .filter((k) => k !== "repo" && k !== "branch")
    .sort();

  let contextSection = "无";
  if (otherKeys.length > 0) {
    const displayedKeys = otherKeys.slice(0, 20);
    const lines = displayedKeys.map(
      (k) => `- ${k}：${formatContextValue(context[k])}`
    );
    if (otherKeys.length > 20) {
      lines.push(`（其余 ${otherKeys.length - 20} 条已截断）`);
    }
    contextSection = lines.join("\n");
  }

  // Constraints
  const deadlineMin = constraints.deadlineMs
    ? Math.round(constraints.deadlineMs / 60000)
    : 15;
  const allowedTools =
    constraints.allowedTools && constraints.allowedTools.length > 0
      ? constraints.allowedTools.join(", ")
      : "不限";
  const forbid = (constraints as { forbid?: string }).forbid ?? "无";

  const leadReviewInstruction =
    seat.role === "lead"
      ? `\n4. 你的角色是群聊 Leader，核心职责为架构设计、任务规划与最终验收：\n   - 收到需要落地执行的复杂任务时，先完成分析、方案设计与任务拆解；若上下文 availableWorkers 或 mesh.list_agents 显示有可用 Worker，优先通过 mesh.delegate 将具体编码、排查、统计、测试等执行工作分派给合适 Worker（goal 必须自包含，写清范围、约束与验收标准）；纯问答、纯方案讨论或暂无可用 Worker 时由你直接完成。\n5. 子 Agent 的回报是素材，不是结论。你必须：\n   - 核对它的结论与证据是否一致（数量、路径、报错都要看）\n   - 用你自己的话给出最终答复，禁止原样转贴\n   - 如果证据不足或未达验收标准，明确指出缺什么，决定打回修正或亲自兜底\n6. 兜底接管规范：若 Worker 执行失败、超时、返回 blocked/failed/partial 或产出不达标，可给出明确修正意见重派或改派其他可用 Worker（同一子目标最多重派 1-2 次）；若下属连续失败、反复无法完成、已无合适可用 Worker、或 mesh.delegate 返回 suggestLeaderTakeover: true，禁止继续死循环委派，必须由你（Leader）亲自接管并直接完成该任务，完成自验后再向用户交付，并简明说明接管原因。`
      : "";

  const a2uiSection = options?.includeA2ui
    ? `\n\n${generateOrbitA2uiPromptSnippet({
        canCallRenderTool: Boolean(seat.mcpServers && seat.mcpServers.length > 0),
      })}`
    : "";

  return `# 任务
${task.goal}

# 环境
- 工作目录：${cwd}
- 仓库：${repo}
- 分支：${branch}

# 上下文
${contextSection}

# 约束
- 时间预算：${deadlineMin} 分钟
- 允许的工具：${allowedTools}
- 不要做：${forbid}

# 交付要求
1. 完成后，最后一条消息必须包含一个 report 代码块，内容为 JSON：
   {"status":"done|partial|blocked|failed","summary":"3 行以内",
    "evidence":["命令输出摘要或文件路径"],"artifacts":[{"path":"...","kind":"..."}],
    "openQuestions":[],"nextSuggestions":[]}
2. 不要等待额外确认；必须由人决策时用 status="blocked" 并说明原因。
3. 不要修改与本任务无关的文件。${leadReviewInstruction}${a2uiSection}`;
}
