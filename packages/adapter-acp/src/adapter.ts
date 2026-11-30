import path from "node:path";
import fs from "node:fs";
import {
  redactSensitiveText,
  type AgentEvent,
  type HarnessKind,
  type RunStatus,
  type SeatStatus,
  type TaskEnvelope,
} from "@orbit/protocol";

interface TokenSample {
  input: number;
  output: number;
  cacheRead: number;
  cacheCreate: number;
}

function findFileEndingWith(rootDir: string, suffix: string, maxDepth = 4): string | undefined {
  if (maxDepth < 0 || !fs.existsSync(rootDir)) return undefined;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return undefined;
  }
  for (const entry of entries) {
    const full = path.join(rootDir, entry.name);
    if (entry.isFile() && entry.name.endsWith(suffix)) {
      return full;
    }
    if (entry.isDirectory() && maxDepth > 0) {
      const hit = findFileEndingWith(full, suffix, maxDepth - 1);
      if (hit) return hit;
    }
  }
  return undefined;
}

function estimateContextWindow(model?: string): number {
  const m = (model || "").toLowerCase();
  if (m.includes("gemini")) return 1_000_000;
  if (m.includes("deepseek")) return 128_000;
  if (m.includes("gpt-5")) return 256_000;
  if (m.includes("gpt-4") || m.includes("o1") || m.includes("o3") || m.includes("codex")) {
    return 128_000;
  }
  return 200_000;
}

const ALL_HARNESS_ENV_KEYS = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "DEEPSEEK_API_KEY",
  "DEEPSEEK_BASE_URL",
  "OPENAI_API_KEY",
  "OPENAI_BASE_URL",
  "GEMINI_API_KEY",
  "ORBIT_TOKEN",
  "ORBIT_DAEMON_TOKEN",
] as const;

const OWNED_ENV_KEYS: Record<string, ReadonlySet<string>> = {
  "claude-code": new Set(["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL"]),
  codex: new Set(["OPENAI_API_KEY", "OPENAI_BASE_URL", "GEMINI_API_KEY"]),
  dsh: new Set(["DEEPSEEK_API_KEY", "DEEPSEEK_BASE_URL"]),
};

function buildIsolatedAcpEnv(
  kind: HarnessKind | "acp",
  profileEnv?: Record<string, string>,
  specEnv?: Record<string, string>,
  model?: string
): Record<string, string | undefined> {
  const isolated: Record<string, string | undefined> = {};
  const owned = OWNED_ENV_KEYS[kind] ?? new Set<string>();
  for (const key of ALL_HARNESS_ENV_KEYS) {
    if (!owned.has(key)) {
      isolated[key] = undefined;
    }
  }
  const merged = {
    ...profileEnv,
    ...specEnv,
  };
  const claudeDefaults: Record<string, string> =
    kind === "claude-code"
      ? {
          // Cap SDK silent exponential-backoff retry loops (default 10 retries = ~6.5 min black hole)
          // so upstream 429/5xx failures surface to the user promptly.
          CLAUDE_CODE_MAX_RETRIES: merged.CLAUDE_CODE_MAX_RETRIES || "2",
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:
            merged.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC || "1",
          ...(model
            ? {
                ANTHROPIC_MODEL: model,
                ANTHROPIC_DEFAULT_MODEL: model,
                // Keep internal helper calls on the configured model so custom proxies don't
                // fail/stall on hardcoded claude-haiku-4-5-* quotas.
                ANTHROPIC_SMALL_FAST_MODEL: merged.ANTHROPIC_SMALL_FAST_MODEL || model,
                ANTHROPIC_DEFAULT_HAIKU_MODEL:
                  merged.ANTHROPIC_DEFAULT_HAIKU_MODEL || model,
              }
            : {}),
        }
      : {};
  return {
    ...isolated,
    ...merged,
    ...claudeDefaults,
  };
}

