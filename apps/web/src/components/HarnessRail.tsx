import React, { useState, useEffect } from "react";
import type { HarnessVisualInfo, SeatView } from "../transport/types.js";
import type { SessionMeta } from "@orbit/protocol";
import { HARNESS_ALIASES, HARNESS_CATALOG, maskHomePath } from "@orbit/protocol";
import {
  X,
  Folder,
  CircleAlert,
  Ellipsis,
  Crown,
  Zap,
  Settings,
  MessageSquare,
  Users,
  Briefcase,
  Trash2,
  Ban,
  Power,
  AtSign,
  Square,
  GripVertical,
} from "lucide-react";
import { Icon, HarnessBadge } from "./Icon.js";
import type { ConfirmOptions, ToastItem } from "./FeedbackOverlay.js";

export interface HarnessRailProps {
  seats: Record<string, SeatView>;
  sessions?: SessionMeta[];
  currentSessionId?: string;
  currentWorkspace?: string;
  onSelectSession?: (sessionId: string) => void;
  onNewSessionClick?: () => void;
  onRenameSession?: (sessionId: string, newTitle: string) => Promise<void>;
  onArchiveSession?: (sessionId: string) => Promise<void>;
  onAddSeat?: (seat: {
    seatId: string;
    harness: string;
    cwd: string;
    role: "lead" | "worker";
    label?: string;
  }) => Promise<void>;
  onSetRole?: (seatId: string, role: "lead" | "worker") => Promise<void>;
  onRemoveSeat?: (seatId: string) => Promise<void>;
  onToggleSeatDisabled?: (seatId: string, disabled: boolean) => Promise<void>;
  onMentionSeat?: (seat: SeatView) => void;
  onCancelSeat?: (seatId: string) => void;
  availableHarnesses?: string[];
  harnessesInfo?: HarnessVisualInfo[];
  onOpenSettings?: (harnessId?: string) => void;
  onNotify?: (toast: Omit<ToastItem, "id">) => void;
  onRequestConfirm?: (opts: ConfirmOptions) => Promise<boolean>;
  headerDragProps?: React.HTMLAttributes<HTMLElement>;
}

export const HARNESS_CONFIG: Record<
  string,
  { label: string; color: string; badgeBg: string }
> = Object.fromEntries(
  HARNESS_CATALOG.map((entry) => [
    entry.id,
    { label: entry.name, color: entry.color, badgeBg: entry.badgeBg },
  ])
);

export const SessionRailSection: React.FC<
  Pick<
    HarnessRailProps,
    | "sessions"
    | "currentSessionId"
    | "onSelectSession"
    | "onNewSessionClick"
    | "onRenameSession"
    | "onArchiveSession"
    | "onRequestConfirm"
    | "headerDragProps"
  >
