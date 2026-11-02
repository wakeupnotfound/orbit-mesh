import type { TaskEnvelope } from "@orbit/protocol";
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

export function renderPrompt(task: TaskEnvelope, seat: SeatSpec): string {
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
      ? `\n4. 子 Agent 的回报是素材，不是结论。你必须：\n   - 核对它的结论与证据是否一致（数量、路径、报错都要看）\n   - 用你自己的话给出最终答复，禁止原样转贴\n   - 如果证据不足，明确指出缺什么，而不是直接采信`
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
3. 不要修改与本任务无关的文件。${leadReviewInstruction}`;
}