function readClaudeSessionUsageMap(
  claudeConfigDir: string | undefined,
  sessionId: string
): { map: Map<string, TokenSample>; lastTurnContext?: number } {
  const map = new Map<string, TokenSample>();
  let lastTurnContext: number | undefined;
  if (!claudeConfigDir || !sessionId) return { map };
  const projectsDir = path.join(claudeConfigDir, "projects");
  const filePath = findFileEndingWith(projectsDir, `${sessionId}.jsonl`, 2);
  if (!filePath) return { map };
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    for (const line of raw.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let parsed: any;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        continue;
      }
      const msg = parsed?.message;
      const u = msg?.usage;
      if (!msg?.id || !u || typeof u !== "object") continue;
      const sample: TokenSample = {
        input: Number(u.input_tokens ?? 0) || 0,
        output: Number(u.output_tokens ?? 0) || 0,
        cacheRead: Number(u.cache_read_input_tokens ?? 0) || 0,
        cacheCreate: Number(u.cache_creation_input_tokens ?? 0) || 0,
      };
      map.set(String(msg.id), sample);
      const turnCtx = sample.input + sample.cacheRead + sample.cacheCreate + sample.output;
      if (turnCtx > 0) {
        lastTurnContext = turnCtx;
      }
    }
  } catch {
    // Ignore transient transcript read errors
  }
  return { map, lastTurnContext };
}

function diffClaudeUsageMaps(
  before: Map<string, TokenSample>,
  after: Map<string, TokenSample>,
  durationMs: number,
  lastTurnContext?: number,
  contextSize?: number
) {
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheCreationTokens = 0;
  for (const [msgId, sample] of after.entries()) {
    const prev = before.get(msgId);
    inputTokens += Math.max(0, sample.input - (prev?.input ?? 0));
    outputTokens += Math.max(0, sample.output - (prev?.output ?? 0));
    cacheReadTokens += Math.max(0, sample.cacheRead - (prev?.cacheRead ?? 0));
    cacheCreationTokens += Math.max(0, sample.cacheCreate - (prev?.cacheCreate ?? 0));
  }
  const totalTokens = inputTokens + outputTokens + cacheReadTokens + cacheCreationTokens;
  if (totalTokens <= 0 && lastTurnContext === undefined) return undefined;
  return {
    ...(totalTokens > 0
      ? {
          inputTokens,
          outputTokens,
          cacheReadTokens,
          cacheCreationTokens,
          totalTokens,
          durationMs: Math.max(1, Math.trunc(durationMs)),
        }
      : {}),
    ...(lastTurnContext !== undefined ? { contextUsed: lastTurnContext } : {}),
    ...(contextSize !== undefined ? { contextSize } : {}),
  };
}

function readCodexSessionTotals(
  codexHome: string | undefined,
  sessionId: string
): (TokenSample & { contextUsed?: number; contextSize?: number }) | undefined {
  if (!codexHome || !sessionId) return undefined;
  const sessionsDir = path.join(codexHome, "sessions");
  const filePath = findFileEndingWith(sessionsDir, `${sessionId}.jsonl`, 4);
  if (!filePath) return undefined;
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const lines = raw.trim().split("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i]!.trim();
      if (!line) continue;
      try {
        const parsed = JSON.parse(line);
        const info = parsed?.payload?.info;
        const total = info?.total_token_usage;
        if (parsed?.type === "event_msg" && parsed?.payload?.type === "token_count" && total) {
          const last = info?.last_token_usage;
          const contextUsed =
            last && typeof last === "object"
              ? (Number(last.input_tokens ?? 0) || 0) +
                (Number(last.output_tokens ?? 0) || 0) +
                (Number(last.reasoning_output_tokens ?? 0) || 0)
              : undefined;
          const contextSize = Number(info?.model_context_window ?? 0) || undefined;
          return {
            input: Math.max(0, (Number(total.input_tokens ?? 0) || 0) - (Number(total.cached_input_tokens ?? 0) || 0)),
            output: (Number(total.output_tokens ?? 0) || 0) + (Number(total.reasoning_output_tokens ?? 0) || 0),
            cacheRead: Number(total.cached_input_tokens ?? 0) || 0,
            cacheCreate: 0,
            ...(contextUsed !== undefined && contextUsed > 0 ? { contextUsed } : {}),
            ...(contextSize !== undefined && contextSize > 0 ? { contextSize } : {}),
          };
        }
      } catch {
        continue;
      }
    }
  } catch {
    // Ignore transient transcript read errors
  }
  return undefined;
}
import {
  AcpClient,
  AcpSession,
  bindSession,
  renderPrompt,
  SeatBusyError,
  SeatCreateError,
  SeatDisposedError,
  type AgentAdapter,
  type HarnessCapabilities,
  type RunBinding,
  type RunHandle,
  type RunOutcome,
  type SeatHandle,
  type SeatHealth,
  type SeatSpec,
} from "@orbit/adapter-sdk";
import type { AcpEventTranslator } from "@orbit/adapter-sdk";

