import {
  createEmptySessionMetrics,
  initialStoreState,
  reduceAction,
  type StoreState,
} from "@orbit/projection";
import type {
  AgentReport,
  ChatMessage,
  ClientFrame,
  SeatView,
  ServerFrame,
  SessionMeta,
} from "@orbit/protocol";
import type { HarnessVisualInfo, Transport } from "../transport/types.js";
import type { HarnessConfigItem, HarnessView } from "../components/SettingsDrawer.js";
import {
  buildActionFollowupCard,
  buildCodeReviewCard,
  buildExamSprintCard,
  type A2uiWireMessage,
} from "./a2uiCards.js";
import {
  BYOK_PROVIDER_PRESETS,
  extractA2uiFromLiveResponse,
  fetchByokModels,
  streamChatCompletion,
  testByokEndpoint,
  type ChatTurnMessage,
} from "./byokClient.js";
import {
  buildScenarioPlan,
  DEFAULT_STUDYHACK_SEATS,
  STUDYHACK_WORKSPACES,
} from "./scenarios.js";
import {
  clearStandaloneState,
  hasAnyByokApiKey,
  loadByokConfigs,
  loadStandaloneState,
  saveByokConfigs,
  saveStandaloneState,
  type ByokHarnessConfig,
  type PersistedSessionData,
  type StandalonePersistedState,
} from "./storage.js";

const HARNESS_CATALOG: Array<{
  id: string;
  name: string;
  defaultModel: string;
  defaultBaseUrl: string;
}> = [
  {
    id: "claude-code",
    name: "Claude Code",
    defaultModel: "qwen-plus",
    defaultBaseUrl: BYOK_PROVIDER_PRESETS[0]!.baseUrl,
  },
  {
    id: "codex",
    name: "Codex",
    defaultModel: "qwen-coder-plus",
    defaultBaseUrl: BYOK_PROVIDER_PRESETS[0]!.baseUrl,
  },
  {
    id: "dsh",
    name: "DeepSeek Harness",
    defaultModel: "deepseek-chat",
    defaultBaseUrl: BYOK_PROVIDER_PRESETS[1]!.baseUrl,
  },
  {
    id: "hermes",
    name: "Hermes",
    defaultModel: "qwen-plus",
    defaultBaseUrl: BYOK_PROVIDER_PRESETS[0]!.baseUrl,
  },
  {
    id: "openclaw",
    name: "OpenClaw",
    defaultModel: "qwen-plus",
    defaultBaseUrl: BYOK_PROVIDER_PRESETS[0]!.baseUrl,
  },
  {
    id: "opencode",
    name: "OpenCode",
    defaultModel: "qwen-plus",
    defaultBaseUrl: BYOK_PROVIDER_PRESETS[0]!.baseUrl,
  },
];

function nowTimeStr(): string {
  return new Date().toTimeString().slice(0, 8);
}

function createInitialPersistedState(): StandalonePersistedState {
  const now = new Date().toISOString();
  const welcomeId = "sess_studyhack_welcome";
  const welcomeSession: PersistedSessionData = {
    meta: {
      id: welcomeId,
      title: "StudyHack 科研与学习协作室",
      workspace: STUDYHACK_WORKSPACES[0]!.path,
      createdAt: now,
      updatedAt: now,
      lastSeq: 1,
      archived: false,
      messageCount: 0,
      runningTasks: 0,
    },
    messages: [],
    subThreads: {},
    a2uiSurfaces: {},
    tasks: {},
    sessionMetrics: createEmptySessionMetrics(),
    lastSeq: 1,
  };

  return {
    version: 1,
    activeSessionId: welcomeId,
    seats: DEFAULT_STUDYHACK_SEATS.map((s) => ({ ...s })),
    disabledHarnesses: [],
    sessions: {
      [welcomeId]: welcomeSession,
    },
  };
}

class StandaloneTransport implements Transport {
  private listeners = new Set<(frame: ServerFrame) => void>();
  private connected = false;

  constructor(
    private engine: StandaloneEngine,
    private sessionId: string,
  ) {}

  connect(): void {
    this.connected = true;
    this.engine.attachTransport(this.sessionId, this);
    const frames = this.engine.getInitialFrames(this.sessionId);
    for (const f of frames) {
      this.pushFrame(f);
    }
  }

  disconnect(): void {
    this.connected = false;
    this.engine.detachTransport(this.sessionId, this);
  }

  send(frame: ClientFrame): void {
    if (!this.connected) return;
    void this.engine.handleClientFrame(this.sessionId, frame);
  }

  onFrame(listener: (frame: ServerFrame) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  pushFrame(frame: ServerFrame): void {
    if (!this.connected) return;
    for (const listener of this.listeners) {
      try {
        listener(frame);
      } catch {
        // Ignore subscriber errors
      }
    }
  }
}

export class StandaloneEngine {
  private state: StandalonePersistedState;
  private byokConfigs: Record<string, ByokHarnessConfig>;
  private transports = new Map<string, Set<StandaloneTransport>>();
  private activeControllers = new Map<string, AbortController>();
  private pendingApprovals = new Map<string, (optionId: "allow" | "reject") => void>();
  private stepDelayMs: number;

  constructor(options?: { stepDelayMs?: number }) {
    this.stepDelayMs = options?.stepDelayMs ?? 420;
    this.state = loadStandaloneState() ?? createInitialPersistedState();
    this.byokConfigs = loadByokConfigs();
    if (!this.state.sessions[this.state.activeSessionId]) {
      const firstId = Object.keys(this.state.sessions)[0];
      if (firstId) {
        this.state.activeSessionId = firstId;
      } else {
        this.state = createInitialPersistedState();
      }
    }
    this.persist();
  }

  private persist(): void {
    saveStandaloneState(this.state);
  }

  private getSessionOrCreate(sessionId?: string): PersistedSessionData {
    const targetId =
      (sessionId && this.state.sessions[sessionId] ? sessionId : this.state.activeSessionId) ||
      Object.keys(this.state.sessions)[0];
    if (targetId && this.state.sessions[targetId]) {
      return this.state.sessions[targetId]!;
    }
    const fresh = createInitialPersistedState();
    this.state.sessions[fresh.activeSessionId] = fresh.sessions[fresh.activeSessionId]!;
    this.state.activeSessionId = fresh.activeSessionId;
    this.persist();
    return this.state.sessions[fresh.activeSessionId]!;
  }

  private seatsRecord(): Record<string, SeatView> {
    const rec: Record<string, SeatView> = {};
    for (const s of this.state.seats) {
      rec[s.seatId] = s;
    }
    return rec;
  }

  private toStoreState(session: PersistedSessionData): StoreState {
    return {
      ...initialStoreState,
      sessionId: session.meta.id,
      workspace: session.meta.workspace,
      seats: this.seatsRecord(),
      tasks: { ...session.tasks },
      messages: [...session.messages],
      subThreads: { ...session.subThreads },
      a2uiSurfaces: { ...session.a2uiSurfaces },
      sessionMetrics: { ...session.sessionMetrics },
      lastSeq: session.lastSeq,
    };
  }

