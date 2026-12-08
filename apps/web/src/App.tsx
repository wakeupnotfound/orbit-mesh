import React, { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { A2uiSurface, type ReactCatalogComponent } from "@a2ui/react";
import {
  Catalog,
  MessageProcessor,
  basicCatalog,
  type ActionPayload,
  type ProcessableMessage,
} from "@a2ui/web_core/v1_0";
import { ORBIT_CONSOLE_SURFACE_ID } from "@orbit/a2ui";
import type { A2uiSurfaceState, SessionMeta } from "@orbit/protocol";
import {
  initialStoreState,
  reduceAction,
  type ChatMessage,
} from "./state/reduce.js";
import { WsTransport } from "./transport/ws.js";
import { StandaloneEngine } from "./standalone/engine.js";
import type {
  HarnessVisualInfo,
  SeatView,
  ServerFrame,
  Transport,
} from "./transport/types.js";
import { orbitCatalog } from "./a2ui/catalog.js";
import {
  OrbitWorkspaceProvider,
  type OrbitRuntimeMode,
  type OrbitThemeMode,
  type OrbitWorkspaceContextValue,
} from "./a2ui/context.js";
import { ensureA2uiRuntimeInitialized } from "./a2ui/A2uiSurfaceCard.js";
import {
  buildOrbitConsoleDataUpdateMessage,
  buildOrbitConsoleInitMessages,
} from "./a2ui/workspaceSurface.js";
import type { ConfirmOptions, ToastItem } from "./components/FeedbackOverlay.js";
import {
  STANDALONE_DEMO_GIT_STATUS,
  type DevWorkbenchTab,
  type GitStatusResult,
} from "./components/devWorkbenchTypes.js";
import {
  clampInnerSize,
  clampPanelWidth,
  DEFAULT_PANEL_LAYOUT,
  loadPanelLayout,
  reorderPanels,
  savePanelLayout,
  type PanelLayoutState,
  type ResizablePanelId,
  type WorkspacePanelId,
} from "./components/panelLayout.js";

const THEME_STORAGE_KEY = "orbit.theme";

// F7: on macOS the native title bar is hidden (Overlay), so the app header doubles as
// window chrome — it needs a traffic-light inset and a drag region.
const IS_TAURI =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export const App: React.FC = () => {
  ensureA2uiRuntimeInitialized();

  const queryParams = new URLSearchParams(
    typeof window !== "undefined" ? window.location.search : "",
  );
  const urlToken = queryParams.get("t");
  const typingParam = queryParams.get("typing");
  const modeParam = queryParams.get("mode");
  const forceStandalone =
    import.meta.env.VITE_STANDALONE === "1" || modeParam === "sandbox";

  const [theme, setTheme] = useState<OrbitThemeMode>(() => {
    if (typeof window === "undefined") return "dark";
    try {
      return window.localStorage.getItem(THEME_STORAGE_KEY) === "light" ? "light" : "dark";
    } catch {
      return "dark";
    }
  });

  // Smooth typing defaults to true, debugging bypass via ?typing=off
  const [smoothTyping] = useState<boolean>(typingParam !== "off");

  const [authExpired, setAuthExpired] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [settingsInitialHarness, setSettingsInitialHarness] = useState<string | null>(null);
  const [isNewSessionModalOpen, setIsNewSessionModalOpen] = useState(false);
  const [currentToken, setCurrentToken] = useState<string>(urlToken || "");
  const [, setSurfaceRevision] = useState(0);
  const [showLeftPanel, setShowLeftPanel] = useState<boolean>(true);
  const [showRightPanel, setShowRightPanel] = useState<boolean>(true);
  const [showDevPanel, setShowDevPanel] = useState<boolean>(false);
  const [devPanelTab, setDevPanelTab] = useState<DevWorkbenchTab>("diff");
  const [devPanelExpanded, setDevPanelExpanded] = useState<boolean>(false);
  const [panelLayout, setPanelLayout] = useState<PanelLayoutState>(() => loadPanelLayout());
  const [draggingPanelId, setDraggingPanelId] = useState<WorkspacePanelId | null>(null);
  const [gitStatus, setGitStatus] = useState<GitStatusResult | null>(null);

  useEffect(() => {
    savePanelLayout(panelLayout);
  }, [panelLayout]);

  const handleResizePanel = (panel: ResizablePanelId, deltaPx: number) => {
    if (panel === "dev") setDevPanelExpanded(false);
    setPanelLayout((prev) => {
      const viewportW = typeof window !== "undefined" ? window.innerWidth : undefined;
      let otherWidth = 0;
      if (showLeftPanel && panel !== "sessions") otherWidth += prev.widths.sessions;
      if (showDevPanel && panel !== "dev") otherWidth += prev.widths.dev;
      if (showRightPanel && panel !== "members") otherWidth += prev.widths.members;
      const nextWidth = clampPanelWidth(
        panel,
        prev.widths[panel] + deltaPx,
        viewportW,
        otherWidth
      );
      if (nextWidth === prev.widths[panel]) return prev;
      return {
        ...prev,
        widths: {
          ...prev.widths,
          [panel]: nextWidth,
        },
      };
    });
  };

  const handleResetPanelSize = (panel: ResizablePanelId) => {
    if (panel === "dev") setDevPanelExpanded(false);
    setPanelLayout((prev) => ({
      ...prev,
      widths: {
        ...prev.widths,
        [panel]: DEFAULT_PANEL_LAYOUT.widths[panel],
      },
    }));
  };

  const handleResizeInnerPanel = (
    kind: "diffFilesHeight" | "fileTreeWidth",
    deltaPx: number
  ) => {
    setPanelLayout((prev) => ({
      ...prev,
      [kind]: clampInnerSize(kind, prev[kind] + deltaPx),
    }));
  };

  const handleResetInnerPanelSize = (kind: "diffFilesHeight" | "fileTreeWidth") => {
    setPanelLayout((prev) => ({
      ...prev,
      [kind]: DEFAULT_PANEL_LAYOUT[kind],
    }));
  };

  const handleReorderPanels = (
    source: WorkspacePanelId,
    target: WorkspacePanelId
  ) => {
    setPanelLayout((prev) => ({
      ...prev,
      order: reorderPanels(prev.order, source, target),
    }));
  };

  const handleResetPanelLayout = () => {
    setDevPanelExpanded(false);
    setPanelLayout({
      order: [...DEFAULT_PANEL_LAYOUT.order],
      widths: { ...DEFAULT_PANEL_LAYOUT.widths },
      diffFilesHeight: DEFAULT_PANEL_LAYOUT.diffFilesHeight,
      fileTreeWidth: DEFAULT_PANEL_LAYOUT.fileTreeWidth,
    });
  };

  const handleToggleDevExpanded = (nextExpanded: boolean) => {
    setDevPanelExpanded(nextExpanded);
    setPanelLayout((prev) => {
      const viewportW = typeof window !== "undefined" ? window.innerWidth : 1440;
      const expandedW = clampPanelWidth("dev", Math.round(viewportW * 0.62), viewportW);
      return {
        ...prev,
        widths: {
          ...prev.widths,
          dev: nextExpanded ? expandedW : DEFAULT_PANEL_LAYOUT.widths.dev,
        },
      };
    });
  };
  const [isCompacting, setIsCompacting] = useState<boolean>(false);
  const [composerDraft, setComposerDraft] = useState<{
    text: string;
    seq: number;
    append?: boolean;
  } | null>(null);

  const [sessions, setSessions] = useState<SessionMeta[]>([]);
  const [currentSessionId, setCurrentSessionId] = useState<string>("");
  const [currentWorkspace, setCurrentWorkspace] = useState<string>("");

  const [state, dispatch] = useReducer(reduceAction, initialStoreState);
  const transportRef = useRef<Transport | null>(null);
  const standaloneEngineRef = useRef<StandaloneEngine | null>(null);
  const [runtimeMode, setRuntimeMode] = useState<OrbitRuntimeMode>(() =>
    forceStandalone ? "standalone" : "detecting",
  );
  const [hasByokConfigured, setHasByokConfigured] = useState(false);
  const [thinkingSeconds, setThinkingSeconds] = useState(0);

  const ensureStandaloneEngine = (): StandaloneEngine => {
    if (!standaloneEngineRef.current) {
      standaloneEngineRef.current = new StandaloneEngine();
    }
    return standaloneEngineRef.current;
  };

  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [confirmDialog, setConfirmDialog] = useState<ConfirmOptions | null>(null);
  const confirmResolverRef = useRef<((confirmed: boolean) => void) | null>(null);

  const dismissToast = (id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  };

  const notify = (toast: Omit<ToastItem, "id">) => {
    const id = `toast_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [...prev.slice(-3), { ...toast, id }]);
    const ttl = toast.type === "error" ? 5000 : 3200;
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, ttl);
  };

  const requestConfirm = (opts: ConfirmOptions): Promise<boolean> => {
    if (confirmResolverRef.current) {
      confirmResolverRef.current(false);
    }
    setConfirmDialog(opts);
    return new Promise<boolean>((resolve) => {
      confirmResolverRef.current = resolve;
    });
  };

  const resolveConfirm = (confirmed: boolean) => {
    setConfirmDialog(null);
    const resolver = confirmResolverRef.current;
    confirmResolverRef.current = null;
    resolver?.(confirmed);
  };

  useEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.classList.remove("a2ui-dark", "a2ui-light");
    root.classList.add(theme === "light" ? "a2ui-light" : "a2ui-dark");
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {}
  }, [theme]);

  // Forward uncaught browser errors & promise rejections to server logger when connected
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (runtimeMode !== "server") return;
    const token = currentToken || urlToken;
    if (!token) return;

    let windowStart = Date.now();
    let sentInWindow = 0;

    const sendClientError = (source: string, message: string, meta?: Record<string, unknown>) => {
      const now = Date.now();
      if (now - windowStart > 10_000) {
        windowStart = now;
        sentInWindow = 0;
      }
      if (sentInWindow >= 10) return;
      sentInWindow += 1;

      void fetch("/api/logs/client", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          level: "error",
          category: "client",
          source,
          sessionId: currentSessionId || undefined,
          message: message.slice(0, 1000),
          meta,
        }),
      }).catch(() => {});
    };

    const onError = (ev: ErrorEvent) => {
      const msg = ev.message || (ev.error instanceof Error ? ev.error.message : "Unhandled error");
      sendClientError("window.onerror", msg, {
        filename: ev.filename,
        lineno: ev.lineno,
        colno: ev.colno,
      });
    };

    const onUnhandledRejection = (ev: PromiseRejectionEvent) => {
      const reason = ev.reason;
      const msg =
        reason instanceof Error
          ? `${reason.name}: ${reason.message}`
          : typeof reason === "string"
            ? reason
            : "Unhandled promise rejection";
      sendClientError("unhandledrejection", msg);
    };

    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onUnhandledRejection);
    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onUnhandledRejection);
    };
  }, [runtimeMode, currentToken, urlToken, currentSessionId]);

  const hasBusyMembers =
    Boolean(state.isSubmitting) ||
    Object.values(state.seats).some(
      (s) => s.status === "working" || s.status === "waiting",
    );

  // Active thinking timer ticker
  useEffect(() => {
    let timer: NodeJS.Timeout | undefined;
    if (hasBusyMembers && state.activeRunStartedAt) {
      setThinkingSeconds((Date.now() - state.activeRunStartedAt) / 1000);
      timer = setInterval(() => {
        setThinkingSeconds(
          (Date.now() - (state.activeRunStartedAt || Date.now())) / 1000,
        );
      }, 100);
    } else {
      setThinkingSeconds(0);
    }
    return () => {
      if (timer) clearInterval(timer);
    };
  }, [hasBusyMembers, state.activeRunStartedAt]);

  const fetchGitStatus = async () => {
    if (runtimeMode === "detecting") return;
    if (forceStandalone || runtimeMode === "standalone") {
      setGitStatus(STANDALONE_DEMO_GIT_STATUS);
      return;
    }
    const token = currentToken || urlToken;
    if (!token) return;
    try {
      const qs = new URLSearchParams(
        currentSessionId ? { session: currentSessionId } : {},
      );
      const res = await fetch(`/api/workspace/git/status?${qs.toString()}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return;
      const data = (await res.json()) as GitStatusResult;
      if (data && typeof data.isGitRepo === "boolean") {
        setGitStatus(data);
      }
    } catch {}
  };

  const prevBusyRef = useRef<boolean>(false);
  useEffect(() => {
    if (prevBusyRef.current && !hasBusyMembers) {
      void fetchGitStatus();
    }
    prevBusyRef.current = hasBusyMembers;
  }, [hasBusyMembers, runtimeMode, currentToken, currentSessionId]);

  useEffect(() => {
    if (runtimeMode === "detecting") return;
    void fetchGitStatus();
  }, [runtimeMode, currentToken, currentSessionId, currentWorkspace, showDevPanel]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "d") {
        e.preventDefault();
        setShowDevPanel((v) => !v);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const fetchSessions = async () => {
    if (runtimeMode === "standalone") {
      const engine = ensureStandaloneEngine();
      setSessions(engine.listSessions(false));
      return;
    }
    try {
      const res = await fetch("/api/sessions");
      if (res.ok) {
        const data = await res.json();
        if (data.sessions && Array.isArray(data.sessions)) {
          setSessions(data.sessions);
        }
      }
    } catch {}
  };

  const [availableHarnesses, setAvailableHarnesses] = useState<string[]>([]);
  const [harnessesInfo, setHarnessesInfo] = useState<HarnessVisualInfo[]>([]);

  const getOriginHeader = () =>
    typeof window !== "undefined" && window.location.origin
      ? window.location.origin
      : "http://127.0.0.1:53292";

  const activateStandalone = (opts?: { initSession?: boolean; syncSeats?: boolean }) => {
    const engine = ensureStandaloneEngine();
    setRuntimeMode("standalone");
    setAvailableHarnesses(engine.getAvailableHarnesses());
    setHarnessesInfo(engine.getHarnessVisuals());
    setHasByokConfigured(engine.hasByokConfigured());
    setSessions(engine.listSessions(false));
    const active = engine.getActiveSession();
    if (opts?.initSession || !currentSessionId) {
      setCurrentSessionId(active.id);
      setCurrentWorkspace(active.workspace);
    }
    if (opts?.syncSeats) {
      let nextSeq = state.lastSeq;
      for (const seat of engine.getSeats()) {
        nextSeq += 1;
        dispatch({
          kind: "frame",
          frame: { v: 1, seq: nextSeq, type: "seat", payload: seat },
        });
      }
    }
  };

  const fetchBootstrap = async (opts?: { initSession?: boolean; syncSeats?: boolean }): Promise<boolean> => {
    if (forceStandalone || runtimeMode === "standalone") {
      activateStandalone(opts);
      return true;
    }
    const ctrl = new AbortController();
    const timeout = setTimeout(() => ctrl.abort(), 2500);
    try {
      const res = await fetch("/api/bootstrap", {
        headers: { Origin: getOriginHeader() },
        signal: ctrl.signal,
      });
      const contentType = res.headers.get("content-type") || "";
      if (!res.ok || !contentType.includes("application/json")) {
        return false;
      }
      const data = await res.json();
      if (!data || typeof data.token !== "string") {
        return false;
      }
      setRuntimeMode("server");
      if (data.token) {
        setCurrentToken(data.token);
      }
      if (Array.isArray(data.harnesses)) {
        setAvailableHarnesses(data.harnesses);
      }
      if (Array.isArray(data.sessions)) {
        setSessions(data.sessions);
      }
      if (opts?.initSession && data.activeSession) {
        setCurrentSessionId(data.activeSession.id);
        setCurrentWorkspace(data.activeSession.workspace);
      }
      if (opts?.syncSeats && Array.isArray(data.seats)) {
        let nextSeq = state.lastSeq;
        for (const seat of data.seats as SeatView[]) {
          nextSeq += 1;
          dispatch({
            kind: "frame",
            frame: { v: 1, seq: nextSeq, type: "seat", payload: seat },
          });
        }
      }
      return true;
    } catch {
      return false;
    } finally {
      clearTimeout(timeout);
    }
  };

  const getAuthHeaders = (extra?: Record<string, string>) => {
    const headers: Record<string, string> = { ...(extra ?? {}) };
    const token = currentToken || urlToken;
    if (token && token !== "auto") {
      headers["Authorization"] = `Bearer ${token}`;
    }
    return headers;
  };

  const fetchHarnessesInfo = async () => {
    if (forceStandalone || runtimeMode === "standalone") {
      const engine = ensureStandaloneEngine();
      setHarnessesInfo(engine.getHarnessVisuals());
      setHasByokConfigured(engine.hasByokConfigured());
      return;
    }
    try {
      const res = await fetch("/api/harnesses", { headers: getAuthHeaders() });
      if (!res.ok) return;
      const contentType = res.headers.get("content-type") || "";
      if (!contentType.includes("application/json")) return;
      const data = await res.json();
      if (Array.isArray(data.harnesses)) {
        const mapped: HarnessVisualInfo[] = data.harnesses.map((h: any) => ({
          id: String(h.id),
          name: typeof h.name === "string" ? h.name : undefined,
          configured: Boolean(h.configured),
          status:
            h.status === "ok" || h.status === "missing" || h.status === "error"
              ? h.status
              : undefined,
          disabled: Boolean(h.disabled),
        }));
        setHarnessesInfo(mapped);
      }
    } catch {}
  };

  useEffect(() => {
    let cancelled = false;
    const init = async () => {
      if (forceStandalone) {
        activateStandalone({ initSession: true });
        return;
      }
      const ok = await fetchBootstrap({ initSession: true });
      if (cancelled) return;
      if (ok) {
        await fetchHarnessesInfo();
      } else {
        activateStandalone({ initSession: true });
      }
    };
    void init();
    return () => {
      cancelled = true;
    };
  }, []);

  // Connect Transport (Standalone browser sandbox OR WebSocket server)
  useEffect(() => {
    if (runtimeMode === "detecting") return;

    if (runtimeMode === "standalone") {
      const engine = ensureStandaloneEngine();
      const targetSession = currentSessionId || engine.getActiveSession().id;
      const localTransport = engine.createTransport(targetSession);
      transportRef.current = localTransport;

      const unsub = localTransport.onFrame((frame: ServerFrame) => {
        dispatch({ kind: "frame", frame });
        if (frame.type === "snapshot" && frame.payload.workspace) {
          setCurrentWorkspace(frame.payload.workspace);
        }
        if (
          frame.type === "event" &&
          frame.payload.type === "run.finished"
        ) {
          setSessions(engine.listSessions(false));
        }
      });

      localTransport.connect();

      return () => {
        unsub();
        localTransport.disconnect();
      };
    }

    const loc = window.location;
    const wsProtocol = loc.protocol === "https:" ? "wss:" : "ws:";
    const wsHost = loc.host || "127.0.0.1:53292";
    const token = currentToken || urlToken || "auto";
    const sessParam = currentSessionId
      ? `&session=${encodeURIComponent(currentSessionId)}`
      : "";
    const wsUrl = `${wsProtocol}//${wsHost}/ws?t=${token}${sessParam}`;
    const wsTransport = new WsTransport(wsUrl);
    wsTransport.onAuthFailed = () => {
      setAuthExpired(true);
    };

    transportRef.current = wsTransport;

    const unsub = wsTransport.onFrame((frame: ServerFrame) => {
      dispatch({ kind: "frame", frame });
      if (frame.type === "snapshot" && frame.payload.workspace) {
        setCurrentWorkspace(frame.payload.workspace);
      }
    });

    wsTransport.connect();

    return () => {
      unsub();
      wsTransport.disconnect();
    };
  }, [runtimeMode, currentToken, currentSessionId]);

  const handleSelectSession = (sessionId: string) => {
    if (sessionId === currentSessionId) return;
    dispatch({ kind: "switch_session", sessionId });
    setCurrentSessionId(sessionId);
    const found = sessions.find((s) => s.id === sessionId);
    if (found) {
      setCurrentWorkspace(found.workspace);
    }
  };

  const handleSessionCreated = (newSession: SessionMeta) => {
    setSessions((prev) => [newSession, ...prev.filter((s) => s.id !== newSession.id)]);
    setCurrentSessionId(newSession.id);
    setCurrentWorkspace(newSession.workspace);
  };

  const handleRenameSession = async (sessionId: string, newTitle: string) => {
    try {
      if (runtimeMode === "standalone") {
        await ensureStandaloneEngine().renameSession(sessionId, newTitle);
      } else {
        const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: newTitle }),
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.error || "重命名会话失败");
        }
      }
      setSessions((prev) =>
        prev.map((s) => (s.id === sessionId ? { ...s, title: newTitle } : s)),
      );
      notify({ type: "success", message: `已将群聊重命名为「${newTitle}」` });
    } catch (err: any) {
      notify({ type: "error", message: err?.message || "重命名会话失败" });
    }
  };

  const handleArchiveSession = async (sessionId: string) => {
    const targetTitle = sessions.find((s) => s.id === sessionId)?.title || sessionId;
    try {
      if (runtimeMode === "standalone") {
        const engine = ensureStandaloneEngine();
        await engine.archiveSession(sessionId);
        const remaining = engine.listSessions(false);
        setSessions(remaining);
        if (currentSessionId === sessionId && remaining.length > 0) {
          handleSelectSession(remaining[0]!.id);
        }
        notify({ type: "success", message: `已归档群聊「${targetTitle}」` });
        return;
      }
      const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || "归档会话失败");
      }
      const remaining = sessions.filter((s) => s.id !== sessionId);
      setSessions(remaining);
      if (currentSessionId === sessionId && remaining.length > 0) {
        handleSelectSession(remaining[0]!.id);
      }
      notify({ type: "success", message: `已归档群聊「${targetTitle}」` });
    } catch (err: any) {
      notify({ type: "error", message: err?.message || "归档会话失败" });
    }
  };

  const handleResetSeatMemory = async (seatId: string) => {
    const seatName = state.seats[seatId]?.label || seatId.split("/").pop() || seatId;
    if (runtimeMode === "standalone") {
      await ensureStandaloneEngine().resetSeatMemory(seatId);
      notify({ type: "success", message: `已清空 ${seatName} 的记忆与上下文` });
      return;
    }
    const token = currentToken || urlToken || "auto";
    const res = await fetch(`/api/seats/${encodeURIComponent(seatId)}/reset?t=${token}`, {
      method: "POST",
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      const msg = err.error || "重置失败";
      notify({ type: "error", message: msg });
      throw new Error(msg);
    }
    notify({ type: "success", message: `已清空 ${seatName} 的记忆与上下文` });
  };

  const handleApprovalRespond = (
    approvalId: string,
    optionId: "allow" | "reject",
  ) => {
    transportRef.current?.send({
      v: 1,
      type: "approval",
      payload: { approvalId, optionId },
    });
  };

  const handleAddSeat = async (seat: {
    seatId: string;
    harness: string;
    cwd: string;
    role: "lead" | "worker";
    label?: string;
  }) => {
    if (runtimeMode === "standalone") {
      try {
        await ensureStandaloneEngine().addSeat(seat);
        const displayName = seat.label || seat.seatId.split("/").pop() || seat.seatId;
        notify({ type: "success", message: `已将 ${displayName} 拉入群聊` });
        return;
      } catch (err: any) {
        const msg = err?.message || "拉入成员失败";
        notify({ type: "error", message: msg });
        throw err;
      }
    }
    const token = currentToken || urlToken || "auto";
    const res = await fetch(`/api/seats?t=${token}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(seat),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: "拉入成员失败" }));
      const msg = err.hint ? `${err.error || "拉入成员失败"}：${err.hint}` : (err.error || "拉入成员失败");
      notify({ type: "error", message: msg });
      throw new Error(msg);
    }
    const displayName = seat.label || seat.seatId.split("/").pop() || seat.seatId;
    notify({ type: "success", message: `已将 ${displayName} 拉入群聊` });
  };

  const handleSetRole = async (seatId: string, role: "lead" | "worker") => {
    const seatName = state.seats[seatId]?.label || seatId.split("/").pop() || seatId;
    if (runtimeMode === "standalone") {
      await ensureStandaloneEngine().setSeatRole(seatId, role);
      notify({
        type: "success",
        message: `已将 ${seatName} 设为 ${role === "lead" ? "Leader" : "Worker"}`,
      });
      return;
    }
    const token = currentToken || urlToken || "auto";
    const res = await fetch(`/api/seats/${encodeURIComponent(seatId)}?t=${token}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: "切换角色失败" }));
      const msg = err.error || "切换角色失败";
      notify({ type: "error", message: msg });
      throw new Error(msg);
    }
    notify({
      type: "success",
      message: `已将 ${seatName} 设为 ${role === "lead" ? "Leader" : "Worker"}`,
    });
  };

  const handleRemoveSeat = async (seatId: string) => {
    const seatName = state.seats[seatId]?.label || seatId.split("/").pop() || seatId;
    if (runtimeMode === "standalone") {
      await ensureStandaloneEngine().removeSeat(seatId);
      notify({ type: "success", message: `已将 ${seatName} 移出群聊` });
      return;
    }
    const token = currentToken || urlToken || "auto";
    const res = await fetch(`/api/seats/${encodeURIComponent(seatId)}?t=${token}`, {
      method: "DELETE",
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: "移出群聊失败" }));
      const msg = err.error || "移出群聊失败";
      notify({ type: "error", message: msg });
      throw new Error(msg);
    }
    dispatch({
      kind: "frame",
      frame: {
        v: 1,
        seq: state.lastSeq + 1,
        type: "seat.removed",
        payload: { seatId },
      },
    });
    notify({ type: "success", message: `已将 ${seatName} 移出群聊` });
  };

  const dispatchSeatFrame = (seat: SeatView, seq: number) => {
    dispatch({
      kind: "frame",
      frame: {
        v: 1,
        seq,
        type: "seat",
        payload: seat,
      },
    });
  };

  const handleToggleSeatDisabled = async (seatId: string, disabled: boolean) => {
    const prevSeat = state.seats[seatId];
    let optimisticSeq = state.lastSeq;
    if (prevSeat) {
      optimisticSeq += 1;
      dispatchSeatFrame({ ...prevSeat, disabled }, optimisticSeq);
    }

    if (runtimeMode === "standalone") {
      try {
        await ensureStandaloneEngine().toggleSeatDisabled(seatId, disabled);
        const seatName = prevSeat?.label || seatId.split("/").pop() || seatId;
        notify({
          type: "info",
          message: disabled ? `已禁止调用成员 ${seatName}` : `已恢复启用成员 ${seatName}`,
        });
      } catch (err) {
        if (prevSeat) {
          dispatchSeatFrame(prevSeat, optimisticSeq + 1);
        }
        const msg = err instanceof Error ? err.message : "切换成员状态失败";
        notify({ type: "error", message: msg });
        throw err instanceof Error ? err : new Error(msg);
      }
      return;
    }

    const token = currentToken || urlToken || "auto";
    try {
      const res = await fetch(
        `/api/seats/${encodeURIComponent(seatId)}?t=${encodeURIComponent(token)}`,
        {
          method: "PATCH",
          headers: getAuthHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({ disabled }),
        },
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: "切换席位状态失败" }));
        throw new Error(err.error || "切换席位状态失败");
      }
      const data = await res.json().catch(() => null);
      if (data?.seat) {
        dispatchSeatFrame(data.seat as SeatView, optimisticSeq + 1);
      }
      const seatName = prevSeat?.label || seatId.split("/").pop() || seatId;
      notify({
        type: "info",
        message: disabled ? `已禁止调用成员 ${seatName}` : `已恢复启用成员 ${seatName}`,
      });
      await fetchHarnessesInfo();
    } catch (err) {
      if (prevSeat) {
        dispatchSeatFrame(prevSeat, optimisticSeq + 1);
      }
      console.error("[OrbitMesh] toggle seat disabled failed:", err);
      const msg = err instanceof Error ? err.message : "切换成员状态失败";
      notify({ type: "error", message: msg });
      throw err instanceof Error ? err : new Error(msg);
    }
  };

  const handleToggleHarnessDisabled = async (harnessId: string, disabled: boolean) => {
    const prevHarnessesInfo = harnessesInfo;
    const prevMatchingSeats = Object.values(state.seats).filter(
      (seat) => seat.harness === harnessId,
    );
    let optimisticSeq = state.lastSeq;
    setHarnessesInfo((prev) =>
      prev.map((h) => (h.id === harnessId ? { ...h, disabled } : h)),
    );
    for (const seat of prevMatchingSeats) {
      optimisticSeq += 1;
      dispatchSeatFrame({ ...seat, disabled }, optimisticSeq);
    }

    if (runtimeMode === "standalone") {
      try {
        await ensureStandaloneEngine().toggleHarnessDisabled(harnessId, disabled);
        await fetchHarnessesInfo();
        notify({
          type: "info",
          message: disabled ? `已禁用 Harness: ${harnessId}` : `已启用 Harness: ${harnessId}`,
        });
      } catch (err) {
        setHarnessesInfo(prevHarnessesInfo);
        for (const seat of prevMatchingSeats) {
          optimisticSeq += 1;
          dispatchSeatFrame(seat, optimisticSeq);
        }
        const msg = err instanceof Error ? err.message : "切换 Harness 状态失败";
        notify({ type: "error", message: msg });
        throw err instanceof Error ? err : new Error(msg);
      }
      return;
    }

    const token = currentToken || urlToken || "auto";
    try {
      const res = await fetch(
        `/api/harnesses/${encodeURIComponent(harnessId)}?t=${encodeURIComponent(token)}`,
        {
          method: "PATCH",
          headers: getAuthHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({ disabled }),
        },
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: "切换 Harness 状态失败" }));
        throw new Error(err.error || "切换 Harness 状态失败");
      }
      await Promise.all([fetchHarnessesInfo(), fetchBootstrap({ syncSeats: true })]);
      notify({
        type: "info",
        message: disabled ? `已禁用 Harness: ${harnessId}` : `已启用 Harness: ${harnessId}`,
      });
    } catch (err) {
      setHarnessesInfo(prevHarnessesInfo);
      for (const seat of prevMatchingSeats) {
        optimisticSeq += 1;
        dispatchSeatFrame(seat, optimisticSeq);
      }
      console.error("[OrbitMesh] toggle harness disabled failed:", err);
      const msg = err instanceof Error ? err.message : "切换 Harness 状态失败";
      notify({ type: "error", message: msg });
      throw err instanceof Error ? err : new Error(msg);
    }
  };

  const handleSendMessage = (
    text: string,
    attachments?: string[],
    mentions?: string[],
  ) => {
    const clientMsgId = `cmsg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const userMsg: ChatMessage = {
      id: `usr_local_${Date.now()}`,
      sessionId: currentSessionId,
      clientMsgId,
      sender: "You",
      channel: "user",
      text,
      mentions: mentions && mentions.length > 0 ? mentions : undefined,
      timestamp: new Date().toISOString().slice(11, 19),
    };
    dispatch({
      kind: "local",
      message: userMsg,
      targetSeatIds: mentions && mentions.length > 0 ? mentions : undefined,
    });

    transportRef.current?.send({
      v: 1,
      type: "send",
      payload: {
        text,
        clientMsgId,
        sessionId: currentSessionId,
        attachments,
        mentions: mentions && mentions.length > 0 ? mentions : undefined,
      },
    });

    setTimeout(fetchSessions, 1000);
  };

  const handleMentionSeat = (seat: SeatView) => {
    const name = seat.label || seat.seatId.split("/").pop() || seat.seatId;
    setComposerDraft({
      text: `@${name} `,
      seq: Date.now(),
      append: true,
    });
  };

  const handleRestoreDraft = (text: string) => {
    setComposerDraft({ text, seq: Date.now(), append: false });
  };

  const handleInsertDraft = (text: string, append = true) => {
    setComposerDraft({ text, seq: Date.now(), append });
  };

  const handleRecallMessage = (msg: ChatMessage) => {
    const ts = new Date().toISOString().slice(11, 19);
    dispatch({
      kind: "rewind",
      targetMessageId: msg.id,
      targetClientMsgId: msg.clientMsgId,
      action: "recall",
      recalledText: msg.text,
      timestamp: ts,
    });

    transportRef.current?.send({
      v: 1,
      type: "message.recall",
      payload: {
        messageId: msg.id,
        clientMsgId: msg.clientMsgId,
        sessionId: currentSessionId || undefined,
      },
    });

    setTimeout(fetchSessions, 900);
  };

  const handleEditMessage = (msg: ChatMessage, nextText: string) => {
    const trimmed = nextText.trim();
    if (!trimmed && (!msg.attachments || msg.attachments.length === 0)) return;

    const ts = new Date().toISOString().slice(11, 19);
    const newClientMsgId = `cmsg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    dispatch({
      kind: "rewind",
      targetMessageId: msg.id,
      targetClientMsgId: msg.clientMsgId,
      action: "edit",
      timestamp: ts,
    });
    dispatch({
      kind: "local",
      message: {
        id: `usr_local_${Date.now()}`,
        sessionId: currentSessionId,
        clientMsgId: newClientMsgId,
        sender: "You",
        channel: "user",
        text: trimmed,
        edited: true,
        attachments: msg.attachments,
        timestamp: ts,
      },
    });

    transportRef.current?.send({
      v: 1,
      type: "message.edit",
      payload: {
        messageId: msg.id,
        clientMsgId: msg.clientMsgId,
        text: trimmed,
        newClientMsgId,
        sessionId: currentSessionId || undefined,
      },
    });

    setTimeout(fetchSessions, 1000);
  };

  const handleCancel = (reason?: string) => {
    dispatch({ kind: "cancel", sessionId: currentSessionId, reason });

    transportRef.current?.send({
      v: 1,
      type: "cancel",
      payload: {
        sessionId: currentSessionId,
        reason: reason || "用户手动暂停思考",
      },
    });

    if (runtimeMode !== "standalone") {
      const token = currentToken || urlToken || "auto";
      fetch(`/api/sessions/${encodeURIComponent(currentSessionId)}/cancel?t=${token}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: reason || "用户手动暂停思考" }),
      }).catch(() => {});
    }
    notify({ type: "info", message: "已暂停当前执行中的成员" });
  };

  const handleCancelSeat = (seatId: string, reason?: string) => {
    const seatName = state.seats[seatId]?.label || seatId.split("/").pop() || seatId;
    dispatch({
      kind: "cancel",
      sessionId: currentSessionId,
      seatId,
      reason: reason || "用户手动暂停该成员",
    });

    transportRef.current?.send({
      v: 1,
      type: "cancel",
      payload: {
        sessionId: currentSessionId,
        seatId,
        reason: reason || "用户手动暂停该成员",
      },
    });
    notify({ type: "info", message: `已暂停成员 ${seatName}` });
  };

  const connectionState = authExpired
    ? "auth_expired"
    : state.lastSeq > 0
    ? "connected"
    : "connecting";

  const handleToggleTheme = () => {
    setTheme((prev) => (prev === "dark" ? "light" : "dark"));
  };

  const handleCompactContext = async () => {
    if (isCompacting || hasBusyMembers) return;
    setIsCompacting(true);
    try {
      if (!currentSessionId) return;
      if (runtimeMode === "standalone") {
        await ensureStandaloneEngine().compactSession(currentSessionId);
        notify({ type: "success", message: "已完成上下文压缩并保留轻量摘要" });
        return;
      }
      const headers: Record<string, string> = {};
      if (currentToken) headers["Authorization"] = `Bearer ${currentToken}`;
      const res = await fetch(
        `/api/sessions/${encodeURIComponent(currentSessionId)}/compact`,
        {
          method: "POST",
          headers,
        },
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `HTTP ${res.status}`);
      }
      notify({ type: "success", message: "已完成上下文压缩并保留轻量摘要" });
    } catch (err: any) {
      const errText = err?.message || "请求异常";
      notify({ type: "error", message: `上下文压缩失败: ${errText}` });
      dispatch({
        kind: "local",
        message: {
          id: `sys_compact_err_${Date.now()}`,
          sender: "System",
          channel: "system",
          text: `上下文压缩失败: ${errText}`,
          timestamp: new Date().toTimeString().slice(0, 8),
        },
      });
    } finally {
      setIsCompacting(false);
    }
  };

  const handleResetStandaloneDemo = async () => {
    if (runtimeMode !== "standalone") return;
    const engine = ensureStandaloneEngine();
    const freshSession = await engine.resetDemoData();
    setSessions(engine.listSessions(false));
    setHarnessesInfo(engine.getHarnessVisuals());
    setHasByokConfigured(engine.hasByokConfigured());
    dispatch({ kind: "switch_session", sessionId: freshSession.id });
    setCurrentSessionId(freshSession.id);
    setCurrentWorkspace(freshSession.workspace);
    const frames = engine.getInitialFrames(freshSession.id);
    for (const frame of frames) {
      dispatch({ kind: "frame", frame });
    }
    notify({ type: "success", message: "已重置本浏览器内的 StudyHack 演示数据" });
  };

  const handleAgentSurfaceAction = (
    action: ActionPayload,
    surfaceState: A2uiSurfaceState,
  ) => {
    const clientMsgId = `a2ui_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const ctxEntries = Object.entries(action.context ?? {});
    const label =
      ctxEntries.length > 0
        ? `触发 A2UI 操作 ${action.name}: ${JSON.stringify(action.context)}`
        : `触发 A2UI 操作 ${action.name}`;

    const userMsg: ChatMessage = {
      id: clientMsgId,
      runId: clientMsgId,
      sender: "You",
      channel: "user",
      text: label,
      timestamp: new Date().toLocaleTimeString(),
      a2uiAction: {
        surfaceId: surfaceState.surfaceId,
        actionName: action.name,
        sourceComponentId: action.sourceComponentId,
        context: action.context ?? {},
      },
    };

    dispatch({
      kind: "local",
      message: userMsg,
      targetSeatIds: surfaceState.sourceSeatId
        ? [surfaceState.sourceSeatId]
        : undefined,
    });

    transportRef.current?.send({
      v: 1,
      type: "a2ui.action",
      payload: {
        surfaceId: surfaceState.surfaceId,
        name: action.name,
        sourceComponentId: action.sourceComponentId,
        context: action.context ?? {},
        sessionId: currentSessionId || undefined,
        taskId: surfaceState.taskId,
        targetSeatId: surfaceState.sourceSeatId,
        clientMsgId,
      },
    });
  };

  const consoleProcessor = useMemo(() => {
    const catalogs = [
      basicCatalog as unknown as Catalog<ReactCatalogComponent>,
      orbitCatalog,
    ];
    const proc = new MessageProcessor<ReactCatalogComponent>(
      catalogs,
      async (action: ActionPayload) => {
        if (action.name === "toggleTheme") {
          handleToggleTheme();
        } else if (action.name === "openNewSession") {
          setIsNewSessionModalOpen(true);
        } else if (action.name === "openSettings") {
          setIsSettingsOpen(true);
        }
      },
      {
        version: "1.0",
        reportErrorsOnly: true,
      },
    );

    proc.processMessages(
      buildOrbitConsoleInitMessages({
        theme,
        isTauri: IS_TAURI,
        connectionState,
        activeSessionId: currentSessionId,
        busy: hasBusyMembers,
        showNewSession: isNewSessionModalOpen,
        showSettings: isSettingsOpen,
        hasApproval: Boolean(state.activeApproval),
      }) as unknown as ProcessableMessage[],
    );

    return proc;
  }, []);

  useEffect(() => {
    try {
      consoleProcessor.processMessages([
        buildOrbitConsoleDataUpdateMessage({
          theme,
          connectionState,
          activeSessionId: currentSessionId,
          workspace: currentWorkspace,
          busy: hasBusyMembers,
          showNewSession: isNewSessionModalOpen,
          showSettings: isSettingsOpen,
          hasApproval: Boolean(state.activeApproval),
        }) as unknown as ProcessableMessage,
      ]);
      setSurfaceRevision((v) => v + 1);
    } catch {
      // Keep workspace resilient if A2UI console delta is skipped during teardown
    }
  }, [
    consoleProcessor,
    theme,
    connectionState,
    currentSessionId,
    currentWorkspace,
    hasBusyMembers,
    isNewSessionModalOpen,
    isSettingsOpen,
    state.activeApproval,
  ]);

  const workspaceValue: OrbitWorkspaceContextValue = {
    state,
    sessions,
    currentSessionId,
    currentWorkspace,
    currentToken: currentToken || urlToken || "",
    availableHarnesses,
    harnessesInfo,
    runtimeMode,
    hasByokConfigured,
    standaloneEngine: runtimeMode === "standalone" ? ensureStandaloneEngine() : null,
    onResetStandaloneDemo: handleResetStandaloneDemo,
    theme,
    onToggleTheme: handleToggleTheme,
    showLeftPanel,
    setShowLeftPanel,
    showRightPanel,
    setShowRightPanel,
    showDevPanel,
    setShowDevPanel,
    devPanelTab,
    setDevPanelTab,
    devPanelExpanded,
    setDevPanelExpanded: handleToggleDevExpanded,
    panelLayout,
    draggingPanelId,
    setDraggingPanelId,
    onResizePanel: handleResizePanel,
    onResetPanelSize: handleResetPanelSize,
    onResizeInnerPanel: handleResizeInnerPanel,
    onResetInnerPanelSize: handleResetInnerPanelSize,
    onReorderPanels: handleReorderPanels,
    onResetPanelLayout: handleResetPanelLayout,
    gitStatus,
    onRefreshGitStatus: fetchGitStatus,
    onInsertDraft: handleInsertDraft,
    isCompacting,
    onCompactContext: handleCompactContext,
    isTauri: IS_TAURI,
    smoothTyping,
    authExpired,
    thinkingSeconds,
    showNewSessionModal: isNewSessionModalOpen,
    setShowNewSessionModal: setIsNewSessionModalOpen,
    showSettings: isSettingsOpen,
    settingsInitialHarness,
    openSettings: (harnessId) => {
      setSettingsInitialHarness(harnessId || null);
      setIsSettingsOpen(true);
    },
    closeSettings: () => {
      setIsSettingsOpen(false);
      setSettingsInitialHarness(null);
      void fetchHarnessesInfo();
      void fetchBootstrap({ syncSeats: true });
    },
    onSelectSession: handleSelectSession,
    onSessionCreated: handleSessionCreated,
    onRenameSession: handleRenameSession,
    onArchiveSession: handleArchiveSession,
    onAddSeat: handleAddSeat,
    onSetRole: handleSetRole,
    onRemoveSeat: handleRemoveSeat,
    onResetSeatMemory: handleResetSeatMemory,
    onToggleSeatDisabled: handleToggleSeatDisabled,
    onToggleHarnessDisabled: handleToggleHarnessDisabled,
    onRefreshHarnesses: fetchHarnessesInfo,
    onSendMessage: handleSendMessage,
    onMentionSeat: handleMentionSeat,
    onCancel: handleCancel,
    onCancelSeat: handleCancelSeat,
    composerDraft,
    onRecallMessage: handleRecallMessage,
    onEditMessage: handleEditMessage,
    onRestoreDraft: handleRestoreDraft,
    onApprovalRespond: handleApprovalRespond,
    onAgentSurfaceAction: handleAgentSurfaceAction,
    toasts,
    dismissToast,
    notify,
    confirmDialog,
    resolveConfirm,
    requestConfirm,
  };

  const consoleSurface = consoleProcessor.model.getSurface(ORBIT_CONSOLE_SURFACE_ID);

  return (
    <OrbitWorkspaceProvider value={workspaceValue}>
      {consoleSurface ? (
        <A2uiSurface surface={consoleSurface} />
      ) : (
        <div
          className="h-screen w-screen flex items-center justify-center font-mono text-xs"
          style={{ background: "var(--a2-bg)", color: "var(--a2-text-muted)" }}
        >
          Initializing Orbit Group Chat…
        </div>
      )}
    </OrbitWorkspaceProvider>
  );
};