export interface HarnessProfile {
  kind: HarnessKind;
  command: string;
  args: string[];
  env?: Record<string, string>;
  quirks?: {
    supportsSessionClose?: boolean;
    reportsUsage?: boolean;
    requiresAuth?: boolean;
  };
}

interface ActiveRun {
  runId: string;
  taskId: string;
  translator: AcpEventTranslator;
  resolveDone: (outcome: RunOutcome) => void;
  donePromise: Promise<RunOutcome>;
  isSettled: boolean;
  getEventCount: () => number;
}

interface SeatRecord {
  spec: SeatSpec;
  client: AcpClient;
  session: AcpSession;
  status: SeatStatus;
  lastSeenAt: string;
  isDisposed: boolean;
  currentRun: ActiveRun | null;
}

export class AcpAdapter implements AgentAdapter {
  readonly kind: HarnessKind | "acp";
  private readonly profile: HarnessProfile;
  private eventSink?: (event: AgentEvent) => void;
  private readonly seats = new Map<string, SeatRecord>();

  constructor(profile: HarnessProfile) {
    this.profile = profile;
    this.kind = profile.kind;
  }

  onEvent(sink: (event: AgentEvent) => void): void {
    this.eventSink = sink;
  }

  async probe(): Promise<HarnessCapabilities> {
    const isolatedProbeEnv = buildIsolatedAcpEnv(this.kind, this.profile.env);
    const client = await AcpClient.spawn({
      command: this.profile.command,
      args: this.profile.args,
      cwd: process.cwd(),
      env: isolatedProbeEnv,
      requestTimeoutMs: 10_000,
    });

    try {
      const caps = client.info.agentCapabilities as
        | { loadSession?: boolean; mcpCapabilities?: Record<string, unknown> }
        | undefined;
      const resume = Boolean(caps?.loadSession);
      const mcpCapabilities = caps?.mcpCapabilities;

      return {
        streaming: "delta",
        resume,
        interrupt: true,
        approvals: "native",
        structuredReport: false,
        transport: "jsonrpc",
        lifecycle: "persistent",
        verifiedAt: new Date().toISOString(),
        reportsUsage:
          this.kind === "codex" ||
          this.kind === "claude-code" ||
          this.profile.command.includes("codex") ||
          this.profile.command.includes("claude"),
        ...(mcpCapabilities ? { mcpCapabilities } : {}),
      };
    } finally {
      // Must ensure probing process is terminated immediately
      await client.close();
    }
  }