  private applyFrameToSession(sessionId: string, frame: ServerFrame): void {
    const session = this.state.sessions[sessionId];
    if (!session) return;

    const nextStore = reduceAction(this.toStoreState(session), {
      kind: "frame",
      frame,
    });

    session.messages = nextStore.messages;
    session.subThreads = nextStore.subThreads;
    session.a2uiSurfaces = nextStore.a2uiSurfaces;
    session.tasks = nextStore.tasks;
    session.sessionMetrics = nextStore.sessionMetrics;
    session.lastSeq = Math.max(session.lastSeq, frame.seq);
    session.meta.lastSeq = session.lastSeq;
    session.meta.updatedAt = new Date().toISOString();
    session.meta.messageCount = session.messages.length;
    session.meta.runningTasks = Object.values(session.tasks).filter(
      (t) => t.state === "running" || t.state === "queued",
    ).length;

    // Sync seat status/usage back to global seat list
    this.state.seats = this.state.seats.map((seat) => {
      const updated = nextStore.seats[seat.seatId];
      return updated ? { ...updated } : seat;
    });

    this.persist();
  }

  private nextSeq(sessionId: string): number {
    const session = this.getSessionOrCreate(sessionId);
    session.lastSeq += 1;
    return session.lastSeq;
  }

  private emit(sessionId: string, frame: ServerFrame): void {
    this.applyFrameToSession(sessionId, frame);
    const set = this.transports.get(sessionId);
    if (set) {
      for (const t of set) {
        t.pushFrame(frame);
      }
    }
  }

  private emitGlobalSeatFrame(frame: ServerFrame): void {
    for (const [sid, set] of this.transports.entries()) {
      const session = this.state.sessions[sid];
      if (session) {
        session.lastSeq = Math.max(session.lastSeq, frame.seq);
      }
      for (const t of set) {
        t.pushFrame(frame);
      }
    }
  }

  createTransport(sessionId: string): Transport {
    return new StandaloneTransport(this, sessionId);
  }

  attachTransport(sessionId: string, transport: StandaloneTransport): void {
    this.state.activeSessionId = sessionId;
    let set = this.transports.get(sessionId);
    if (!set) {
      set = new Set();
      this.transports.set(sessionId, set);
    }
    set.add(transport);
    this.persist();
  }

  detachTransport(sessionId: string, transport: StandaloneTransport): void {
    const set = this.transports.get(sessionId);
    if (!set) return;
    set.delete(transport);
    if (set.size === 0) {
      this.transports.delete(sessionId);
    }
  }

  getInitialFrames(sessionId: string): ServerFrame[] {
    const session = this.getSessionOrCreate(sessionId);
    const seq = Math.max(1, session.lastSeq);
    session.lastSeq = seq;
    this.persist();

    return [
      {
        v: 1,
        seq,
        sessionId: session.meta.id,
        type: "hello",
        payload: { serverId: "orbit-browser-sandbox", resumed: false },
      },
      {
        v: 1,
        seq,
        sessionId: session.meta.id,
        type: "snapshot",
        payload: {
          sessionId: session.meta.id,
          workspace: session.meta.workspace,
          seats: this.state.seats.map((s) => ({ ...s })),
          tasks: Object.values(session.tasks),
          lastSeq: seq,
          messages: session.messages,
          subThreads: session.subThreads,
          a2uiSurfaces: session.a2uiSurfaces,
          sessionMetrics: session.sessionMetrics,
          hasMore: false,
          isSubmitting: false,
          activeRunStartedAt: null,
        },
      },
    ];
  }

  // ---- Session & Workspace APIs ----

  getActiveSession(): SessionMeta {
    return this.getSessionOrCreate(this.state.activeSessionId).meta;
  }

  listSessions(includeArchived = false): SessionMeta[] {
    const list = Object.values(this.state.sessions)
      .map((s) => ({ ...s.meta }))
      .filter((m) => (includeArchived ? true : !m.archived));
    return list.sort((a, b) => (b.updatedAt > a.updatedAt ? 1 : -1));
  }