> = ({
  sessions = [],
  currentSessionId,
  onSelectSession,
  onNewSessionClick,
  onRenameSession,
  onArchiveSession,
  onRequestConfirm,
  headerDragProps,
}) => {
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");

  const handleStartRename = (sess: SessionMeta) => {
    setEditingSessionId(sess.id);
    setEditingTitle(sess.title);
  };

  const handleFinishRename = async (sessionId: string) => {
    if (editingTitle.trim() && onRenameSession) {
      await onRenameSession(sessionId, editingTitle.trim()).catch(() => {});
    }
    setEditingSessionId(null);
  };

  return (
    <div
      className="flex flex-col flex-1 min-h-0 overflow-hidden"
      style={{ background: "var(--a2-bg-alt)" }}
    >
      <div
        className="px-3.5 py-2.5 border-b flex items-center justify-between shrink-0"
        style={{
          borderColor: "var(--a2-border)",
          background: "var(--a2-bg-alt)",
        }}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          {headerDragProps && (
            <span
              {...headerDragProps}
              data-testid="drag-handle-sessions"
              className="hidden md:inline-flex items-center justify-center p-0.5 -ml-1 rounded cursor-grab active:cursor-grabbing opacity-60 hover:opacity-100 hover:bg-[var(--a2-hover-bg)]"
              style={{ color: "var(--a2-text-muted)" }}
              title="拖动可调整「群聊会话」窗口位置（侧边框可拖动调宽）"
            >
              <Icon icon={GripVertical} size={12} />
            </span>
          )}
          <Icon icon={MessageSquare} size={12} className="text-[var(--a2-accent)] shrink-0" />
          <h2
            className="text-[11px] font-semibold uppercase tracking-[0.08em] font-mono truncate"
            style={{ color: "var(--a2-text)" }}
          >
            01 群聊会话
          </h2>
        </div>
        <button
          type="button"
          onClick={onNewSessionClick}
          className="text-[11px] font-mono px-2.5 py-0.5 rounded-full border uppercase transition-colors cursor-pointer"
          style={{
            background: "var(--a2-surface-raised)",
            borderColor: "var(--a2-border-strong)",
            color: "var(--a2-text)",
          }}
          title="新建群聊会话并选择工作区"
        >
          + 新建
        </button>
      </div>

      <div className="p-2.5 space-y-1.5 overflow-y-auto flex-1">
        {sessions.length === 0 ? (
          <div
            className="text-[11px] font-mono text-center py-6"
            style={{ color: "var(--a2-text-muted)" }}
          >
            暂无群聊会话
          </div>
        ) : (
          sessions.map((sess) => {
            const isActive = sess.id === currentSessionId;
            const isEditing = editingSessionId === sess.id;

            return (
              <div
                key={sess.id}
                onClick={() => !isEditing && onSelectSession?.(sess.id)}
                onDoubleClick={() => handleStartRename(sess)}
                className="p-3 rounded-xl border cursor-pointer transition-all relative group"
                style={{
                  background: isActive ? "var(--a2-surface-raised)" : "var(--a2-surface)",
                  borderColor: isActive
                    ? "rgba(138, 180, 248, 0.38)"
                    : "var(--a2-border)",
                  color: "var(--a2-text)",
                  boxShadow: isActive ? "var(--a2-shadow-sm)" : undefined,
                }}
              >
                <div className="flex items-center justify-between gap-1.5 mb-1">
                  {isEditing ? (
                    <input
                      type="text"
                      autoFocus
                      value={editingTitle}
                      onChange={(e) => setEditingTitle(e.target.value)}
                      onBlur={() => handleFinishRename(sess.id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") handleFinishRename(sess.id);
                        if (e.key === "Escape") setEditingSessionId(null);
                      }}
                      className="flex-1 border rounded px-1.5 py-0.5 text-xs font-medium outline-none"
                      style={{
                        background: "var(--a2-surface)",
                        borderColor: "var(--a2-accent)",
                        color: "var(--a2-text)",
                      }}
                    />
                  ) : (
                    <span
                      className={`text-xs truncate flex-1 ${isActive ? "font-semibold" : ""}`}
                      style={{ color: "var(--a2-text)" }}
                      title={sess.title}
                    >
                      {sess.title}
                    </span>
                  )}

                  <div className="flex items-center gap-1">
                    {sess.runningTasks && sess.runningTasks > 0 ? (
                      <span
                        className="w-2 h-2 rounded-full animate-pulse"
                        style={{ background: "var(--a2-amber)" }}
                        title="有成员处理中"
                      />
                    ) : null}

                    {onArchiveSession && sess.id !== "sess_legacy" && (
                      <button
                        type="button"
                        onClick={async (e) => {
                          e.stopPropagation();
                          if (onRequestConfirm) {
                            const ok = await onRequestConfirm({
                              title: "归档群聊会话",
                              description: `确认归档「${sess.title}」吗？归档后该群聊会从左侧列表隐藏，本地历史记录仍会保留。`,
                              confirmText: "确认归档",
                              tone: "danger",
                            });
                            if (!ok) return;
                          }
                          await onArchiveSession(sess.id);
                        }}
                        className="opacity-0 group-hover:opacity-100 p-0.5 rounded text-[10px] transition-opacity cursor-pointer"
                        style={{ color: "var(--a2-text-muted)" }}
                        title="归档此群聊"
                      >
                        <Icon icon={X} size={12} />
                      </button>
                    )}
                  </div>
                </div>

                <div
                  className="flex items-center justify-between text-[9.5px] font-mono"
                  style={{ color: "var(--a2-text-muted)" }}
                >
                  <span className="truncate max-w-[120px]" title={maskHomePath(sess.workspace)}>
                    <Icon icon={Folder} size={10} className="inline mr-1" />
                    {sess.workspace.split("/").pop() || sess.workspace}
                  </span>
                  <span>
                    {sess.messageCount !== undefined && sess.messageCount !== null
                      ? `${sess.messageCount} 条消息`
                      : "— 条消息"}
                  </span>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};

export const SeatFleetSection: React.FC<
  Pick<
    HarnessRailProps,
    | "seats"
    | "currentWorkspace"
    | "availableHarnesses"
    | "harnessesInfo"
    | "onAddSeat"
    | "onSetRole"
    | "onRemoveSeat"
    | "onToggleSeatDisabled"
    | "onMentionSeat"
    | "onCancelSeat"
    | "onOpenSettings"
    | "onNotify"
    | "onRequestConfirm"
    | "headerDragProps"
  >
> = ({
  seats,
  currentWorkspace,
  availableHarnesses = [],
  harnessesInfo = [],
  onAddSeat,
  onSetRole,
  onRemoveSeat,
  onToggleSeatDisabled,
  onMentionSeat,
  onCancelSeat,
  onOpenSettings,
  onNotify,
  onRequestConfirm,
  headerDragProps,
}) => {
  const seatList = [...Object.values(seats)].sort((a, b) => {
    if (a.role === "lead" && b.role !== "lead") return -1;
    if (a.role !== "lead" && b.role === "lead") return 1;
    const aAvail = !a.disabled && a.status !== "offline" ? 0 : 1;
    const bAvail = !b.disabled && b.status !== "offline" ? 0 : 1;
    if (aAvail !== bAvail) return aAvail - bAvail;
    return (a.label || a.seatId).localeCompare(b.label || b.seatId);
  });

  const onlineCount = seatList.filter((s) => !s.disabled && s.status !== "offline").length;
  const hasDisabledLead =
    seatList.some((s) => s.role === "lead") &&
    !seatList.some((s) => s.role === "lead" && !s.disabled);

  const [showAddForm, setShowAddForm] = useState(false);
  const [activeMenuSeatId, setActiveMenuSeatId] = useState<string | null>(null);
  const [togglingSeatId, setTogglingSeatId] = useState<string | null>(null);
  const [removingSeatId, setRemovingSeatId] = useState<string | null>(null);
  const [seatActionError, setSeatActionError] = useState<string | null>(null);

  const [newHarness, setNewHarness] = useState(availableHarnesses[0] || "");
  const [newSeatId, setNewSeatId] = useState("");
  const [newLabel, setNewLabel] = useState("");
  const [newRole, setNewRole] = useState<"lead" | "worker">("worker");
  const [formError, setFormError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const effectiveHarness =
    newHarness && availableHarnesses.includes(newHarness)
      ? newHarness
      : (availableHarnesses[0] ?? "");

  useEffect(() => {
    const fallbackHarness = availableHarnesses[0];
    if (
      fallbackHarness &&
      (!newHarness || !availableHarnesses.includes(newHarness))
    ) {
      setNewHarness(fallbackHarness);
    }
  }, [availableHarnesses, newHarness]);

  const handleToggleSeatDisabled = async (seatId: string, disabled: boolean) => {
    if (!onToggleSeatDisabled || togglingSeatId === seatId) return;
    setTogglingSeatId(seatId);
    setSeatActionError(null);
    try {
      await onToggleSeatDisabled(seatId, disabled);
    } catch (err: any) {
      setSeatActionError(err?.message || "切换成员状态失败");
    } finally {
      setTogglingSeatId(null);
    }
  };

  const handleOpenAddForm = () => {
    setShowAddForm(!showAddForm);
    setFormError("");
    const defaultHarness = availableHarnesses[0] || "";
    setNewHarness(defaultHarness);
    setNewSeatId(
      defaultHarness
        ? `agent://${defaultHarness}/worker-${Date.now().toString().slice(-3)}`
        : "",
    );
  };

  const handleHarnessChange = (h: string) => {
    setNewHarness(h);
    setNewSeatId(`agent://${h}/worker-${Date.now().toString().slice(-3)}`);
  };

  const handleAddSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (availableHarnesses.length === 0 || !effectiveHarness) {
      setFormError("当前服务未配置任何 harness，无法添加群成员");
      return;
    }
    if (!newSeatId.trim()) {
      setFormError("成员 ID (seatId) 不能为空");
      return;
    }
    setIsSubmitting(true);
    setFormError("");
    try {
      await onAddSeat?.({
        seatId: newSeatId.trim(),
        harness: effectiveHarness,
        cwd: currentWorkspace?.trim() || ".",
        role: newRole,
        label: newLabel.trim() || undefined,
      });
      setShowAddForm(false);
      setNewSeatId("");
      setNewLabel("");
    } catch (err: any) {
      setFormError(err.message || "添加失败");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="flex flex-col flex-1 min-h-0 overflow-hidden">
      {/* Header */}
      <div
        className="px-3.5 py-2.5 border-b flex items-center justify-between shrink-0"
        style={{
          borderColor: "var(--a2-border)",
          background: "var(--a2-bg-alt)",
        }}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          {headerDragProps && (
            <span
              {...headerDragProps}
              data-testid="drag-handle-members"
              className="hidden md:inline-flex items-center justify-center p-0.5 -ml-1 rounded cursor-grab active:cursor-grabbing opacity-60 hover:opacity-100 hover:bg-[var(--a2-hover-bg)]"
              style={{ color: "var(--a2-text-muted)" }}
              title="拖动可调整「群成员」窗口位置（侧边框可拖动调宽）"
            >
              <Icon icon={GripVertical} size={12} />
            </span>
          )}
          <Icon icon={Users} size={12} className="text-[var(--a2-accent)] shrink-0" />
          <h2
            className="text-[11px] font-semibold uppercase tracking-[0.08em] font-mono truncate"
            style={{ color: "var(--a2-text)" }}
          >
            02 群成员
          </h2>
          <span
            className="text-[10px] font-mono tabular-nums px-1.5 py-0.2 rounded-full border"
            style={{
              background: "var(--a2-surface)",
              borderColor: "var(--a2-border)",
              color: "var(--a2-text-muted)",
            }}
          >
            {onlineCount}/{seatList.length}
          </span>
        </div>
        <button
          type="button"
          onClick={handleOpenAddForm}
          className="text-[11px] font-mono px-2.5 py-0.5 rounded-full border uppercase transition-colors cursor-pointer shrink-0"
          style={{
            background: "var(--a2-surface-raised)",
            borderColor: "var(--a2-border-strong)",
            color: "var(--a2-text)",
          }}
        >
          {showAddForm ? "取消" : "+ 添加"}
        </button>
      </div>

      {/* Inline Add Member Form */}
      {showAddForm && (
        <form
          onSubmit={handleAddSubmit}
          className="p-3 border-b text-xs space-y-2 shrink-0"
          style={{
            background: "var(--a2-surface)",
            borderColor: "var(--a2-border)",
          }}
        >
          <div
            className="font-semibold text-[11px] flex items-center justify-between"
            style={{ color: "var(--a2-text)" }}
          >
            <span>拉入新 Agent 成员</span>
            <span className="text-[10px] font-mono" style={{ color: "var(--a2-text-muted)" }}>
              热插拔接入
            </span>
          </div>

          {availableHarnesses.length === 0 ? (
            <div
              className="p-2.5 rounded-lg border text-[11px] font-mono space-y-1"
              style={{
                background: "var(--a2-surface-subtle)",
                borderColor: "var(--a2-border)",
                color: "var(--a2-text-muted)",
              }}
            >
              <div className="font-semibold" style={{ color: "var(--a2-text)" }}>
                当前服务未配置任何 harness。
              </div>
              <div>请在设置或 orbit.config.json 中配置后重启。</div>
            </div>
          ) : (
            <div>
              <label
                className="text-[10px] font-mono uppercase block mb-1"
                style={{ color: "var(--a2-text-muted)" }}
              >
                选择 Harness
              </label>
              <select
                value={effectiveHarness}
                onChange={(e) => handleHarnessChange(e.target.value)}
                className="w-full border rounded-lg px-2.5 py-1.5 text-xs focus:outline-none font-mono"
                style={{
                  background: "var(--a2-surface-subtle)",
                  borderColor: "var(--a2-border-strong)",
                  color: "var(--a2-text)",
                }}
              >
                {availableHarnesses.map((h) => (
                  <option key={h} value={h}>
                    {HARNESS_CONFIG[h]?.label || h}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <label
              className="text-[10px] font-mono uppercase block mb-1"
              style={{ color: "var(--a2-text-muted)" }}
            >
              成员 ID (seatId)
            </label>
            <input
              type="text"
              value={newSeatId}
              onChange={(e) => setNewSeatId(e.target.value)}
              placeholder="agent://harness/worker-..."
              className="w-full border rounded-lg px-2.5 py-1.5 text-xs focus:outline-none font-mono"
              style={{
                background: "var(--a2-surface-subtle)",
                borderColor: "var(--a2-border-strong)",
                color: "var(--a2-text)",
              }}
            />
          </div>

          <div className="flex gap-2">
            <div className="flex-1">
              <label
                className="text-[10px] font-mono uppercase block mb-1"
                style={{ color: "var(--a2-text-muted)" }}
              >
                群昵称
              </label>
              <input
                type="text"
                value={newLabel}
                onChange={(e) => setNewLabel(e.target.value)}
                placeholder="如: 代码审查员"
                className="w-full border rounded-lg px-2 py-1 text-xs focus:outline-none"
                style={{
                  background: "var(--a2-surface-subtle)",
                  borderColor: "var(--a2-border-strong)",
                  color: "var(--a2-text)",
                }}
              />
            </div>
            <div className="w-20">
              <label
                className="text-[10px] font-mono uppercase block mb-1"
                style={{ color: "var(--a2-text-muted)" }}
              >
                角色
              </label>
              <select
                value={newRole}
                onChange={(e) => setNewRole(e.target.value as "lead" | "worker")}
                className="w-full border rounded-lg px-1.5 py-1 text-xs focus:outline-none font-mono"
                style={{
                  background: "var(--a2-surface-subtle)",
                  borderColor: "var(--a2-border-strong)",
                  color: "var(--a2-text)",
                }}
              >
                <option value="worker">Worker</option>
                <option value="lead">Lead</option>
              </select>
            </div>
          </div>

          {formError && (
            <div className="text-[10px] font-mono" style={{ color: "var(--a2-danger)" }}>
              {formError}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setShowAddForm(false)}
              className="px-2.5 py-1 rounded-full text-[11px] font-mono cursor-pointer"
              style={{ color: "var(--a2-text-muted)" }}
            >
              取消
            </button>
            <button
              type="submit"
              disabled={isSubmitting || availableHarnesses.length === 0}
              className="px-3.5 py-1 rounded-full text-[11px] font-mono font-medium cursor-pointer disabled:opacity-50"
              style={{
                background: "var(--a2-accent)",
                color: "var(--a2ui-color-on-primary)",
              }}
            >
              {isSubmitting ? "拉入中…" : "确认拉入"}
            </button>
          </div>
        </form>
      )}

      {/* Tip */}
      <div
        className="px-3 py-1.5 border-b text-[10px] font-mono shrink-0 truncate"
        style={{
          borderColor: "var(--a2-border)",
          background: "var(--a2-surface-subtle)",
          color: "var(--a2-text-muted)",
        }}
        title="点击成员或 @ 按钮点名干活 · 未 @ 默认由 Leader 调度"
      >
        点击成员或 @ 点名 · 默认由 Leader 统筹
      </div>

      {/* Member List */}
      <div className="p-2.5 space-y-2 overflow-y-auto flex-1">
        {seatActionError && (
          <div
            className="px-2.5 py-1.5 rounded-lg border text-[10.5px] font-mono flex items-center justify-between gap-2"
            style={{
              background: "var(--a2-danger-soft)",
              borderColor: "var(--a2-danger)",
              color: "var(--a2-danger)",
            }}
          >
            <span className="truncate">{seatActionError}</span>
            <button
              type="button"
              onClick={() => setSeatActionError(null)}
              className="shrink-0 cursor-pointer"
              aria-label="关闭错误提示"
            >
              <Icon icon={X} size={11} />
            </button>
          </div>
        )}
        {hasDisabledLead && (
          <div
            data-testid="lead-disabled-banner"
            className="px-2.5 py-2 rounded-lg border text-[11px] leading-relaxed flex items-start gap-2"
            style={{
              background: "var(--a2-danger-soft)",
              borderColor: "var(--a2-danger)",
              color: "var(--a2-danger)",
            }}
          >
            <Icon icon={Ban} size={13} className="mt-0.5 shrink-0" />
            <span>Leader 已被禁止，未 @ 指定成员时的默认消息将无法调度（可直接 @其他成员）。</span>
          </div>
        )}
        {seatList.length === 0 ? (
          <div
            className="p-4 text-xs text-center font-mono"
            style={{ color: "var(--a2-text-muted)" }}
          >
            暂无群成员
          </div>
        ) : (
          seatList.map((seat) => {
            const config = HARNESS_CONFIG[seat.harness] ?? {
              label: seat.harness,
              color: "var(--a2-text-secondary)",
              badgeBg: "var(--a2-surface-raised)",
            };

            const isLead = seat.role === "lead";
            const primaryTitle = seat.label || seat.seatId.split("/").pop() || seat.seatId;

            const isMismatch = Boolean(
              seat.agentName &&
                (() => {
                  const norm = seat.agentName.toLowerCase();
                  const currentAliases = HARNESS_ALIASES[seat.harness] || [
                    seat.harness.toLowerCase(),
                  ];
                  if (currentAliases.some((a) => norm.includes(a))) return false;
                  return Object.entries(HARNESS_ALIASES).some(
                    ([h, otherAliases]) =>
                      h !== seat.harness && otherAliases.some((a) => norm.includes(a)),
                  );
                })(),
            );

            const effectiveDisplayModel = seat.actualModel || seat.model;
            const isMenuOpen = activeMenuSeatId === seat.seatId;
            const isDisabled = Boolean(seat.disabled);
            const isHarnessDisabled = Boolean(
              harnessesInfo.find((h) => h.id === seat.harness)?.disabled,
            );
            const isBusy = seat.status === "working" || seat.status === "waiting";
            const canMention = !isDisabled && !isHarnessDisabled && seat.status !== "offline";

            const hasContextMetrics = Boolean(seat.contextSize && seat.contextSize > 0);
            const contextRatio = hasContextMetrics
              ? (seat.contextUsed || 0) / seat.contextSize!
              : 0;
            const isNearCapacity = contextRatio >= 0.75;

            return (
              <div
                key={seat.seatId}
                id={`seat-${encodeURIComponent(seat.seatId)}`}
                data-name={seat.seatId}
                data-label={primaryTitle}
                className={`relative rounded-xl p-3 border transition-all group ${
                  isDisabled ? "opacity-70" : ""
                }`}
                style={{
                  background: isBusy
                    ? "var(--a2-amber-soft)"
                    : isLead
                    ? "var(--a2-surface-raised)"
                    : "var(--a2-surface)",
                  borderColor: isDisabled
                    ? "rgba(229, 72, 77, 0.45)"
                    : isBusy
                    ? "var(--a2-amber)"
                    : isLead
                    ? "rgba(138, 180, 248, 0.35)"
                    : "var(--a2-border)",
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    disabled={!canMention || !onMentionSeat}
                    onClick={() => onMentionSeat?.(seat)}
                    className={`flex items-center gap-2 min-w-0 flex-1 text-left ${
                      canMention && onMentionSeat ? "cursor-pointer" : "cursor-default"
                    }`}
                    title={canMention ? `点击 @${primaryTitle}` : `${primaryTitle} 当前不可用`}
                  >
                    <HarnessBadge
                      harness={seat.harness}
                      lead={isLead}
                      color={config.color}
                      size={26}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span
                          className="text-[12.5px] font-semibold truncate"
                          style={{ color: "var(--a2-text)" }}
                        >
                          {primaryTitle}
                        </span>
                        <StatusIndicator status={isDisabled ? "disabled" : seat.status} />
                      </div>
                      <div
                        className="text-[9.5px] font-mono truncate flex items-center gap-1"
                        style={{ color: "var(--a2-text-muted)" }}
                      >
                        <span>{config.label}</span>
                        {isLead && (
                          <span
                            className="px-1 rounded text-[8.5px] font-bold uppercase"
                            style={{
                              background: "var(--a2-accent-soft)",
                              color: "var(--a2-accent)",
                            }}
                          >
                            LEAD
                          </span>
                        )}
                        {isDisabled && (
                          <span style={{ color: "var(--a2-danger)" }}>· 已禁止</span>
                        )}
                        {!isDisabled && isHarnessDisabled && (
                          <span style={{ color: "var(--a2-danger)" }}>· Harness 禁用</span>
                        )}
                        {isMismatch && (
                          <span style={{ color: "var(--a2-amber)" }}>· 配置不符</span>
                        )}
                      </div>
                    </div>
                  </button>

                  <div className="flex items-center gap-1 shrink-0 relative">
                    {isBusy && onCancelSeat && (
                      <button
                        type="button"
                        onClick={() => onCancelSeat(seat.seatId)}
                        className="px-1.5 py-0.5 rounded-full border text-[9.5px] font-mono inline-flex items-center gap-1 cursor-pointer"
                        style={{
                          background: "var(--a2-danger-soft)",
                          borderColor: "var(--a2-danger)",
                          color: "var(--a2-danger)",
                        }}
                        title={`暂停 ${primaryTitle}`}
                      >
                        <Icon icon={Square} size={8} />
                        <span>暂停</span>
                      </button>
                    )}

                    {onMentionSeat && (
                      <button
                        type="button"
                        data-testid={`mention-seat-${seat.seatId}`}
                        disabled={!canMention}
                        onClick={() => onMentionSeat(seat)}
                        className="p-1 rounded-full border transition-colors cursor-pointer inline-flex items-center justify-center disabled:opacity-35 disabled:cursor-not-allowed"
                        style={{
                          background: "var(--a2-accent-soft)",
                          borderColor: "var(--a2-accent)",
                          color: "var(--a2-accent)",
                        }}
                        title={`在输入框中 @${primaryTitle}`}
                        aria-label={`@${primaryTitle}`}
                      >
                        <Icon icon={AtSign} size={11} />
                      </button>
                    )}

                    <button
                      type="button"
                      data-testid={`toggle-seat-disabled-${seat.seatId}`}
                      disabled={togglingSeatId === seat.seatId}
                      onClick={() => void handleToggleSeatDisabled(seat.seatId, !isDisabled)}
                      className="p-1 rounded-full border transition-colors cursor-pointer inline-flex items-center justify-center disabled:opacity-50"
                      style={
                        isDisabled
                          ? {
                              background: "var(--a2-danger-soft)",
                              borderColor: "var(--a2-danger)",
                              color: "var(--a2-danger)",
                            }
                          : {
                              background: "transparent",
                              borderColor: "transparent",
                              color: "var(--a2-text-muted)",
                            }
                      }
                      title={isDisabled ? "恢复启用该成员" : "禁止调用该成员"}
                      aria-label={isDisabled ? "恢复启用该成员" : "禁止调用该成员"}
                    >
                      <Icon icon={isDisabled ? Power : Ban} size={11} />
                    </button>

                    <button
                      type="button"
                      onClick={() => setActiveMenuSeatId(isMenuOpen ? null : seat.seatId)}
                      className="p-1 rounded-full transition-colors cursor-pointer text-xs"
                      style={{ color: "var(--a2-text-muted)" }}
                      title="成员设置"
                    >
                      <Icon icon={Ellipsis} size={13} />
                    </button>

                    {isMenuOpen && (
                      <div
                        className="absolute right-0 top-7 w-36 border rounded-xl py-1 z-30 text-xs font-mono"
                        style={{
                          background: "var(--a2-surface-raised)",
                          borderColor: "var(--a2-border-strong)",
                          color: "var(--a2-text)",
                          boxShadow: "var(--a2-shadow-md)",
                        }}
                      >
                        {!isLead ? (
                          <button
                            type="button"
                            onClick={async () => {
                              setActiveMenuSeatId(null);
                              setSeatActionError(null);
                              try {
                                await onSetRole?.(seat.seatId, "lead");
                              } catch (err: any) {
                                const msg = err?.message || "设为 Leader 失败";
                                setSeatActionError(msg);
                                onNotify?.({ type: "error", message: msg });
                              }
                            }}
                            className="w-full text-left px-3 py-1.5 flex items-center gap-1.5 cursor-pointer"
                            style={{ color: "var(--a2-accent)" }}
                          >
                            <Icon icon={Crown} size={12} /> 设为 Leader
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={async () => {
                              setActiveMenuSeatId(null);
                              setSeatActionError(null);
                              try {
                                await onSetRole?.(seat.seatId, "worker");
                              } catch (err: any) {
                                const msg = err?.message || "设为 Worker 失败";
                                setSeatActionError(msg);
                                onNotify?.({ type: "error", message: msg });
                              }
                            }}
                            className="w-full text-left px-3 py-1.5 flex items-center gap-1.5 cursor-pointer"
                            style={{ color: "var(--a2-text-secondary)" }}
                          >
                            <Icon icon={Briefcase} size={12} /> 设为 Worker
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={async () => {
                            setActiveMenuSeatId(null);
                            await handleToggleSeatDisabled(seat.seatId, !isDisabled);
                          }}
                          className="w-full text-left px-3 py-1.5 flex items-center gap-1.5 cursor-pointer border-t mt-0.5"
                          style={{
                            color: isDisabled ? "var(--a2-emerald)" : "var(--a2-amber)",
                            borderColor: "var(--a2-border)",
                          }}
                        >
                          <Icon icon={isDisabled ? Power : Ban} size={12} />
                          {isDisabled ? "启用该成员" : "禁用该成员"}
                        </button>
                        <button
                          type="button"
                          data-testid={`remove-seat-${seat.seatId}`}
                          disabled={removingSeatId === seat.seatId}
                          onClick={async () => {
                            setActiveMenuSeatId(null);
                            setSeatActionError(null);
                            if (onRequestConfirm) {
                              const confirmed = await onRequestConfirm({
                                title: `移出群聊成员「${primaryTitle}」`,
                                description: isLead
                                  ? `「${primaryTitle}」当前是 Leader，移出后未 @ 成员的默认消息将无法调度。确认将其移出群聊吗？`
                                  : `确认将「${primaryTitle}」(${seat.harness}) 移出当前群聊并从配置中移除吗？`,
                                confirmText: "移出群聊",
                                tone: "danger",
                              });
                              if (!confirmed) return;
                            }
                            setRemovingSeatId(seat.seatId);
                            try {
                              await onRemoveSeat?.(seat.seatId);
                            } catch (err: any) {
                              const msg = err?.message || "移出群聊失败";
                              setSeatActionError(msg);
                              onNotify?.({ type: "error", message: msg });
                            } finally {
                              setRemovingSeatId(null);
                            }
                          }}
                          className="w-full text-left px-3 py-1.5 flex items-center gap-1.5 cursor-pointer border-t mt-0.5 disabled:opacity-50"
                          style={{
                            color: "var(--a2-danger)",
                            borderColor: "var(--a2-border)",
                          }}
                        >
                          <Icon icon={Trash2} size={12} />{" "}
                          {removingSeatId === seat.seatId ? "移出中…" : "移出群聊"}
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                {/* Compact model & context line */}
                {(effectiveDisplayModel || hasContextMetrics) && (
                  <div className="mt-1.5 pt-1.5 border-t flex items-center justify-between gap-2 text-[9.5px] font-mono" style={{ borderColor: "var(--a2-border)" }}>
                    {effectiveDisplayModel ? (
                      <button
                        type="button"
                        onClick={() => onOpenSettings?.(seat.harness)}
                        className="truncate inline-flex items-center gap-1 cursor-pointer"
                        style={{
                          color: seat.actualModel
                            ? "var(--a2-emerald)"
                            : "var(--a2-text-muted)",
                        }}
                        title={`点击配置 ${seat.harness} 模型`}
                      >
                        <Icon icon={seat.actualModel ? Zap : Settings} size={9} />
                        <span className="truncate">{effectiveDisplayModel}</span>
                      </button>
                    ) : (
                      <span />
                    )}

                    {hasContextMetrics && (
                      <span
                        className="shrink-0 tabular-nums"
                        style={{
                          color: isNearCapacity
                            ? "var(--a2-amber)"
                            : "var(--a2-text-muted)",
                        }}
                        title={`上下文占用 ${(seat.contextUsed || 0).toLocaleString()} / ${seat.contextSize!.toLocaleString()}`}
                      >
                        {Math.round(contextRatio * 100)}% ctx
                      </span>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};

export const GroupMemberPanel = SeatFleetSection;

export const HarnessRail: React.FC<HarnessRailProps> = ({
  seats,
  sessions = [],
  currentSessionId,
  onSelectSession,
  onNewSessionClick,
  onRenameSession,
  onArchiveSession,
  onAddSeat,
  onSetRole,
  onRemoveSeat,
  onToggleSeatDisabled,
  onMentionSeat,
  onCancelSeat,
  availableHarnesses = [],
  harnessesInfo = [],
  onOpenSettings,
}) => {
  return (
    <aside
      className="w-full md:w-[280px] shrink-0 border-r flex flex-col h-full overflow-hidden select-none"
      style={{
        borderColor: "var(--a2-border)",
        background: "var(--a2-bg-alt)",
      }}
    >
      <SessionRailSection
        sessions={sessions}
        currentSessionId={currentSessionId}
        onSelectSession={onSelectSession}
        onNewSessionClick={onNewSessionClick}
        onRenameSession={onRenameSession}
        onArchiveSession={onArchiveSession}
      />
      <SeatFleetSection
        seats={seats}
        availableHarnesses={availableHarnesses}
        harnessesInfo={harnessesInfo}
        onAddSeat={onAddSeat}
        onSetRole={onSetRole}
        onRemoveSeat={onRemoveSeat}
        onToggleSeatDisabled={onToggleSeatDisabled}
        onMentionSeat={onMentionSeat}
        onCancelSeat={onCancelSeat}
        onOpenSettings={onOpenSettings}
      />
    </aside>
  );
};

const StatusIndicator: React.FC<{ status: string }> = ({ status }) => {
  switch (status) {
    case "disabled":
      return (
        <span
          className="sdot inline-block w-2 h-2 rounded-full shrink-0"
          style={{ background: "var(--a2-danger)" }}
          title="disabled"
        />
      );

    case "working":
      return (
        <span
          className="sdot inline-block w-2 h-2 rounded-full animate-pulse shrink-0"
          style={{ background: "var(--a2-amber)" }}
          title="working"
        />
      );

    case "waiting":
      return (
        <span
          className="sdot inline-block w-2.5 h-2.5 rounded-full border-2 animate-pulse shrink-0"
          style={{ borderColor: "var(--a2-amber)" }}
          title="waiting for approval"
        />
      );

    case "error":
      return (
        <span
          className="sdot inline-block w-2 h-2 rounded-full shrink-0"
          style={{ background: "var(--a2-danger)" }}
          title="error"
        />
      );

    case "offline":
      return (
        <span
          className="sdot inline-block w-2 h-2 rounded-full shrink-0"
          style={{ background: "var(--a2-text-muted)" }}
          title="offline"
        />
      );

    case "idle":
    default:
      return (
        <span
          className="sdot inline-block w-2 h-2 rounded-full shrink-0"
          style={{ background: "var(--a2-emerald)" }}
          title="idle"
        />
      );
  }
};