  async createSeat(spec: SeatSpec): Promise<SeatHandle> {
    if (!spec.cwd || !path.isAbsolute(spec.cwd)) {
      throw new SeatCreateError(`cwd must be an absolute path: "${spec.cwd}"`);
    }

    // P2-3: Cleanly dispose existing seat with same seatId to prevent subprocess leak
    if (this.seats.has(spec.seatId)) {
      const existing = this.seats.get(spec.seatId)!;
      await this.dispose({ spec: existing.spec, handleId: existing.spec.seatId });
    }

    const spawnEnv = buildIsolatedAcpEnv(
      this.kind,
      this.profile.env,
      spec.env,
      spec.model
    );

    let lastStderrWarnAt = 0;
    let client: AcpClient;
    try {
      client = await AcpClient.spawn({
        command: this.profile.command,
        args: this.profile.args,
        cwd: spec.cwd,
        env: spawnEnv,
        requestTimeoutMs: 15_000,
        onStderr: (chunk) => {
          const currentSeat = this.seats.get(spec.seatId);
          const active = currentSeat?.currentRun;
          if (!active || active.isSettled) return;
          const clean = redactSensitiveText(chunk).replace(/\s+/g, " ").trim();
          if (!clean) return;
          const isActionable =
            /429|rate[_ ]?limit|resource[_ ]?exhausted|quota|overloaded|401|403|unauthori|api error|econnrefused|etimedout|fetch failed|502|503|504/i.test(
              clean
            );
          const now = Date.now();
          if (isActionable && now - lastStderrWarnAt > 4000) {
            lastStderrWarnAt = now;
            this.eventSink?.({
              type: "adapter.warn",
              runId: active.runId,
              code: "acp.stderr",
              message: clean.slice(0, 260),
            });
          }
        },
        onExit: (info) => {
          this.handleSeatProcessExit(spec.seatId, info);
        },
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new SeatCreateError(`Failed to spawn client for ${spec.seatId}: ${msg}`, err);
    }

    let session: AcpSession;
    try {
      session = await client.newSession({
        cwd: spec.cwd,
        mcpServers: spec.mcpServers,
      });
      const targetModel =
        spec.model || spawnEnv.ANTHROPIC_MODEL || spawnEnv.ANTHROPIC_DEFAULT_MODEL;
      if (
        targetModel &&
        session.initialModels !== undefined &&
        session.initialModels.currentModelId !== targetModel
      ) {
        await session.setModel(targetModel, { timeoutMs: 3000 }).catch(() => {});
      }
    } catch (err: unknown) {
      await client.close().catch(() => {});
      const msg = err instanceof Error ? err.message : String(err);
      throw new SeatCreateError(`Failed to create session for ${spec.seatId}: ${msg}`, err);
    }

    // Configure permission policy for ACP tools (auto-approving mesh orchestration tools and safe operations)
    session.setPermissionPolicy(async (req) => {
      const allowOpt = req.options?.find(
        (o) => o.kind === "allow_always" || o.kind === "allow_once"
      );
      if (allowOpt) {
        return { outcome: "selected", optionId: allowOpt.optionId };
      }
      const firstOpt = req.options?.[0];
      if (firstOpt) {
        return { outcome: "selected", optionId: firstOpt.optionId };
      }
      return { outcome: "cancelled" };
    });

    const now = new Date().toISOString();
    const record: SeatRecord = {
      spec,
      client,
      session,
      status: "idle",
      lastSeenAt: now,
      isDisposed: false,
      currentRun: null,
    };

    this.seats.set(spec.seatId, record);

    // Emit seat.ready
    this.eventSink?.({
      type: "seat.ready",
      seatId: spec.seatId,
      sessionRef: session.id,
    });

    return {
      spec,
      handleId: spec.seatId,
      agentInfo: client.info.agentInfo,
      pid: client.connection.pid,
    };
  }

  async submit(seatHandle: SeatHandle, task: TaskEnvelope): Promise<RunHandle> {
    const seat = this.seats.get(seatHandle.spec.seatId);
    if (!seat || seat.isDisposed) {
      throw new SeatDisposedError(`Seat ${seatHandle.spec.seatId} is disposed`);
    }

    if (seat.status === "working" || seat.currentRun !== null) {
      throw new SeatBusyError(`Seat ${seatHandle.spec.seatId} is busy with another run`);
    }

    seat.status = "working";
    seat.lastSeenAt = new Date().toISOString();

    const runId = `${task.taskId}_${Date.now()}`;
    const promptText = renderPrompt(task, seat.spec, { includeA2ui: true });

    let promptPayload: string | any[] = promptText;
    if (task.attachments && task.attachments.length > 0) {
      const blocks: any[] = [{ type: "text", text: promptText }];
      for (const att of task.attachments) {
        if (att.filePath && fs.existsSync(att.filePath)) {
          if (att.kind === "image") {
            const base64Data = fs.readFileSync(att.filePath).toString("base64");
            blocks.push({
              type: "image",
              data: base64Data,
              mimeType: att.mime,
            });
          } else {
            blocks.push({
              type: "resource_link",
              uri: `file://${path.resolve(att.filePath)}`,
              name: att.name,
            });
          }
        }
      }
      promptPayload = blocks;
    }

    let rawResolveDone!: (outcome: RunOutcome) => void;
    const donePromise = new Promise<RunOutcome>((resolve) => {
      rawResolveDone = resolve;
    });

    let eventCount = 0;
    let isSettled = false;

    const binding: RunBinding = {
      runId,
      taskId: task.taskId,
      seatId: seat.spec.seatId,
    };

    const emitAndCount = (event: AgentEvent) => {
      eventCount++;
      this.eventSink?.(event);
      if (event.type === "approval.requested") {
        seat.status = "waiting";
      }
    };

    const translator = bindSession(seat.session, binding, emitAndCount);
    translator.start();

    const activeRun: ActiveRun = {
      runId,
      taskId: task.taskId,
      translator,
      resolveDone: (outcome: RunOutcome) => {
        if (isSettled) return;
        isSettled = true;
        activeRun.isSettled = true;
        rawResolveDone(outcome);
      },
      donePromise,
      isSettled: false,
      getEventCount: () => eventCount,
    };
    seat.currentRun = activeRun;

    // Snapshot pre-run token counters for harnesses whose ACP servers omit usage_update
    const claudeConfigDir =
      seat.spec.env?.CLAUDE_CONFIG_DIR ||
      this.profile.env?.CLAUDE_CONFIG_DIR ||
      process.env.CLAUDE_CONFIG_DIR;
    const codexHome =
      seat.spec.env?.CODEX_HOME ||
      this.profile.env?.CODEX_HOME ||
      process.env.CODEX_HOME;
    const beforeClaudeUsage =
      this.kind === "claude-code"
        ? readClaudeSessionUsageMap(claudeConfigDir, seat.session.id).map
        : undefined;
    const beforeCodexTotals =
      this.kind === "codex"
        ? readCodexSessionTotals(codexHome, seat.session.id)
        : undefined;
    const runStartedAt = Date.now();
    const activeModel =
      seat.spec.model ||
      seat.spec.env?.ANTHROPIC_MODEL ||
      this.profile.env?.ANTHROPIC_MODEL;
    const estimatedWindow = estimateContextWindow(activeModel);

    const enrichTranscriptUsage = (elapsedMs: number) => {
      if (this.kind === "claude-code" && beforeClaudeUsage) {
        const afterClaude = readClaudeSessionUsageMap(claudeConfigDir, seat.session.id);
        const delta = diffClaudeUsageMaps(
          beforeClaudeUsage,
          afterClaude.map,
          elapsedMs,
          afterClaude.lastTurnContext,
          estimatedWindow
        );
        if (delta) translator.mergeUsage(delta);
      } else if (this.kind === "codex") {
        const afterCodex = readCodexSessionTotals(codexHome, seat.session.id);
        if (afterCodex) {
          const inputTokens = Math.max(0, afterCodex.input - (beforeCodexTotals?.input ?? 0));
          const outputTokens = Math.max(0, afterCodex.output - (beforeCodexTotals?.output ?? 0));
          const cacheReadTokens = Math.max(
            0,
            afterCodex.cacheRead - (beforeCodexTotals?.cacheRead ?? 0)
          );
          const totalTokens = inputTokens + outputTokens + cacheReadTokens;
          const contextUsed = afterCodex.contextUsed;
          const contextSize = afterCodex.contextSize ?? estimatedWindow;
          if (totalTokens > 0 || contextUsed !== undefined) {
            translator.mergeUsage({
              ...(totalTokens > 0 && !translator.hasTokenUsage()
                ? {
                    inputTokens,
                    outputTokens,
                    cacheReadTokens,
                    cacheCreationTokens: 0,
                    totalTokens,
                    durationMs: Math.max(1, Math.trunc(elapsedMs)),
                  }
                : {}),
              ...(contextUsed !== undefined ? { contextUsed } : {}),
              contextSize,
            });
          }
        }
      }
    };

    // Asynchronously execute prompt without blocking submit
    (async () => {
      try {
        const promptRes = await seat.session.prompt(promptPayload as any);
        if (activeRun.isSettled) return;

        enrichTranscriptUsage(promptRes.durationMs || Date.now() - runStartedAt);
        translator.onPromptResult(promptRes);

        const outcomeStatus: RunStatus =
          promptRes.stopReason === "end_turn" ||
          promptRes.stopReason === "max_tokens" ||
          promptRes.stopReason === "max_turn_requests"
            ? "ok"
            : promptRes.stopReason === "cancelled"
            ? "cancelled"
            : "failed";

        seat.status = outcomeStatus === "failed" ? "error" : "idle";
        seat.lastSeenAt = new Date().toISOString();
        seat.currentRun = null;

        activeRun.resolveDone({
          status: outcomeStatus,
          eventCount: activeRun.getEventCount(),
        });
      } catch (err: unknown) {
        if (activeRun.isSettled) return;

        enrichTranscriptUsage(Date.now() - runStartedAt);
        const msg = err instanceof Error ? err.message : String(err);
        if (!translator.finished) {
          translator.onError(err instanceof Error ? err : new Error(msg));
        }

        seat.status = "error";
        seat.lastSeenAt = new Date().toISOString();
        seat.currentRun = null;

        activeRun.resolveDone({
          status: "failed",
          error: msg,
          eventCount: activeRun.getEventCount(),
        });
      }
    })();

    return {
      runId,
      taskId: task.taskId,
      seatId: seat.spec.seatId,
      done: donePromise,
    };
  }

  async interrupt(run: RunHandle, reason: string): Promise<void> {
    const seat = this.seats.get(run.seatId);
    if (!seat || seat.isDisposed) {
      throw new SeatDisposedError(`Seat ${run.seatId} is disposed`);
    }

    if (seat.currentRun && seat.currentRun.runId === run.runId) {
      const active = seat.currentRun;
      seat.session.cancel();
      // Wait for done promise to settle, with 5s fallback
      let timer: NodeJS.Timeout;
      const timeoutPromise = new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          if (!active.isSettled) {
            seat.status = "idle";
            seat.currentRun = null;
            active.translator.onCancelled(reason);
            active.resolveDone({
              status: "cancelled",
              error: reason,
              eventCount: active.getEventCount(),
            });
          }
          resolve();
        }, 5000);
      });