  async createSession(opts: {
    title?: string;
    workspace?: string;
    inheritMemory?: boolean;
  }): Promise<SessionMeta> {
    const now = new Date().toISOString();
    const id = `sess_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const workspace = opts.workspace?.trim() || STUDYHACK_WORKSPACES[0]!.path;
    const prevActive = this.getSessionOrCreate(this.state.activeSessionId);

    const meta: SessionMeta = {
      id,
      title: opts.title?.trim() || "StudyHack 新群聊",
      workspace,
      createdAt: now,
      updatedAt: now,
      lastSeq: 1,
      archived: false,
      inheritedSessionId: opts.inheritMemory ? prevActive.meta.id : undefined,
      messageCount: 0,
      runningTasks: 0,
    };

    this.state.sessions[id] = {
      meta,
      messages: [],
      subThreads: {},
      a2uiSurfaces: {},
      tasks: {},
      sessionMetrics: createEmptySessionMetrics(),
      lastSeq: 1,
    };
    this.state.activeSessionId = id;
    this.state.seats = this.state.seats.map((s) => ({
      ...s,
      cwd: workspace,
      status: "idle",
      ...(opts.inheritMemory ? {} : { contextUsed: 0 }),
    }));
    this.persist();
    return meta;
  }

  async renameSession(sessionId: string, title: string): Promise<SessionMeta> {
    const sess = this.state.sessions[sessionId];
    if (!sess) throw new Error("会话不存在");
    sess.meta.title = title.trim() || sess.meta.title;
    sess.meta.updatedAt = new Date().toISOString();
    this.persist();
    return { ...sess.meta };
  }

  async archiveSession(sessionId: string): Promise<void> {
    const sess = this.state.sessions[sessionId];
    if (!sess) throw new Error("会话不存在");
    sess.meta.archived = true;
    sess.meta.updatedAt = new Date().toISOString();
    const remaining = this.listSessions(false);
    if (remaining.length === 0) {
      await this.createSession({ title: "StudyHack 科研与学习协作室" });
    } else if (this.state.activeSessionId === sessionId) {
      this.state.activeSessionId = remaining[0]!.id;
    }
    this.persist();
  }

  async compactSession(sessionId: string): Promise<{ ok: true; summary: string }> {
    const sess = this.getSessionOrCreate(sessionId);
    const recent = sess.messages
      .filter((m) => (m.channel === "user" || m.channel === "assistant") && m.text?.trim())
      .slice(-6)
      .map((m) => `- ${m.channel === "user" ? "用户" : m.sender}: ${(m.text || "").replace(/\s+/g, " ").slice(0, 120)}`);

    const summary =
      recent.length > 0
        ? recent.join("\n")
        : `- 工作区: ${sess.meta.workspace}（当前尚无历史对话）`;

    this.state.seats = this.state.seats.map((s) => ({ ...s, contextUsed: 0 }));
    for (const seat of this.state.seats) {
      const seatSeq = this.nextSeq(sessionId);
      this.emitGlobalSeatFrame({
        v: 1,
        seq: seatSeq,
        type: "seat",
        payload: { ...seat },
      });
    }

    const seq = this.nextSeq(sessionId);
    this.emit(sessionId, {
      v: 1,
      seq,
      sessionId,
      type: "chat",
      payload: {
        id: `sys_compact_${seq}`,
        sessionId,
        sender: "System",
        channel: "system",
        text: `已完成浏览器沙箱上下文压缩并重置席位上下文窗口：\n\n${summary}`,
        timestamp: nowTimeStr(),
      },
    });

    return { ok: true, summary };
  }

  async resetDemoData(): Promise<SessionMeta> {
    for (const ctrl of this.activeControllers.values()) {
      ctrl.abort();
    }
    this.activeControllers.clear();
    clearStandaloneState();
    this.state = createInitialPersistedState();
    this.persist();
    return this.getActiveSession();
  }

  // ---- Seat & Harness APIs ----

  getSeats(): SeatView[] {
    return this.state.seats.map((s) => ({ ...s }));
  }

  hasByokConfigured(): boolean {
    return hasAnyByokApiKey(this.byokConfigs);
  }

  getAvailableHarnesses(): string[] {
    return HARNESS_CATALOG.map((h) => h.id);
  }

  getHarnessVisuals(): HarnessVisualInfo[] {
    return HARNESS_CATALOG.map((h) => ({
      id: h.id,
      name: h.name,
      configured: true,
      status: "ok",
      disabled: this.state.disabledHarnesses.includes(h.id),
    }));
  }

  getHarnessViews(): HarnessView[] {
    const now = new Date().toISOString();
    return HARNESS_CATALOG.map((h) => {
      const byok = this.byokConfigs[h.id];
      const hasKey = Boolean(byok?.apiKey?.trim());
      return {
        id: h.id,
        name: h.name,
        configured: true,
        status: "ok",
        disabled: this.state.disabledHarnesses.includes(h.id),
        cliVersion: hasKey ? "BYOK Live API" : "Browser Sandbox v1.0",
        adapterName: hasKey ? "OpenAI-Compatible Fetch" : "StudyHack Orchestrator",
        adapterVersion: "1.0.0",
        checkedAt: now,
      };
    });
  }

  getHarnessConfigs(): HarnessConfigItem[] {
    return HARNESS_CATALOG.map((h) => {
      const byok = this.byokConfigs[h.id];
      const hasKey = Boolean(byok?.apiKey?.trim());
      return {
        id: h.id,
        name: h.name,
        model: byok?.model || h.defaultModel,
        apiKey: "",
        maskedApiKey: hasKey ? `${byok!.apiKey.slice(0, 4)}••••••••` : undefined,
        baseUrl: byok?.baseUrl || h.defaultBaseUrl,
        hasApiKey: hasKey,
        configured: true,
        disabled: this.state.disabledHarnesses.includes(h.id),
        installed: true,
        cliVersion: hasKey ? "BYOK Live" : "Sandbox Ready",
        status: "ok",
      };
    });
  }

  async saveHarnessConfig(
    harnessId: string,
    patch: { model?: string; baseUrl?: string; apiKey?: string },
  ): Promise<void> {
    const meta = HARNESS_CATALOG.find((h) => h.id === harnessId);
    const prev = this.byokConfigs[harnessId] ?? {
      model: meta?.defaultModel || "qwen-plus",
      baseUrl: meta?.defaultBaseUrl || BYOK_PROVIDER_PRESETS[0]!.baseUrl,
      apiKey: "",
    };

    const nextConfig: ByokHarnessConfig = {
      model: patch.model !== undefined ? patch.model.trim() : prev.model,
      baseUrl: patch.baseUrl !== undefined ? patch.baseUrl.trim() : prev.baseUrl,
      apiKey:
        patch.apiKey !== undefined && patch.apiKey.trim().length > 0
          ? patch.apiKey.trim()
          : prev.apiKey,
      disabled: prev.disabled,
    };
    this.byokConfigs[harnessId] = nextConfig;
    saveByokConfigs(this.byokConfigs);

    if (nextConfig.model) {
      this.state.seats = this.state.seats.map((s) =>
        s.harness === harnessId ? { ...s, model: nextConfig.model } : s,
      );
      this.persist();
      for (const seat of this.state.seats.filter((s) => s.harness === harnessId)) {
        const seq = this.nextSeq(this.state.activeSessionId);
        this.emitGlobalSeatFrame({ v: 1, seq, type: "seat", payload: { ...seat } });
      }
    }
  }

  async clearHarnessByokKey(harnessId: string): Promise<void> {
    const prev = this.byokConfigs[harnessId];
    if (!prev) return;
    this.byokConfigs[harnessId] = { ...prev, apiKey: "" };
    saveByokConfigs(this.byokConfigs);
  }

  async toggleHarnessDisabled(harnessId: string, disabled: boolean): Promise<void> {
    const set = new Set(this.state.disabledHarnesses);
    if (disabled) set.add(harnessId);
    else set.delete(harnessId);
    this.state.disabledHarnesses = Array.from(set);

    this.state.seats = this.state.seats.map((s) =>
      s.harness === harnessId ? { ...s, disabled } : s,
    );
    this.persist();

    for (const seat of this.state.seats.filter((s) => s.harness === harnessId)) {
      const seq = this.nextSeq(this.state.activeSessionId);
      this.emitGlobalSeatFrame({ v: 1, seq, type: "seat", payload: { ...seat } });
    }
  }

  async testHarnessModel(opts: {
    harness: string;
    model?: string;
    apiKey?: string;
    baseUrl?: string;
  }) {
    const saved = this.byokConfigs[opts.harness];
    const effectiveKey = opts.apiKey?.trim() || saved?.apiKey || "";
    const effectiveBase =
      opts.baseUrl?.trim() ||
      saved?.baseUrl ||
      BYOK_PROVIDER_PRESETS[0]!.baseUrl;
    const effectiveModel =
      opts.model?.trim() || saved?.model || "qwen-plus";

    if (!effectiveKey) {
      return {
        ok: true,
        latencyMs: 12,
        message: "当前为免密沙箱模式（未填 API Key 时自动使用内置 StudyHack 编排模拟）",
      };
    }

    return testByokEndpoint({
      baseUrl: effectiveBase,
      apiKey: effectiveKey,
      model: effectiveModel,
    });
  }

  async listHarnessModels(opts: {
    harness: string;
    apiKey?: string;
    baseUrl?: string;
  }) {
    const saved = this.byokConfigs[opts.harness];
    const effectiveKey = opts.apiKey?.trim() || saved?.apiKey || "";
    const effectiveBase =
      opts.baseUrl?.trim() ||
      saved?.baseUrl ||
      BYOK_PROVIDER_PRESETS[0]!.baseUrl;

    if (!effectiveKey) {
      return {
        ok: true,
        models: ["qwen-plus", "qwen-max", "deepseek-chat", "gpt-4o-mini"],
      };
    }
    return fetchByokModels({ baseUrl: effectiveBase, apiKey: effectiveKey });
  }

  async addSeat(seat: {
    seatId: string;
    harness: string;
    cwd: string;
    role: "lead" | "worker";
    label?: string;
  }): Promise<SeatView> {
    if (this.state.seats.some((s) => s.seatId === seat.seatId)) {
      throw new Error(`席位 ${seat.seatId} 已存在`);
    }
    const meta = HARNESS_CATALOG.find((h) => h.id === seat.harness);
    const byok = this.byokConfigs[seat.harness];
    const created: SeatView = {
      seatId: seat.seatId,
      harness: seat.harness as SeatView["harness"],
      role: seat.role,
      label: seat.label?.trim() || seat.seatId.split("/").pop() || seat.harness,
      model: byok?.model || meta?.defaultModel || "qwen-plus",
      cwd: seat.cwd || this.getActiveSession().workspace,
      status: "idle",
      disabled: this.state.disabledHarnesses.includes(seat.harness),
      contextUsed: 0,
      contextSize: 128_000,
      reportsUsage: true,
    };

    if (seat.role === "lead") {
      this.state.seats = this.state.seats.map((s) =>
        s.role === "lead" ? { ...s, role: "worker" } : s,
      );
    }
    this.state.seats.push(created);
    this.persist();

    for (const s of this.state.seats) {
      const seq = this.nextSeq(this.state.activeSessionId);
      this.emitGlobalSeatFrame({ v: 1, seq, type: "seat", payload: { ...s } });
    }
    return created;
  }

  async setSeatRole(seatId: string, role: "lead" | "worker"): Promise<SeatView> {
    const found = this.state.seats.find((s) => s.seatId === seatId);
    if (!found) throw new Error("席位不存在");
    this.state.seats = this.state.seats.map((s) => {
      if (s.seatId === seatId) return { ...s, role };
      if (role === "lead" && s.role === "lead") return { ...s, role: "worker" };
      return s;
    });
    this.persist();
    for (const s of this.state.seats) {
      const seq = this.nextSeq(this.state.activeSessionId);
      this.emitGlobalSeatFrame({ v: 1, seq, type: "seat", payload: { ...s } });
    }
    return this.state.seats.find((s) => s.seatId === seatId)!;
  }

  async removeSeat(seatId: string): Promise<void> {
    this.state.seats = this.state.seats.filter((s) => s.seatId !== seatId);
    this.persist();
    const seq = this.nextSeq(this.state.activeSessionId);
    this.emitGlobalSeatFrame({
      v: 1,
      seq,
      type: "seat.removed",
      payload: { seatId },
    });
  }

  async toggleSeatDisabled(seatId: string, disabled: boolean): Promise<SeatView> {
    const found = this.state.seats.find((s) => s.seatId === seatId);
    if (!found) throw new Error("席位不存在");
    found.disabled = disabled;
    this.persist();
    const seq = this.nextSeq(this.state.activeSessionId);
    this.emitGlobalSeatFrame({ v: 1, seq, type: "seat", payload: { ...found } });
    return { ...found };
  }

  async resetSeatMemory(seatId: string): Promise<void> {
    const found = this.state.seats.find((s) => s.seatId === seatId);
    if (!found) throw new Error("席位不存在");
    found.contextUsed = 0;
    this.persist();
    const seq = this.nextSeq(this.state.activeSessionId);
    this.emitGlobalSeatFrame({ v: 1, seq, type: "seat", payload: { ...found } });
  }

  // ---- Runtime Execution ----

  private async sleep(ms: number, signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) return false;
    if (ms <= 0) return true;
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve(true);
      }, ms);
      const onAbort = () => {
        clearTimeout(timer);
        resolve(false);
      };
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  private async streamText(
    sessionId: string,
    runId: string,
    chunks: string[],
    signal: AbortSignal,
  ): Promise<boolean> {
    if (this.stepDelayMs <= 0) {
      for (const chunk of chunks) {
        if (signal.aborted) return false;
        this.emit(sessionId, {
          v: 1,
          seq: this.nextSeq(sessionId),
          sessionId,
          type: "event",
          payload: {
            type: "text.delta",
            runId,
            text: chunk,
            channel: "assistant",
          },
        });
      }
      return true;
    }

    const tokenIntervalMs = Math.max(24, Math.min(55, Math.round(this.stepDelayMs * 0.11)));
    for (const chunk of chunks) {
      const stepSize = 7;
      for (let idx = 0; idx < chunk.length; idx += stepSize) {
        const seg = chunk.slice(idx, idx + stepSize);
        if (!(await this.sleep(tokenIntervalMs, signal))) return false;
        this.emit(sessionId, {
          v: 1,
          seq: this.nextSeq(sessionId),
          sessionId,
          type: "event",
          payload: {
            type: "text.delta",
            runId,
            text: seg,
            channel: "assistant",
          },
        });
      }
    }
    return true;
  }

  private waitForApproval(
    approvalId: string,
    signal: AbortSignal,
  ): Promise<"allow" | "reject"> {
    return new Promise((resolve) => {
      const onAbort = () => {
        this.pendingApprovals.delete(approvalId);
        resolve("reject");
      };
      signal.addEventListener("abort", onAbort, { once: true });
      this.pendingApprovals.set(approvalId, (optionId) => {
        signal.removeEventListener("abort", onAbort);
        resolve(optionId);
      });
    });
  }

  private cancelSessionRun(sessionId: string, reason?: string): void {
    const ctrl = this.activeControllers.get(sessionId);
    if (ctrl) {
      ctrl.abort();
      this.activeControllers.delete(sessionId);
    }

    const sess = this.getSessionOrCreate(sessionId);
    for (const task of Object.values(sess.tasks)) {
      if (task.state === "running" || task.state === "queued") {
        const seq = this.nextSeq(sessionId);
        this.emit(sessionId, {
          v: 1,
          seq,
          sessionId,
          type: "task",
          payload: {
            ...task,
            state: "cancelled",
            finishedAt: new Date().toISOString(),
          },
        });
      }
    }

    for (const seat of this.state.seats) {
      if (seat.status === "working" || seat.status === "waiting") {
        const seq = this.nextSeq(sessionId);
        this.emitGlobalSeatFrame({
          v: 1,
          seq,
          type: "seat",
          payload: { ...seat, status: "idle" },
        });
      }
    }

    if (reason) {
      const seq = this.nextSeq(sessionId);
      this.emit(sessionId, {
        v: 1,
        seq,
        sessionId,
        type: "chat",
        payload: {
          id: `sys_cancel_${seq}`,
          sessionId,
          sender: "System",
          channel: "system",
          text: reason,
          timestamp: nowTimeStr(),
        },
      });
    }
  }

  async handleClientFrame(sessionId: string, frame: ClientFrame): Promise<void> {
    const activeSid = sessionId || this.state.activeSessionId;

    if (frame.type === "approval") {
      const resolver = this.pendingApprovals.get(frame.payload.approvalId);
      if (resolver) {
        this.pendingApprovals.delete(frame.payload.approvalId);
        resolver(frame.payload.optionId === "allow" ? "allow" : "reject");
      }
      return;
    }

    if (frame.type === "cancel") {
      this.cancelSessionRun(
        frame.payload.sessionId || activeSid,
        frame.payload.reason,
      );
      return;
    }

    if (frame.type === "message.recall") {
      const sid = frame.payload.sessionId || activeSid;
      const sess = this.getSessionOrCreate(sid);
      const target = sess.messages.find(
        (m) =>
          m.id === frame.payload.messageId ||
          (frame.payload.clientMsgId && m.clientMsgId === frame.payload.clientMsgId),
      );
      const seq = this.nextSeq(sid);
      this.emit(sid, {
        v: 1,
        seq,
        sessionId: sid,
        type: "chat.rewind",
        payload: {
          targetMessageId: frame.payload.messageId,
          targetClientMsgId: frame.payload.clientMsgId,
          action: "recall",
          recalledText: target?.text,
          timestamp: nowTimeStr(),
        },
      });
      return;
    }

    if (frame.type === "message.edit") {
      const sid = frame.payload.sessionId || activeSid;
      this.cancelSessionRun(sid);
      const seq = this.nextSeq(sid);
      this.emit(sid, {
        v: 1,
        seq,
        sessionId: sid,
        type: "chat.rewind",
        payload: {
          targetMessageId: frame.payload.messageId,
          targetClientMsgId: frame.payload.clientMsgId,
          action: "edit",
          timestamp: nowTimeStr(),
        },
      });
      await this.runUserPrompt(sid, {
        text: frame.payload.text,
        clientMsgId: frame.payload.newClientMsgId,
        mentions: frame.payload.mentions,
        edited: true,
      });
      return;
    }

    if (frame.type === "send") {
      const sid = frame.payload.sessionId || activeSid;
      await this.runUserPrompt(sid, {
        text: frame.payload.text,
        clientMsgId: frame.payload.clientMsgId,
        mentions: frame.payload.mentions,
      });
      return;
    }

    if (frame.type === "a2ui.action") {
      const sid = frame.payload.sessionId || activeSid;
      await this.runA2uiAction(sid, frame.payload);
    }
  }

  private async runUserPrompt(
    sessionId: string,
    opts: {
      text: string;
      clientMsgId?: string;
      mentions?: string[];
      edited?: boolean;
    },
  ): Promise<void> {
    this.cancelSessionRun(sessionId);
    const ctrl = new AbortController();
    this.activeControllers.set(sessionId, ctrl);
    const signal = ctrl.signal;

    const sess = this.getSessionOrCreate(sessionId);
    const ts = nowTimeStr();

    // Emit authoritative user chat message (deduped via clientMsgId on client)
    const userSeq = this.nextSeq(sessionId);
    this.emit(sessionId, {
      v: 1,
      seq: userSeq,
      sessionId,
      type: "chat",
      payload: {
        id: `usr_${userSeq}`,
        sessionId,
        clientMsgId: opts.clientMsgId,
        sender: "You",
        channel: "user",
        text: opts.text,
        mentions: opts.mentions,
        edited: opts.edited,
        timestamp: ts,
      },
    });

    // Determine target seat(s) and check BYOK live mode
    const enabledSeats = this.state.seats.filter((s) => !s.disabled);
    const leadSeat =
      enabledSeats.find((s) => s.role === "lead") ?? enabledSeats[0];
    if (!leadSeat) {
      const warnSeq = this.nextSeq(sessionId);
      this.emit(sessionId, {
        v: 1,
        seq: warnSeq,
        sessionId,
        type: "chat",
        payload: {
          id: `sys_no_seat_${warnSeq}`,
          sessionId,
          sender: "System",
          channel: "system",
          text: "当前没有可用的在线席位，请在右侧群成员面板启用至少一名成员。",
          timestamp: nowTimeStr(),
        },
      });
      return;
    }

    const mentionedSeats =
      opts.mentions && opts.mentions.length > 0
        ? enabledSeats.filter((s) => opts.mentions!.includes(s.seatId))
        : [];
    const primaryTarget = mentionedSeats[0] ?? leadSeat;
    const targetByok = this.byokConfigs[primaryTarget.harness];
    const isByokLive = Boolean(
      targetByok && !targetByok.disabled && targetByok.apiKey.trim().length > 0,
    );

    if (isByokLive) {
      await this.executeByokPrompt(sessionId, opts.text, primaryTarget, mentionedSeats, signal);
    } else {
      await this.executeSandboxScenario(sessionId, opts.text, leadSeat, opts.mentions, signal);
    }

    if (this.activeControllers.get(sessionId) === ctrl) {
      this.activeControllers.delete(sessionId);
    }
  }

  private async executeByokPrompt(
    sessionId: string,
    userText: string,
    primarySeat: SeatView,
    mentionedSeats: SeatView[],
    signal: AbortSignal,
  ): Promise<void> {
    const targets = mentionedSeats.length > 0 ? mentionedSeats : [primarySeat];
    const sess = this.getSessionOrCreate(sessionId);

    for (const seat of targets) {
      if (signal.aborted) break;
      const cfg = this.byokConfigs[seat.harness];
      if (!cfg?.apiKey?.trim()) continue;

      const taskId = `tsk_byok_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
      const runId = `${taskId}_${Date.now()}`;

      this.emit(sessionId, {
        v: 1,
        seq: this.nextSeq(sessionId),
        sessionId,
        type: "task",
        payload: {
          taskId,
          from: "agent://user/console",
          to: seat.seatId,
          goal: userText,
          state: "running",
          sessionId,
          startedAt: new Date().toISOString(),
        },
      });

      this.emit(sessionId, {
        v: 1,
        seq: this.nextSeq(sessionId),
        sessionId,
        type: "event",
        payload: {
          type: "run.started",
          runId,
          taskId,
          seatId: seat.seatId,
        },
      });

      const history: ChatTurnMessage[] = [
        {
          role: "system",
          content: `你是 Orbit Mesh 多 Agent 协作工作台中的「${seat.label || seat.seatId}」（角色: ${seat.role === "lead" ? "科研导师 Leader" : "专业协作 Worker"}，工作区: ${sess.meta.workspace}）。请用简洁清晰的中文回答高校学习/科研问题；适合结构化展示时可使用 Markdown 表格或步骤列表。`,
        },
        ...sess.messages
          .filter((m) => (m.channel === "user" || m.channel === "assistant") && m.text?.trim())
          .slice(-6)
          .map((m) => ({
            role: (m.channel === "user" ? "user" : "assistant") as "user" | "assistant",
            content: m.text || "",
          })),
      ];
      if (history[history.length - 1]?.role !== "user") {
        history.push({ role: "user", content: userText });
      }

      try {
        const res = await streamChatCompletion({
          baseUrl: cfg.baseUrl,
          apiKey: cfg.apiKey,
          model: cfg.model,
          messages: history,
          signal,
          onDelta: (delta) => {
            this.emit(sessionId, {
              v: 1,
              seq: this.nextSeq(sessionId),
              sessionId,
              type: "event",
              payload: {
                type: "text.delta",
                runId,
                text: delta,
                channel: "assistant",
              },
            });
          },
        });

        const surfaceId = `byok-${Date.now()}`;
        const extracted = extractA2uiFromLiveResponse(
          res.text,
          surfaceId,
          seat.label || seat.seatId,
          userText,
        );

        this.emit(sessionId, {
          v: 1,
          seq: this.nextSeq(sessionId),
          sessionId,
          type: "event",
          payload: {
            type: "a2ui.messages",
            runId,
            taskId,
            seatId: seat.seatId,
            surfaceId,
            title: extracted.surfaceTitle,
            messages: extracted.surfaceMessages,
          },
        });

        this.emit(sessionId, {
          v: 1,
          seq: this.nextSeq(sessionId),
          sessionId,
          type: "event",
          payload: {
            type: "run.finished",
            runId,
            status: "ok",
            usage: {
              inputTokens: res.inputTokens,
              outputTokens: res.outputTokens,
              totalTokens: res.inputTokens + res.outputTokens,
              contextUsed: Math.min(
                seat.contextSize ?? 128_000,
                (seat.contextUsed ?? 0) + res.inputTokens + res.outputTokens,
              ),
              contextSize: seat.contextSize ?? 128_000,
            },
          },
        });

        this.emit(sessionId, {
          v: 1,
          seq: this.nextSeq(sessionId),
          sessionId,
          type: "task",
          payload: {
            taskId,
            from: "agent://user/console",
            to: seat.seatId,
            goal: userText,
            state: "done",
            sessionId,
            finishedAt: new Date().toISOString(),
          },
        });
      } catch (err: any) {
        if (signal.aborted) return;
        const message = err?.message || "BYOK 模型调用失败";
        this.emit(sessionId, {
          v: 1,
          seq: this.nextSeq(sessionId),
          sessionId,
          type: "event",
          payload: {
            type: "adapter.warn",
            runId,
            code: "byok.error",
            message: `${seat.label || seat.seatId} 调用失败: ${message}`,
          },
        });
        this.emit(sessionId, {
          v: 1,
          seq: this.nextSeq(sessionId),
          sessionId,
          type: "event",
          payload: {
            type: "run.finished",
            runId,
            status: "failed",
            error: message,
          },
        });
        this.emit(sessionId, {
          v: 1,
          seq: this.nextSeq(sessionId),
          sessionId,
          type: "task",
          payload: {
            taskId,
            from: "agent://user/console",
            to: seat.seatId,
            goal: userText,
            state: "failed",
            sessionId,
            finishedAt: new Date().toISOString(),
          },
        });
      }
    }
  }

