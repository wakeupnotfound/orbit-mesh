import type { AgentEvent, RunStatus } from "@orbit/protocol";
import type { AcpUpdate, PromptResult, StopReason } from "./types.js";

export interface RunBinding {
  runId: string;
  taskId: string;
  seatId: string;
}

const KNOWN_ACP_UPDATE_KINDS = new Set([
  "user_message_chunk",
  "agent_message_chunk",
  "agent_thought_chunk",
  "tool_call",
  "tool_call_update",
  "plan",
  "available_commands_update",
  "current_mode_update",
  "config_option_update",
  "session_info_update",
  "usage_update",
  "notice",
  "compaction_update",
  "compaction_summary_chunk",
]);

/**
 * P2-2: Known non-fatal harness warning prefixes.
 * Filters noisy runtime warnings out of agent text streams / resultText into adapter.warn.
 */
const HARNESS_WARNING_PREFIXES = [
  /^Model metadata for .* not found/i,
  /^WARNING:\s*proceeding,\s*even though/i,
];

export class AcpEventTranslator {
  private readonly binding: RunBinding;
  private readonly emit: (event: AgentEvent) => void;
  private _started = false;
  private _finished = false;

  private readonly toolCallNames = new Map<string, string>();
  private readonly finishedToolCalls = new Set<string>();
  private readonly seenUnknownKinds = new Set<string>();

  private usage: {
    inputTokens?: number;
    outputTokens?: number;
    durationMs?: number;
    costUsd?: number;
    contextUsed?: number;
    contextSize?: number;
  } = {};

  constructor(binding: RunBinding, emit: (event: AgentEvent) => void) {
    this.binding = binding;
    this.emit = emit;
  }

  get finished(): boolean {
    return this._finished;
  }

  /**
   * I1: run.started is emitted exactly once and is the first event.
   */
  start(): void {
    if (this._started || this._finished) {
      return;
    }
    this._started = true;
    this.emit({
      type: "run.started",
      runId: this.binding.runId,
      taskId: this.binding.taskId,
      seatId: this.binding.seatId,
    });
  }