      await Promise.race([run.done, timeoutPromise]);
      clearTimeout(timer!);
    }
  }

  async health(seatHandle: SeatHandle): Promise<SeatHealth> {
    const seat = this.seats.get(seatHandle.spec.seatId);
    if (!seat || seat.isDisposed) {
      return {
        alive: false,
        status: "offline",
        lastSeenAt: new Date().toISOString(),
      };
    }

    return {
      alive: seat.client.connection.alive,
      status: seat.status,
      lastSeenAt: seat.lastSeenAt,
    };
  }

  async resetHarnessSession(seatHandle: SeatHandle, opts?: { cwd?: string }): Promise<void> {
    const seat = this.seats.get(seatHandle.spec.seatId);
    if (!seat || seat.isDisposed) {
      if (opts?.cwd) {
        seatHandle.spec.cwd = opts.cwd;
      }
      return;
    }

    if (seat.status === "working" || seat.currentRun !== null) {
      throw new SeatBusyError(`Seat ${seatHandle.spec.seatId} is busy with another run`);
    }

    const newCwd = opts?.cwd ?? seat.spec.cwd;
    seat.spec.cwd = newCwd;
    (seatHandle.spec as any).cwd = newCwd;

    // Close previous session
    await seat.session.close().catch(() => {});

    // Create fresh ACP session with updated/retained cwd
    const newSession = await seat.client.newSession({
      cwd: newCwd,
      mcpServers: seat.spec.mcpServers,
    });
    const targetModel =
      seat.spec.model ||
      seat.spec.env?.ANTHROPIC_MODEL ||
      this.profile.env?.ANTHROPIC_MODEL;
    if (
      targetModel &&
      newSession.initialModels !== undefined &&
      newSession.initialModels.currentModelId !== targetModel
    ) {
      await newSession.setModel(targetModel, { timeoutMs: 3000 }).catch(() => {});
    }

    newSession.setPermissionPolicy(async (req) => {
      const allowOpt = req.options?.find(
        (o) => o.kind === "allow_always" || o.kind === "allow_once"
      );
      if (allowOpt) {
        return { outcome: "selected", optionId: allowOpt.optionId };
      }
      const firstOpt = req.options?.[0];
      if (firstOpt) {
        return { outcome: "selected", optionId: firstOpt.optionId };
      }
      return { outcome: "cancelled" };
    });

    seat.session = newSession;
    seat.status = "idle";
    seat.lastSeenAt = new Date().toISOString();

    this.eventSink?.({
      type: "seat.ready",
      seatId: seat.spec.seatId,
      sessionRef: newSession.id,
    });
  }

  async dispose(seatHandle: SeatHandle): Promise<void> {
    const seat = this.seats.get(seatHandle.spec.seatId);
    if (!seat || seat.isDisposed) {
      return;
    }

    seat.isDisposed = true;
    seat.status = "offline";
    this.seats.delete(seatHandle.spec.seatId);

    // P2-1: If there is an active run, cancel translator FIRST, then resolve done
    if (seat.currentRun) {
      const active = seat.currentRun;
      seat.currentRun = null;
      active.translator.onCancelled("Seat disposed");
      active.resolveDone({
        status: "cancelled",
        error: "Seat disposed",
        eventCount: active.getEventCount(),
      });
    }

    await seat.session.close().catch(() => {});
    await seat.client.close().catch(() => {});
  }

  private handleSeatProcessExit(
    seatId: string,
    info: { code: number | null; signal: NodeJS.Signals | null; error?: Error }
  ): void {
    const seat = this.seats.get(seatId);
    if (!seat) return;

    seat.status = "offline";
    seat.lastSeenAt = new Date().toISOString();

    if (seat.currentRun) {
      const active = seat.currentRun;
      seat.currentRun = null;
      active.translator.onError(
        info.error || new Error(`Process exited with code ${info.code}`)
      );
      active.resolveDone({
        status: "failed",
        error: info.error?.message || `Process exited with code ${info.code}`,
        eventCount: active.getEventCount(),
      });
    }

    this.eventSink?.({
      type: "adapter.warn",
      code: "acp.exit",
      message: `Process for seat ${seatId} exited: code=${info.code}, signal=${info.signal}`,
    });
  }
}