  private async executeSandboxScenario(
    sessionId: string,
    userText: string,
    leadSeat: SeatView,
    explicitMentions: string[] | undefined,
    signal: AbortSignal,
  ): Promise<void> {
    const plan = buildScenarioPlan(userText, this.state.seats, explicitMentions);
    const rootTaskId = `tsk_lead_${Date.now()}`;
    const rootRunId = `${rootTaskId}_${Date.now()}`;

    this.emit(sessionId, {
      v: 1,
      seq: this.nextSeq(sessionId),
      sessionId,
      type: "task",
      payload: {
        taskId: rootTaskId,
        from: "agent://user/console",
        to: leadSeat.seatId,
        goal: userText,
        state: "running",
        sessionId,
        startedAt: new Date().toISOString(),
      },
    });

    this.emit(sessionId, {
      v: 1,
      seq: this.nextSeq(sessionId),
      sessionId,
      type: "event",
      payload: {
        type: "run.started",
        runId: rootRunId,
        taskId: rootTaskId,
        seatId: leadSeat.seatId,
      },
    });

    if (!(await this.sleep(Math.round(this.stepDelayMs * 1.3), signal))) return;

    if (plan.leadIntroChunks.length > 0) {
      if (!(await this.streamText(sessionId, rootRunId, plan.leadIntroChunks, signal))) return;
    }

    let approved = true;

    for (let i = 0; i < plan.workerSteps.length; i++) {
      const step = plan.workerSteps[i]!;
      const workerSeat = this.state.seats.find((s) => s.seatId === step.seatId);
      if (!workerSeat || workerSeat.disabled) continue;

      const workerTaskId = `tsk_w${i + 1}_${Date.now()}`;
      const workerRunId = `${workerTaskId}_${Date.now()}`;
      const toolCallId = `tc_${workerTaskId}`;
      const delegateCallId = `del_${workerTaskId}`;

      if (!(await this.sleep(this.stepDelayMs, signal))) return;

      // Record delegation tool call on Lead so post-delegation summary opens a fresh bubble after workers
      this.emit(sessionId, {
        v: 1,
        seq: this.nextSeq(sessionId),
        sessionId,
        type: "event",
        payload: {
          type: "tool.call",
          runId: rootRunId,
          toolCallId: delegateCallId,
          name: "mesh.delegate",
          input: {
            to: workerSeat.label || workerSeat.seatId,
            goal: step.goal,
          },
        },
      });

      this.emit(sessionId, {
        v: 1,
        seq: this.nextSeq(sessionId),
        sessionId,
        type: "task",
        payload: {
          taskId: workerTaskId,
          from: leadSeat.seatId,
          to: workerSeat.seatId,
          goal: step.goal,
          state: "running",
          parentTaskId: rootTaskId,
          sessionId,
          startedAt: new Date().toISOString(),
        },
      });

      this.emit(sessionId, {
        v: 1,
        seq: this.nextSeq(sessionId),
        sessionId,
        type: "event",
        payload: {
          type: "run.started",
          runId: workerRunId,
          taskId: workerTaskId,
          seatId: workerSeat.seatId,
        },
      });

      if (step.requiresApproval) {
        if (!(await this.sleep(this.stepDelayMs, signal))) return;
        const approvalId = `appr_${workerTaskId}`;
        this.emit(sessionId, {
          v: 1,
          seq: this.nextSeq(sessionId),
          sessionId,
          type: "event",
          payload: {
            type: "approval.requested",
            runId: workerRunId,
            approvalId,
            title: step.requiresApproval.title,
            detail: step.requiresApproval.detail,
          },
        });

        const decision = await this.waitForApproval(approvalId, signal);
        if (signal.aborted) return;
        approved = decision === "allow";
        if (!(await this.sleep(Math.round(this.stepDelayMs * 1.3), signal))) return;
      }

      if (approved || !step.requiresApproval) {
        if (!(await this.sleep(this.stepDelayMs, signal))) return;
        this.emit(sessionId, {
          v: 1,
          seq: this.nextSeq(sessionId),
          sessionId,
          type: "event",
          payload: {
            type: "tool.call",
            runId: workerRunId,
            toolCallId,
            name: step.toolName,
            input: step.toolInput,
          },
        });

        if (!(await this.sleep(Math.round(this.stepDelayMs * 2.0), signal))) return;
        this.emit(sessionId, {
          v: 1,
          seq: this.nextSeq(sessionId),
          sessionId,
          type: "event",
          payload: {
            type: "tool.result",
            runId: workerRunId,
            toolCallId,
            name: step.toolName,
            ok: true,
            output: step.toolOutput,
          },
        });

        if (!(await this.sleep(Math.round(this.stepDelayMs * 0.7), signal))) return;
        if (!(await this.streamText(sessionId, workerRunId, step.replyChunks, signal))) return;

        if (step.report) {
          this.emit(sessionId, {
            v: 1,
            seq: this.nextSeq(sessionId),
            sessionId,
            type: "event",
            payload: {
              type: "report",
              runId: workerRunId,
              report: step.report,
            },
          });
        }
      } else {
        if (
          !(await this.streamText(
            sessionId,
            workerRunId,
            ["已遵循你的审批拒绝指令：跳过脚本执行，切换为基于文献的理论基线估算。"],
            signal,
          ))
        ) {
          return;
        }
      }

      const wInput = 1_150 + i * 240;
      const wOutput = 420 + i * 110;
      const wCacheRead = Math.round(wInput * 0.42);
      const wDurationMs = 1_850 + i * 380;
      this.emit(sessionId, {
        v: 1,
        seq: this.nextSeq(sessionId),
        sessionId,
        type: "event",
        payload: {
          type: "run.finished",
          runId: workerRunId,
          status: "ok",
          usage: {
            inputTokens: wInput,
            outputTokens: wOutput,
            cacheReadTokens: wCacheRead,
            totalTokens: wInput + wOutput,
            durationMs: wDurationMs,
            contextUsed: Math.min(
              workerSeat.contextSize ?? 128_000,
              (workerSeat.contextUsed ?? 0) + wInput + wOutput,
            ),
            contextSize: workerSeat.contextSize ?? 128_000,
          },
        },
      });

      this.emit(sessionId, {
        v: 1,
        seq: this.nextSeq(sessionId),
        sessionId,
        type: "task",
        payload: {
          taskId: workerTaskId,
          from: leadSeat.seatId,
          to: workerSeat.seatId,
          goal: step.goal,
          state: "done",
          parentTaskId: rootTaskId,
          sessionId,
          finishedAt: new Date().toISOString(),
        },
      });

      this.emit(sessionId, {
        v: 1,
        seq: this.nextSeq(sessionId),
        sessionId,
        type: "event",
        payload: {
          type: "tool.result",
          runId: rootRunId,
          toolCallId: delegateCallId,
          name: "mesh.delegate",
          ok: true,
          output: {
            seat: workerSeat.label || workerSeat.seatId,
            status: approved || !step.requiresApproval ? "done" : "dry_run",
          },
        },
      });
    }

    // Lead final aggregation + A2UI card
    const summary = plan.buildLeadSummary(approved);
    if (!(await this.sleep(Math.round(this.stepDelayMs * 1.4), signal))) return;
    if (!(await this.streamText(sessionId, rootRunId, summary.chunks, signal))) return;

    if (!(await this.sleep(Math.round(this.stepDelayMs * 0.9), signal))) return;
    this.emit(sessionId, {
      v: 1,
      seq: this.nextSeq(sessionId),
      sessionId,
      type: "event",
      payload: {
        type: "a2ui.messages",
        runId: rootRunId,
        taskId: rootTaskId,
        seatId: leadSeat.seatId,
        surfaceId: summary.surfaceId,
        title: summary.surfaceTitle,
        messages: summary.messages,
      },
    });

    this.emit(sessionId, {
      v: 1,
      seq: this.nextSeq(sessionId),
      sessionId,
      type: "event",
      payload: {
        type: "report",
        runId: rootRunId,
        report: summary.report,
      },
    });

    const leadIn = 1_680;
    const leadOut = 640;
    const leadCacheRead = Math.round(leadIn * 0.45);
    this.emit(sessionId, {
      v: 1,
      seq: this.nextSeq(sessionId),
      sessionId,
      type: "event",
      payload: {
        type: "run.finished",
        runId: rootRunId,
        status: "ok",
        usage: {
          inputTokens: leadIn,
          outputTokens: leadOut,
          cacheReadTokens: leadCacheRead,
          totalTokens: leadIn + leadOut,
          durationMs: 2_600,
          contextUsed: Math.min(
            leadSeat.contextSize ?? 200_000,
            (leadSeat.contextUsed ?? 0) + leadIn + leadOut,
          ),
          contextSize: leadSeat.contextSize ?? 200_000,
        },
      },
    });

    this.emit(sessionId, {
      v: 1,
      seq: this.nextSeq(sessionId),
      sessionId,
      type: "task",
      payload: {
        taskId: rootTaskId,
        from: "agent://user/console",
        to: leadSeat.seatId,
        goal: userText,
        state: "done",
        sessionId,
        finishedAt: new Date().toISOString(),
      },
    });
  }

