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
import type {
  HarnessVisualInfo,
  SeatView,
  ServerFrame,
  Transport,
} from "./transport/types.js";
import { orbitCatalog } from "./a2ui/catalog.js";
import {
  OrbitWorkspaceProvider,
  type OrbitThemeMode,
  type OrbitWorkspaceContextValue,
} from "./a2ui/context.js";
import { ensureA2uiRuntimeInitialized } from "./a2ui/A2uiSurfaceCard.js";
import {
  buildOrbitConsoleDataUpdateMessage,
  buildOrbitConsoleInitMessages,
} from "./a2ui/workspaceSurface.js";
import type { ConfirmOptions, ToastItem } from "./components/FeedbackOverlay.js";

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
  const [thinkingSeconds, setThinkingSeconds] = useState(0);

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

  const fetchSessions = async () => {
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

  const fetchBootstrap = async (opts?: { initSession?: boolean; syncSeats?: boolean }) => {
    try {
      const res = await fetch("/api/bootstrap", { headers: { Origin: getOriginHeader() } });
      if (!res.ok) return;
      const data = await res.json();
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
    } catch {}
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
    void fetchBootstrap({ initSession: true });
    void fetchHarnessesInfo();
  }, []);

  // Connect WebSocket when token or currentSessionId changes
  useEffect(() => {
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
  }, [currentToken, currentSessionId]);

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
      const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: newTitle }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || "重命名会话失败");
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

    const token = currentToken || urlToken || "auto";
    fetch(`/api/sessions/${encodeURIComponent(currentSessionId)}/cancel?t=${token}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: reason || "用户手动暂停思考" }),
    }).catch(() => {});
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
    theme,
    onToggleTheme: handleToggleTheme,
    showLeftPanel,
    setShowLeftPanel,
    showRightPanel,
    setShowRightPanel,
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