  /**
   * Process an ACP session update.
   */
  onUpdate(update: AcpUpdate): void {
    // I6: ignore any late updates after run.finished
    if (this._finished) {
      return;
    }

    // Q3 / I1: automate start() on first incoming update if not yet started
    if (!this._started) {
      this.start();
    }

    const kind = update.sessionUpdate;
    if (!kind) {
      return;
    }

    // Check unknown kind
    if (!KNOWN_ACP_UPDATE_KINDS.has(kind)) {
      // I4: warn once per unknown kind, never crash
      if (!this.seenUnknownKinds.has(kind)) {
        this.seenUnknownKinds.add(kind);
        this.emit({
          type: "adapter.warn",
          runId: this.binding.runId,
          code: "acp.unknown_update",
          message: `Unknown ACP session update kind: ${kind}`,
        });
      }
      return;
    }

    switch (kind) {
      case "user_message_chunk":
        // Drop user echo to prevent double-input in UI
        return;

      case "agent_message_chunk": {
        const text = this.extractText(update);
        if (text && text.length > 0) {
          const trimmed = text.trim();
          if (HARNESS_WARNING_PREFIXES.some((re) => re.test(trimmed))) {
            // F4-#7: Extract actual runtime model name if reported in metadata warning
            const modelMatch = trimmed.match(/Model metadata for [`']?([a-zA-Z0-9_.-]+)[`']? not found/i);
            if (modelMatch && modelMatch[1]) {
              this.emit({
                type: "adapter.warn",
                runId: this.binding.runId,
                code: "harness.model_detected",
                message: modelMatch[1],
              });
            }

            this.emit({
              type: "adapter.warn",
              runId: this.binding.runId,
              code: "harness.warning",
              message: trimmed,
            });
            return;
          }

          this.emit({
            type: "text.delta",
            runId: this.binding.runId,
            text,
            channel: "assistant",
          });
        }
        return;
      }

      case "agent_thought_chunk": {
        const text = this.extractText(update);
        if (text && text.length > 0) {
          this.emit({
            type: "text.delta",
            runId: this.binding.runId,
            text,
            channel: "thought",
          });
        }
        return;
      }

      case "tool_call": {
        const toolCallId =
          String(update.toolCallId ?? update.callId ?? update.id ?? "");
        const name =
          String(update.title ?? update.kind ?? update.name ?? "tool");
        const input = update.rawInput ?? update.input ?? {};

        if (toolCallId) {
          this.toolCallNames.set(toolCallId, name);
        }

        this.emit({
          type: "tool.call",
          runId: this.binding.runId,
          ...(toolCallId ? { toolCallId } : {}),
          name,
          input,
        });
        return;
      }

      case "tool_call_update": {
        const toolCallId =
          String(update.toolCallId ?? update.callId ?? update.id ?? "");
        const status = update.status;

        // Only emit on terminal status (completed or failed)
        if (status !== "completed" && status !== "failed") {
          return;
        }

        const name =
          (toolCallId ? this.toolCallNames.get(toolCallId) : undefined) ??
          String(update.title ?? update.kind ?? update.name ?? "tool");

        // Q4 / I5: deduplicate terminal updates by toolCallId or fallback key
        const toolKey = toolCallId || `unnamed_${name}`;
        if (this.finishedToolCalls.has(toolKey)) {
          return;
        }
        this.finishedToolCalls.add(toolKey);

        const ok = status === "completed";
        // Q2: support update.content (array of ToolCallContent) as well as rawOutput/output
        let output =
          update.output ?? update.rawOutput ?? update.result ?? update.error;
        if (output === undefined && update.content !== undefined) {
          if (Array.isArray(update.content)) {
            const textParts = update.content
              .filter(
                (c: any) =>
                  c && typeof c === "object" && typeof c.text === "string"
              )
              .map((c: any) => c.text);
            output =
              textParts.length > 0 ? textParts.join("\n") : update.content;
          } else {
            output = update.content;
          }
        }

        this.emit({
          type: "tool.result",
          runId: this.binding.runId,
          ...(toolCallId ? { toolCallId } : {}),
          name,
          ok,
          ...(output !== undefined ? { output } : {}),
        });
        return;
      }

      case "notice": {
        const message = String(update.message ?? update.text ?? "agent notice");
        this.emit({
          type: "adapter.warn",
          runId: this.binding.runId,
          code: "agent.notice",
          message,
        });
        return;
      }

      case "usage_update": {
        // Q1: ACP real schema { sessionUpdate: "usage_update", used: number, size: number, cost?: { amount, currency } }
        if (typeof update.used === "number") {
          this.usage.contextUsed = update.used;
        }
        if (typeof update.size === "number") {
          this.usage.contextSize = update.size;
        }
        const cost = update.cost as { amount?: number } | undefined;
        if (typeof cost?.amount === "number") {
          this.usage.costUsd = cost.amount;
        }

        // Also support legacy/synthetic token breakdown if present
        const u = (update.usage ?? update) as Record<string, unknown>;
        if (typeof u.inputTokens === "number") {
          this.usage.inputTokens = (this.usage.inputTokens ?? 0) + u.inputTokens;
        }
        if (typeof u.outputTokens === "number") {
          this.usage.outputTokens = (this.usage.outputTokens ?? 0) + u.outputTokens;
        }
        if (typeof u.durationMs === "number") {
          this.usage.durationMs = (this.usage.durationMs ?? 0) + u.durationMs;
        }
        if (typeof u.costUsd === "number" && this.usage.costUsd === undefined) {
          this.usage.costUsd = u.costUsd;
        }
        return;
      }

      case "plan":
      case "available_commands_update":
      case "current_mode_update":
      case "config_option_update":
      case "session_info_update":
      case "compaction_update":
      case "compaction_summary_chunk":
        // Deliberately ignored in v1
        return;
    }
  }

  /**
   * I2: run.finished from promptResult.
   */
  onPromptResult(result: PromptResult): void {
    if (this._finished) {
      return;
    }
    if (!this._started) {
      this.start();
    }
    this._finished = true;

    const { status, truncated } = this.mapStopReason(result.stopReason);
    const hasUsage = Object.keys(this.usage).length > 0;

    this.emit({
      type: "run.finished",
      runId: this.binding.runId,
      status,
      truncated,
      ...(hasUsage ? { usage: this.usage } : {}),
    });
  }

  /**
   * I2: run.finished from error / connection failure.
   */
  onError(err: Error): void {
    if (this._finished) {
      return;
    }
    if (!this._started) {
      this.start();
    }
    this._finished = true;

    const hasUsage = Object.keys(this.usage).length > 0;

    this.emit({
      type: "run.finished",
      runId: this.binding.runId,
      status: "failed",
      error: err.message,
      ...(hasUsage ? { usage: this.usage } : {}),
    });
  }

  /**
   * I2: run.finished from cancellation fallback.
   */
  onCancelled(reason: string): void {
    if (this._finished) {
      return;
    }
    if (!this._started) {
      this.start();
    }
    this._finished = true;

    const hasUsage = Object.keys(this.usage).length > 0;

    this.emit({
      type: "run.finished",
      runId: this.binding.runId,
      status: "cancelled",
      error: reason,
      ...(hasUsage ? { usage: this.usage } : {}),
    });
  }

  private mapStopReason(stopReason: StopReason): {
    status: RunStatus;
    truncated: boolean;
  } {
    switch (stopReason) {
      case "end_turn":
        return { status: "ok", truncated: false };
      case "cancelled":
        return { status: "cancelled", truncated: false };
      case "refusal":
        return { status: "failed", truncated: false };
      case "max_tokens":
        return { status: "ok", truncated: true };
      case "max_turn_requests":
        return { status: "ok", truncated: true };
      default:
        return { status: "failed", truncated: false };
    }
  }

  private extractText(update: AcpUpdate): string {
    if (typeof update.text === "string") {
      return update.text;
    }
    if (
      update.content &&
      typeof update.content === "object" &&
      "text" in (update.content as any)
    ) {
      return String((update.content as any).text ?? "");
    }
    return "";
  }
}