  private async runA2uiAction(
    sessionId: string,
    payload: {
      surfaceId: string;
      name: string;
      sourceComponentId: string;
      context?: Record<string, unknown>;
      targetSeatId?: string;
      clientMsgId?: string;
    },
  ): Promise<void> {
    const ctrl = new AbortController();
    this.activeControllers.set(sessionId, ctrl);
    const signal = ctrl.signal;

    const targetSeat =
      (payload.targetSeatId &&
        this.state.seats.find((s) => s.seatId === payload.targetSeatId && !s.disabled)) ||
      this.state.seats.find((s) => s.role === "lead" && !s.disabled) ||
      this.state.seats[0];

    if (!targetSeat) return;

    const taskId = `tsk_act_${Date.now()}`;
    const runId = `${taskId}_${Date.now()}`;

    this.emit(sessionId, {
      v: 1,
      seq: this.nextSeq(sessionId),
      sessionId,
      type: "task",
      payload: {
        taskId,
        from: "agent://user/console",
        to: targetSeat.seatId,
        goal: `A2UI Action: ${payload.name}`,
        state: "running",
        sessionId,
        startedAt: new Date().toISOString(),
      },
    });

    this.emit(sessionId, {
      v: 1,
      seq: this.nextSeq(sessionId),
      sessionId,
      type: "event",
      payload: {
        type: "run.started",
        runId,
        taskId,
        seatId: targetSeat.seatId,
      },
    });

    if (!(await this.sleep(this.stepDelayMs, signal))) return;

    let replyText = "";
    let nextSurfaceId = `${payload.surfaceId}-next-${Date.now()}`;
    let nextSurfaceTitle = "A2UI 交互响应面板";
    let nextMessages: A2uiWireMessage[] = [];
    let report: AgentReport | undefined;

    switch (payload.name) {
      case "generate_bib_checklist": {
        replyText =
          "已为你整理 **RAG 综述核心参考文献核验清单**（含近年代表作与防幻觉引文锚点规则）：";
        nextSurfaceTitle = "BibTeX 引文核验清单";
        nextMessages = buildActionFollowupCard(
          nextSurfaceId,
          "BibTeX 引文核验与精读清单",
          "文献速读-DSH 已校验作者、年份与实验指标对应关系",
          [
            "1. **Lewis et al. (NeurIPS 2020)** — *Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks*（开山基线）",
            "2. **Gao et al. (2024)** — *Retrieval-Augmented Generation for Large Language Models: A Survey*（Naive / Advanced / Modular RAG 三范式）",
            "3. **Asai et al. (ICLR 2024)** — *Self-RAG: Learning to Retrieve, Generate, and Critique through Self-Reflection*（自省式检索校验）",
          ].join("\n"),
          [
            {
              id: "btn_plan_after_bib",
              label: "导出 4 周开题实验时间表",
              eventName: "export_study_plan",
              variant: "primary",
              context: { track: "rag-eval" },
            },
          ],
          "check",
        );
        break;
      }
      case "export_study_plan": {
        replyText = "已生成 **4 周 RAG 科研开题推进计划**，可直接照表推进里程碑：";
        nextSurfaceTitle = "4 周开题实验时间表";
        nextMessages = buildActionFollowupCard(
          nextSurfaceId,
          "4 周开题与基线实验里程碑",
          "按周拆解文献精读、基线复现与消融实验",
          [
            "| 周次 | 目标交付 | 验收标准 |",
            "| --- | --- | --- |",
            "| Week 1 | 完成 15 篇核心论文矩阵 | 输出方法优缺点对比表 |",
            "| Week 2 | 跑通 BM25 + BGE-M3 混合检索 | Recall@5 >= 82% |",
            "| Week 3 | 引入 CrossEncoder 重排与消融 | Faithfulness >= 0.90 |",
            "| Week 4 | 撰写开题报告初稿与答辩 PPT | 完成端到端 Demo 录制 |",
          ].join("\n"),
          [],
          "calendarToday",
        );
        break;
      }
      case "apply_code_patches": {
        replyText = "已为你生成 `train_loop.py` 修复 Diff，并更新诊断单状态：";
        nextSurfaceTitle = "train_loop.py 修复 Diff 与复核";
        nextMessages = buildCodeReviewCard(nextSurfaceId, true);
        report = {
          status: "done",
          summary: "已修复 train_loop.py 数据泄露、梯度裁剪与随机种子固定问题",
          evidence: ["先 train_test_split 再 fit_transform", "新增 clip_grad_norm_(..., 1.0)"],
          artifacts: [{ path: "patches/train_loop_fix.diff", kind: "diff" }],
          confidence: "high",
        };
        break;
      }
      case "generate_ablation_plan": {
        replyText = "已生成 4 组 **课程实验消融对照矩阵**，可直接附在实验报告中：";
        nextSurfaceTitle = "消融实验对照矩阵";
        nextMessages = buildActionFollowupCard(
          nextSurfaceId,
          "ML 课程大作业消融实验设计",
          "控制 3 组随机种子（42 / 1024 / 2026）汇报均值与标准差",
          [
            "| 实验编号 | 改动项 | 预期观察指标 |",
            "| --- | --- | --- |",
            "| Exp-0 | 原始基线（修复前） | Val Acc 虚高（存在泄露） |",
            "| Exp-1 | 仅在训练集拟合 Scaler | 消除评估偏差，基线真实可信 |",
            "| Exp-2 | 增加 Grad Clip (1.0) | Loss 曲线方差收敛更平滑 |",
            "| Exp-3 | 固定全链路 Seed x3 | 提供可复现统计显著性 |",
          ].join("\n"),
          [],
          "settings",
        );
        break;
      }
      case "checkin_day1": {
        replyText = "Day 1 打卡成功！已更新你的 **7 天期末冲刺作战看板** 进度：";
        nextSurfaceTitle = "7 天期末冲刺进度更新";
        nextMessages = buildExamSprintCard(nextSurfaceId, 1);
        break;
      }
      case "generate_mock_quiz": {
        replyText = "已根据 Day 1 操作系统考点为你生成 2 道高频随堂自测题：";
        nextSurfaceTitle = "Day 1 操作系统高频自测";
        nextMessages = buildActionFollowupCard(
          nextSurfaceId,
          "Day 1 随堂自测（OS 内存与死锁）",
          "作答后可在下方输入框直接回复答案让导师批改",
          [
            "**Q1**：某系统采用 32 位虚拟地址、4KB 页大小与二级页表，若每个页表项占 4B，进程最大虚拟空间对应的页目录项数是多少？",
            "",
            "**Q2**：在银行家算法中，若某时刻系统处于安全状态，是否一定不会发生死锁？请简述原因。",
          ].join("\n"),
          [
            {
              id: "btn_checkin_after_quiz",
              label: "做完了，标记 Day 1 打卡",
              eventName: "checkin_day1",
              variant: "primary",
              context: { day: 1 },
            },
          ],
          "help",
        );
        break;
      }
      default: {
        const topic = String(payload.context?.topic || "当前任务");
        replyText = `已响应交互操作 **${payload.name}**，为你展开「${topic}」的下一步执行细节：`;
        nextSurfaceTitle = `后续执行面板 (${payload.name})`;
        nextMessages = buildActionFollowupCard(
          nextSurfaceId,
          `操作结果：${payload.name}`,
          `来自席位 ${targetSeat.label || targetSeat.seatId}`,
          [
            `1. **目标主题**：${topic}`,
            "2. **执行建议**：已拆分为最小可验证步骤，你可以继续在输入框 `@` 指定任意成员追问细节或上传文件。",
          ].join("\n"),
          [],
          "check",
        );
        break;
      }
    }

    if (!(await this.streamText(sessionId, runId, [replyText], signal))) return;

    if (nextMessages.length > 0) {
      if (!(await this.sleep(Math.round(this.stepDelayMs * 0.7), signal))) return;
      this.emit(sessionId, {
        v: 1,
        seq: this.nextSeq(sessionId),
        sessionId,
        type: "event",
        payload: {
          type: "a2ui.messages",
          runId,
          taskId,
          seatId: targetSeat.seatId,
          surfaceId: nextSurfaceId,
          title: nextSurfaceTitle,
          messages: nextMessages,
        },
      });
    }

    if (report) {
      this.emit(sessionId, {
        v: 1,
        seq: this.nextSeq(sessionId),
        sessionId,
        type: "event",
        payload: {
          type: "report",
          runId,
          report,
        },
      });
    }

    this.emit(sessionId, {
      v: 1,
      seq: this.nextSeq(sessionId),
      sessionId,
      type: "event",
      payload: {
        type: "run.finished",
        runId,
        status: "ok",
        usage: {
          inputTokens: 420,
          outputTokens: 310,
          cacheReadTokens: 180,
          totalTokens: 730,
          durationMs: 1_250,
          contextUsed: Math.min(
            targetSeat.contextSize ?? 128_000,
            (targetSeat.contextUsed ?? 0) + 730,
          ),
          contextSize: targetSeat.contextSize ?? 128_000,
        },
      },
    });

    this.emit(sessionId, {
      v: 1,
      seq: this.nextSeq(sessionId),
      sessionId,
      type: "task",
      payload: {
        taskId,
        from: "agent://user/console",
        to: targetSeat.seatId,
        goal: `A2UI Action: ${payload.name}`,
        state: "done",
        sessionId,
        finishedAt: new Date().toISOString(),
      },
    });

    if (this.activeControllers.get(sessionId) === ctrl) {
      this.activeControllers.delete(sessionId);
    }
  }
}
