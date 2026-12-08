import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  X,
  Paperclip,
  CheckCircle2,
  TriangleAlert,
  ChevronUp,
  ChevronDown,
  ChevronRight,
  Loader2,
  Square,
  PauseCircle,
  Brain,
  ClipboardCheck,
  FileText,
  Image as ImageIcon,
  Sparkles,
  MousePointerClick,
  Info,
  Gauge,
  Cpu,
  DatabaseZap,
  Archive,
  Plus,
  User,
  Layers,
  Pencil,
  Undo2,
  RotateCcw,
  Check,
  AtSign,
  Send,
  Users,
  CornerDownRight,
} from "lucide-react";
import { Icon, HarnessBadge } from "./Icon.js";
import {
  redactSensitiveText,
  redactSensitiveValue,
  type A2uiSurfaceState,
  type Attachment,
  type SessionTelemetry,
} from "@orbit/protocol";
import type { ActionPayload } from "@a2ui/web_core/v1_0";
import type { SeatView } from "../transport/types.js";
import type { ChatMessage } from "../state/reduce.js";
import { useTypewriter } from "./useTypewriter.js";
import { A2uiSurfaceCard } from "../a2ui/A2uiSurfaceCard.js";
import { prepareChatTextForA2uiDisplay } from "../a2ui/streamUtils.js";
import { MarkdownView } from "./MarkdownView.js";
import { selectActiveContextSummary } from "./contextTelemetry.js";
import { HARNESS_CONFIG } from "./HarnessRail.js";
import type { ToastItem } from "./FeedbackOverlay.js";
import type { OrbitRuntimeMode } from "../a2ui/context.js";
import { STUDYHACK_STARTER_SCENARIOS } from "../standalone/scenarios.js";

const ATTACH_FILES_EVENT = "orbit:attach-files";

function formatCompactTokens(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 100_000) return `${(value / 1_000).toFixed(1)}k`;
  return value.toLocaleString();
}

function getSeatDisplayName(seat?: SeatView, seatId?: string): string {
  if (seat?.label && seat.label.trim()) return seat.label.trim();
  if (seatId) {
    const tail = seatId.split("/").pop();
    if (tail) return tail;
  }
  return "Agent";
}

function resolveSeatMentionsFromText(
  text: string,
  seats: Record<string, SeatView>,
): { targets: SeatView[]; isBroadcast: boolean } {
  const list = Object.values(seats);
  const regex = /(?:^|[\s,，。:：;；(（\[【])@([^\s@,:;，。：；)）\]】]+)/g;
  const targets: SeatView[] = [];
  const seen = new Set<string>();
  let isBroadcast = false;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    const token = (match[1] || "").trim().toLowerCase();
    if (!token) continue;
    if (
      token === "all" ||
      token === "everyone" ||
      token === "所有人" ||
      token === "全体" ||
      token === "全体成员"
    ) {
      isBroadcast = true;
      for (const s of list) {
        if (!s.disabled && s.status !== "offline" && !seen.has(s.seatId)) {
          seen.add(s.seatId);
          targets.push(s);
        }
      }
      continue;
    }

    const found =
      list.find((s) => s.seatId.toLowerCase() === token) ||
      list.find((s) => s.label?.trim().toLowerCase() === token) ||
      list.find((s) => (s.seatId.split("/").pop() || "").toLowerCase() === token) ||
      list.find((s) => s.harness.toLowerCase() === token);

    if (found && !seen.has(found.seatId)) {
      seen.add(found.seatId);
      targets.push(found);
    }
  }

  return { targets, isBroadcast };
}

export interface ChatPanelProps {
  messages: ChatMessage[];
  subThreads?: Record<string, ChatMessage[]>;
  a2uiSurfaces?: Record<string, A2uiSurfaceState>;
  seats?: Record<string, SeatView>;
  sessionMetrics?: SessionTelemetry;
  sessionTitle?: string;
  smoothTyping?: boolean;
  isSubmitting?: boolean;
  thinkingSeconds?: number;
  lastWarning?: {
    runId?: string;
    code: string;
    message: string;
    timestamp: string;
  } | null;
  currentSessionId?: string;
  isCompacting?: boolean;
  onCompactContext?: () => void;
  onNewSessionClick?: () => void;
  showComposer?: boolean;
  onSendMessage?: (text: string, attachments?: string[], mentions?: string[]) => void;
  onMentionSeat?: (seat: SeatView) => void;
  onCancel?: () => void;
  onCancelSeat?: (seatId: string) => void;
  onRecallMessage?: (msg: ChatMessage) => void;
  onEditMessage?: (msg: ChatMessage, nextText: string) => void;
  onRestoreDraft?: (text: string) => void;
  onAgentSurfaceAction?: (
    action: ActionPayload,
    surfaceState: A2uiSurfaceState,
  ) => void;
  onNotify?: (toast: Omit<ToastItem, "id">) => void;
  runtimeMode?: OrbitRuntimeMode;
  hasByokConfigured?: boolean;
}

export interface ComposerBarProps {
  isSubmitting?: boolean;
  currentSessionId?: string;
  seats?: Record<string, SeatView>;
  sessionMetrics?: SessionTelemetry;
  isCompacting?: boolean;
  onCompactContext?: () => void;
  onNewSessionClick?: () => void;
  onSendMessage?: (text: string, attachments?: string[], mentions?: string[]) => void;
  onCancel?: () => void;
  onMessageSent?: () => void;
  onNotify?: (toast: Omit<ToastItem, "id">) => void;
  draftSeed?: { text: string; seq: number; append?: boolean } | null;
  runtimeMode?: OrbitRuntimeMode;
}

interface MentionOption {
  id: string;
  mentionText: string;
  title: string;
  subtitle: string;
  harness?: string;
  isLead?: boolean;
  isBroadcast?: boolean;
  disabled?: boolean;
}

export const ComposerBar: React.FC<ComposerBarProps> = ({
  isSubmitting,
  currentSessionId,
  seats = {},
  sessionMetrics,
  isCompacting,
  onCompactContext,
  onNewSessionClick,
  onSendMessage,
  onCancel,
  onMessageSent,
  onNotify,
  draftSeed,
  runtimeMode,
}) => {
  const [inputText, setInputText] = useState("");
  const [pendingAttachments, setPendingAttachments] = useState<Attachment[]>([]);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [mentionQuery, setMentionQuery] = useState<{
    start: number;
    end: number;
    query: string;
  } | null>(null);
  const [mentionActiveIdx, setMentionActiveIdx] = useState(0);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const seatList = useMemo(() => {
    return Object.values(seats).sort((a, b) => {
      if (a.role === "lead" && b.role !== "lead") return -1;
      if (a.role !== "lead" && b.role === "lead") return 1;
      return getSeatDisplayName(a, a.seatId).localeCompare(
        getSeatDisplayName(b, b.seatId),
      );
    });
  }, [seats]);

  const leadSeat = seatList.find((s) => s.role === "lead");
  const parsedMentions = useMemo(
    () => resolveSeatMentionsFromText(inputText, seats),
    [inputText, seats],
  );

  // Sync textarea auto-height
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(132, Math.max(40, el.scrollHeight))}px`;
  }, [inputText]);

  useEffect(() => {
    if (!draftSeed) return;
    setInputText((prev) => {
      if (!draftSeed.append) return draftSeed.text;
      const token = draftSeed.text.trim();
      if (prev.includes(token)) return prev;
      const needsSpace = prev.length > 0 && !/\s$/.test(prev);
      return `${prev}${needsSpace ? " " : ""}${draftSeed.text}`;
    });
    const focusTimer = setTimeout(() => {
      const el = inputRef.current;
      if (el) {
        el.focus();
        const len = el.value.length;
        try {
          el.setSelectionRange(len, len);
        } catch {}
      }
    }, 0);
    return () => clearTimeout(focusTimer);
  }, [draftSeed]);

  const mentionOptions: MentionOption[] = useMemo(() => {
    if (!mentionQuery) return [];
    const q = mentionQuery.query.toLowerCase();
    const opts: MentionOption[] = [
      {
        id: "__all__",
        mentionText: "@all ",
        title: "all (全体成员)",
        subtitle: "并行发送给所有在线成员",
        isBroadcast: true,
      },
      ...seatList.map((s) => {
        const name = getSeatDisplayName(s, s.seatId);
        return {
          id: s.seatId,
          mentionText: `@${name} `,
          title: name,
          subtitle: `${HARNESS_CONFIG[s.harness]?.label || s.harness} · ${
            s.role === "lead" ? "Leader" : "Worker"
          }${s.disabled ? " · 已禁止" : s.status === "offline" ? " · 离线" : ""}`,
          harness: s.harness,
          isLead: s.role === "lead",
          disabled: Boolean(s.disabled) || s.status === "offline",
        };
      }),
    ];
    if (!q) return opts;
    return opts.filter(
      (o) =>
        o.title.toLowerCase().includes(q) ||
        o.id.toLowerCase().includes(q) ||
        o.subtitle.toLowerCase().includes(q),
    );
  }, [mentionQuery, seatList]);

  useEffect(() => {
    setMentionActiveIdx(0);
  }, [mentionQuery?.query]);

  const detectMentionTrigger = (value: string, cursorPos: number | null) => {
    if (cursorPos === null || cursorPos < 0) {
      setMentionQuery(null);
      return;
    }
    const before = value.slice(0, cursorPos);
    const match = before.match(/(?:^|[\s,，。:：;；(（\[【])@([^\s@,:;，。：；)）\]】]*)$/);
    if (!match) {
      setMentionQuery(null);
      return;
    }
    const query = match[1] ?? "";
    const atIndex = cursorPos - query.length - 1;
    setMentionQuery({ start: atIndex, end: cursorPos, query });
  };

  const applyMentionOption = (opt: MentionOption) => {
    if (!mentionQuery || opt.disabled) return;
    const before = inputText.slice(0, mentionQuery.start);
    const after = inputText.slice(mentionQuery.end);
    const nextValue = `${before}${opt.mentionText}${after}`;
    setInputText(nextValue);
    setMentionQuery(null);
    const nextCursor = before.length + opt.mentionText.length;
    setTimeout(() => {
      const el = inputRef.current;
      if (el) {
        el.focus();
        try {
          el.setSelectionRange(nextCursor, nextCursor);
        } catch {}
      }
    }, 0);
  };

  const handleFileUpload = async (files: FileList | File[]) => {
    if (!files || files.length === 0) return;
    setIsUploading(true);
    setUploadError(null);

    const notifyUpload = (type: "warning" | "error", msg: string) => {
      if (onNotify) {
        onNotify({ type, message: msg });
      } else {
        setUploadError(msg);
      }
    };

    for (const file of Array.from(files)) {
      if (file.size > 20 * 1024 * 1024) {
        notifyUpload("warning", `文件 "${file.name}" 超过 20MB 上限`);
        continue;
      }
      const currentImages = pendingAttachments.filter((a) => a.kind === "image").length;
      if (file.type.startsWith("image/") && currentImages >= 4) {
        notifyUpload("warning", "单条消息最多附加 4 张图片");
        continue;
      }

      try {
        if (runtimeMode === "standalone") {
          const isImage = file.type.startsWith("image/");
          const localAtt: Attachment = {
            id: `att_local_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            name: file.name,
            mime: file.type || "application/octet-stream",
            size: file.size,
            kind: isImage ? "image" : "file",
            sha256: "browser-local",
            url: isImage ? URL.createObjectURL(file) : undefined,
          };
          setPendingAttachments((prev) => [...prev, localAtt]);
          continue;
        }

        const formData = new FormData();
        formData.append("file", file);

        const sessQuery = currentSessionId
          ? `?session=${encodeURIComponent(currentSessionId)}`
          : "";
        const res = await fetch(`/api/attachments${sessQuery}`, {
          method: "POST",
          body: formData,
        });

        if (!res.ok) {
          const errJson = await res.json().catch(() => ({}));
          throw new Error(errJson.error || "上传附件失败");
        }

        const att: Attachment = await res.json();
        setPendingAttachments((prev) => [...prev, att]);
      } catch (err: any) {
        notifyUpload("error", `上传失败: ${err.message}`);
      }
    }
    setIsUploading(false);
  };

  useEffect(() => {
    const onExternalFiles = (e: Event) => {
      const files = (e as CustomEvent<FileList | File[]>).detail;
      if (files && files.length > 0) {
        void handleFileUpload(files);
      }
    };
    window.addEventListener(ATTACH_FILES_EVENT, onExternalFiles);
    return () => window.removeEventListener(ATTACH_FILES_EVENT, onExternalFiles);
  });

  const handlePaste = (e: React.ClipboardEvent) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const files: File[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item && item.kind === "file") {
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
    if (files.length > 0) {
      void handleFileUpload(files);
    }
  };

  const submitCurrentMessage = () => {
    if (!inputText.trim() && pendingAttachments.length === 0) return;
    const explicitSeatIds = parsedMentions.targets.map((s) => s.seatId);
    onSendMessage?.(
      inputText,
      pendingAttachments.map((a) => a.id),
      explicitSeatIds.length > 0 ? explicitSeatIds : undefined,
    );
    setInputText("");
    setPendingAttachments([]);
    setMentionQuery(null);
    onMessageSent?.();
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    submitCurrentMessage();
  };

  const contextSummary = selectActiveContextSummary(seats);

  return (
    <div
      className="px-4 md:px-6 pt-3 pb-2.5 border-t shrink-0 z-10 relative"
      style={{
        borderColor: "var(--a2-border)",
        background: "var(--a2-bg-alt)",
      }}
    >
      <div className="max-w-4xl mx-auto w-full relative">
      {/* @ Mention Autocomplete Popover */}
      {mentionQuery && mentionOptions.length > 0 && (
        <div
          data-testid="mention-popover"
          className="absolute left-4 bottom-full mb-2 w-80 max-w-[calc(100%-2rem)] rounded-xl border p-1.5 z-40"
          style={{
            background: "var(--a2-surface-raised)",
            borderColor: "var(--a2-border-strong)",
            boxShadow: "var(--a2-shadow-lg)",
          }}
        >
          <div
            className="px-2 py-1 text-[10px] font-mono flex items-center justify-between"
            style={{ color: "var(--a2-text-muted)" }}
          >
            <span>选择要 @ 的群成员</span>
            <span>Enter / Tab 确认</span>
          </div>
          <div className="max-h-56 overflow-y-auto space-y-0.5">
            {mentionOptions.map((opt, idx) => {
              const active = idx === mentionActiveIdx;
              const cfg = opt.harness ? HARNESS_CONFIG[opt.harness] : undefined;
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={opt.disabled}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    applyMentionOption(opt);
                  }}
                  className={`w-full text-left px-2.5 py-1.5 rounded-lg flex items-center gap-2 transition-colors ${
                    opt.disabled ? "opacity-45 cursor-not-allowed" : "cursor-pointer"
                  }`}
                  style={{
                    background: active ? "var(--a2-accent-soft)" : "transparent",
                    color: "var(--a2-text)",
                  }}
                >
                  {opt.isBroadcast ? (
                    <span
                      className="w-6 h-6 rounded-[7px] inline-flex items-center justify-center border shrink-0"
                      style={{
                        background: "var(--a2-accent-soft)",
                        borderColor: "var(--a2-accent)",
                        color: "var(--a2-accent)",
                      }}
                    >
                      <Icon icon={Users} size={13} />
                    </span>
                  ) : (
                    <HarnessBadge
                      harness={opt.harness || "agent"}
                      lead={opt.isLead}
                      color={cfg?.color || "var(--a2-accent)"}
                      size={24}
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-medium truncate">{opt.title}</div>
                    <div
                      className="text-[10px] font-mono truncate"
                      style={{ color: "var(--a2-text-muted)" }}
                    >
                      {opt.subtitle}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {contextSummary.needsCompact && (
        <div
          data-testid="context-threshold-banner"
          className="mb-2.5 px-3 py-2 rounded-xl border flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono"
          style={{
            background: contextSummary.nearCritical
              ? "var(--a2-danger-soft)"
              : "var(--a2-amber-soft)",
            borderColor: contextSummary.nearCritical
              ? "var(--a2-danger)"
              : "var(--a2-amber)",
            color: contextSummary.nearCritical
              ? "var(--a2-danger)"
              : "var(--a2-amber)",
          }}
        >
          <span className="inline-flex items-center gap-1.5 min-w-0">
            <Icon icon={TriangleAlert} size={13} className="shrink-0" />
            <span>
              当前上下文已使用 {contextSummary.percent}% (
              {(contextSummary.used / 1000).toFixed(1)}k /{" "}
              {(contextSummary.size / 1000).toFixed(0)}k)，超过阈值 (75%)，建议压缩或新开群聊
            </span>
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            {onCompactContext && (
              <button
                type="button"
                data-testid="compact-context-btn"
                disabled={isSubmitting || isCompacting}
                onClick={onCompactContext}
                className="px-2.5 py-1 rounded-full border text-[10.5px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                style={{
                  background: "var(--a2-accent)",
                  borderColor: "var(--a2-accent)",
                  color: "var(--a2ui-color-on-primary)",
                }}
              >
                <Icon icon={Archive} size={11} />
                <span>{isCompacting ? "压缩中…" : "压缩上下文"}</span>
              </button>
            )}
            {onNewSessionClick && (
              <button
                type="button"
                data-testid="compact-new-session-btn"
                onClick={onNewSessionClick}
                className="px-2.5 py-1 rounded-full border text-[10.5px] font-medium inline-flex items-center gap-1 cursor-pointer"
                style={{
                  background: "var(--a2-surface)",
                  borderColor: "var(--a2-border-strong)",
                  color: "var(--a2-text)",
                }}
              >
                <Icon icon={Plus} size={11} />
                <span>新开群聊</span>
              </button>
            )}
          </div>
        </div>
      )}

      {uploadError && (
        <div
          className="mb-2 px-3 py-1.5 rounded-lg border text-[11px] font-mono flex items-center justify-between gap-2"
          style={{
            background: "var(--a2-danger-soft)",
            borderColor: "var(--a2-danger)",
            color: "var(--a2-danger)",
          }}
        >
          <span>{uploadError}</span>
          <button
            type="button"
            onClick={() => setUploadError(null)}
            className="cursor-pointer"
            aria-label="关闭上传错误提示"
          >
            <Icon icon={X} size={11} />
          </button>
        </div>
      )}

      {pendingAttachments.length > 0 && (
        <div className="flex flex-wrap gap-2 mb-2">
          {pendingAttachments.map((att) => (
            <div
              key={att.id}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-xs font-mono"
              style={{
                background: "var(--a2-surface-raised)",
                borderColor: "var(--a2-border-strong)",
                color: "var(--a2-text)",
              }}
            >
              <span className="flex items-center">
                {att.kind === "image" ? (
                  <Icon icon={ImageIcon} size={12} className="text-[var(--a2-text-secondary)]" />
                ) : (
                  <Icon icon={FileText} size={12} className="text-[var(--a2-text-secondary)]" />
                )}
              </span>
              <span className="truncate max-w-[160px]">{att.name}</span>
              <button
                type="button"
                onClick={() =>
                  setPendingAttachments((prev) => prev.filter((a) => a.id !== att.id))
                }
                className="ml-1 cursor-pointer font-bold"
                style={{ color: "var(--a2-danger)" }}
                title="移除此附件"
              >
                <Icon icon={X} size={12} />
              </button>
            </div>
          ))}
        </div>
      )}

      <form onSubmit={handleSubmit} className="orbit-composer-box rounded-2xl p-2.5 space-y-2 w-full">
        <input
          type="file"
          ref={fileInputRef}
          multiple
          onChange={(e) => e.target.files && handleFileUpload(e.target.files)}
          className="hidden"
        />

        <textarea
          ref={inputRef}
          id="composer-input"
          rows={1}
          value={inputText}
          onChange={(e) => {
            const val = e.target.value;
            setInputText(val);
            detectMentionTrigger(val, e.target.selectionStart);
          }}
          onClick={(e) =>
            detectMentionTrigger(e.currentTarget.value, e.currentTarget.selectionStart)
          }
          onKeyUp={(e) => {
            if (
              e.key !== "ArrowUp" &&
              e.key !== "ArrowDown" &&
              e.key !== "Enter" &&
              e.key !== "Tab" &&
              e.key !== "Escape"
            ) {
              detectMentionTrigger(e.currentTarget.value, e.currentTarget.selectionStart);
            }
          }}
          onKeyDown={(e) => {
            if (mentionQuery && mentionOptions.length > 0) {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setMentionActiveIdx((i) => (i + 1) % mentionOptions.length);
                return;
              }
              if (e.key === "ArrowUp") {
                e.preventDefault();
                setMentionActiveIdx(
                  (i) => (i - 1 + mentionOptions.length) % mentionOptions.length,
                );
                return;
              }
              if (e.key === "Enter" || e.key === "Tab") {
                const chosen = mentionOptions[mentionActiveIdx];
                if (chosen && !chosen.disabled) {
                  e.preventDefault();
                  applyMentionOption(chosen);
                  return;
                }
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setMentionQuery(null);
                return;
              }
            }
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              submitCurrentMessage();
            }
          }}
          onPaste={handlePaste}
          placeholder="输入研究问题或 @点名成员协同…（Enter 发送，Shift+Enter 换行）"
          className="w-full bg-transparent px-1.5 py-1 text-[13px] leading-relaxed focus:outline-none resize-none overflow-y-auto"
          style={{
            color: "var(--a2-text)",
            minHeight: 36,
            maxHeight: 140,
          }}
        />

        <div className="flex items-center justify-between gap-2 pt-1 border-t" style={{ borderColor: "var(--a2-border)" }}>
          <div className="flex items-center gap-1.5 min-w-0 flex-1 overflow-x-auto">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={isUploading}
              className="p-1.5 rounded-lg border transition-colors cursor-pointer disabled:opacity-50 shrink-0"
              style={{
                background: "var(--a2-surface-subtle)",
                borderColor: "var(--a2-border)",
                color: "var(--a2-text-secondary)",
              }}
              title="添加附件或图片 (支持粘贴和拖拽)"
            >
              <Icon icon={Paperclip} size={14} />
            </button>

            <button
              type="button"
              onClick={() => {
                const el = inputRef.current;
                const pos = el?.selectionStart ?? inputText.length;
                const needsSpace = pos > 0 && !/\s$/.test(inputText.slice(0, pos));
                const insert = `${needsSpace ? " " : ""}@`;
                const nextVal = inputText.slice(0, pos) + insert + inputText.slice(pos);
                setInputText(nextVal);
                const nextPos = pos + insert.length;
                setTimeout(() => {
                  if (inputRef.current) {
                    inputRef.current.focus();
                    try {
                      inputRef.current.setSelectionRange(nextPos, nextPos);
                    } catch {}
                    detectMentionTrigger(nextVal, nextPos);
                  }
                }, 0);
              }}
              className="p-1.5 rounded-lg border transition-colors cursor-pointer shrink-0"
              style={{
                background: "var(--a2-surface-subtle)",
                borderColor: "var(--a2-border)",
                color: "var(--a2-accent)",
              }}
              title="点名群成员 (@)"
              aria-label="提及成员"
            >
              <Icon icon={AtSign} size={14} />
            </button>

            {/* Routing Target Preview Bar */}
            <div
              data-testid="routing-preview-bar"
              className="flex items-center gap-1.5 text-[10.5px] font-mono min-w-0 truncate pl-1"
              style={{ color: "var(--a2-text-muted)" }}
            >
              {parsedMentions.targets.length > 0 ? (
                <>
                  <span className="shrink-0">
                    {parsedMentions.targets.length > 1 ? "并行发给" : "直连"}
                  </span>
                  {parsedMentions.targets.map((seat) => {
                    const name = getSeatDisplayName(seat, seat.seatId);
                    const isUnavailable = seat.disabled || seat.status === "offline";
                    return (
                      <span
                        key={seat.seatId}
                        className="px-1.5 py-0.5 rounded-md border text-[10px] shrink-0"
                        style={{
                          background: isUnavailable
                            ? "var(--a2-danger-soft)"
                            : "var(--a2-accent-soft)",
                          borderColor: isUnavailable ? "var(--a2-danger)" : "var(--a2-accent)",
                          color: isUnavailable ? "var(--a2-danger)" : "var(--a2-accent)",
                        }}
                      >
                        @{name}
                        {seat.disabled ? " (已禁止)" : seat.status === "offline" ? " (离线)" : ""}
                      </span>
                    );
                  })}
                </>
              ) : (
                <span className="truncate">
                  默认 Leader ({leadSeat ? getSeatDisplayName(leadSeat, leadSeat.seatId) : "未配置"}) 统筹
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {isSubmitting && onCancel && (
              <button
                type="button"
                onClick={onCancel}
                className="px-2.5 py-1.5 text-[11px] font-medium font-mono rounded-xl transition-colors flex items-center gap-1 shrink-0 cursor-pointer border"
                style={{
                  background: "var(--a2-danger-soft)",
                  borderColor: "var(--a2-danger)",
                  color: "var(--a2-danger)",
                }}
                title="暂停全部正在处理的成员"
              >
                <Icon icon={Square} size={10} />
                <span>暂停</span>
              </button>
            )}

            <button
              type="submit"
              data-testid="send-message-btn"
              disabled={!inputText.trim() && pendingAttachments.length === 0}
              className={
                "px-3.5 py-1.5 text-[11.5px] font-semibold font-mono rounded-xl transition-all flex items-center gap-1.5 shrink-0 border " +
                (!inputText.trim() && pendingAttachments.length === 0
                  ? "cursor-not-allowed opacity-45"
                  : "cursor-pointer hover:brightness-110")
              }
              style={
                !inputText.trim() && pendingAttachments.length === 0
                  ? {
                      background: "var(--a2-surface-raised)",
                      borderColor: "var(--a2-border)",
                      color: "var(--a2-text-muted)",
                    }
                  : {
                      background: "var(--a2-accent)",
                      borderColor: "var(--a2-accent)",
                      color: "var(--a2ui-color-on-primary)",
                    }
              }
            >
              <Icon icon={Send} size={12} />
              <span>{isUploading ? "上传中…" : "发送"}</span>
            </button>
          </div>
        </div>
      </form>

      {(() => {
        const inputTok = sessionMetrics?.totalInputTokens ?? 0;
        const outputTok = sessionMetrics?.totalOutputTokens ?? 0;
        const cacheReadTok = sessionMetrics?.cacheReadTokens ?? 0;
        const cacheCreateTok = sessionMetrics?.cacheCreationTokens ?? 0;
        const totalTok = sessionMetrics?.totalTokens ?? 0;
        const durationMs = sessionMetrics?.outputDurationMs ?? 0;
        const runCount = sessionMetrics?.runCount ?? 0;

        const speedLabel =
          outputTok > 0 && durationMs > 0
            ? `${(() => {
                const tps = outputTok / (durationMs / 1000);
                return tps >= 100 ? tps.toFixed(0) : tps.toFixed(1);
              })()} tok/s`
            : "-- tok/s";
        const totalLabel = totalTok > 0 ? `${formatCompactTokens(totalTok)} tok` : "0 tok";
        const promptUniverse = inputTok + cacheReadTok + cacheCreateTok;
        const cacheRateLabel =
          promptUniverse > 0 ? `${((cacheReadTok / promptUniverse) * 100).toFixed(1)}%` : "--%";

        const tooltip = `会话统计 (${runCount} 次运行) | 输入: ${inputTok.toLocaleString()} · 输出: ${outputTok.toLocaleString()} · 缓存读取: ${cacheReadTok.toLocaleString()} · 缓存创建: ${cacheCreateTok.toLocaleString()} · 总计: ${totalTok.toLocaleString()} tok${
          durationMs > 0 ? ` · 耗时: ${(durationMs / 1000).toFixed(1)}s` : ""
        }`;

        return (
          <div
            data-testid="session-telemetry-bar"
            title={tooltip}
            className="mt-2 pt-1.5 flex items-center justify-between gap-x-3 text-[10.5px] font-mono tabular-nums overflow-x-auto whitespace-nowrap"
            style={{
              color: "var(--a2-text-muted)",
            }}
          >
            <div className="flex items-center gap-x-3.5 shrink-0">
              <span className="inline-flex items-center gap-1.5" data-testid="telemetry-speed">
                <Icon icon={Gauge} size={12} className="text-[var(--a2-accent)]" />
                <span>速度</span>
                <strong className="font-semibold" style={{ color: "var(--a2-text-secondary)" }}>
                  {speedLabel}
                </strong>
              </span>
              <span className="inline-flex items-center gap-1.5" data-testid="telemetry-tokens">
                <Icon icon={Cpu} size={12} className="text-[var(--a2-accent)]" />
                <span>Token</span>
                <strong className="font-semibold" style={{ color: "var(--a2-text-secondary)" }}>
                  {totalLabel}
                </strong>
              </span>
              <span className="inline-flex items-center gap-1.5" data-testid="telemetry-cache">
                <Icon icon={DatabaseZap} size={12} className="text-[var(--a2-emerald)]" />
                <span>缓存命中</span>
                <strong className="font-semibold" style={{ color: "var(--a2-text-secondary)" }}>
                  {cacheRateLabel}
                </strong>
              </span>
              <span
                className="inline-flex items-center gap-1.5"
                data-testid="telemetry-context"
                title={
                  contextSummary.hasData
                    ? `${contextSummary.seatLabel} 上下文占用 ${contextSummary.used.toLocaleString()} / ${contextSummary.size.toLocaleString()}`
                    : "等待 Agent 完成首轮对话以采集上下文窗口"
                }
              >
                <Icon
                  icon={Layers}
                  size={12}
                  className={
                    contextSummary.nearCritical
                      ? "text-[var(--a2-danger)]"
                      : contextSummary.needsCompact
                        ? "text-[var(--a2-amber)]"
                        : "text-[var(--a2-accent)]"
                  }
                />
                <span>上下文</span>
                <strong
                  className="font-semibold"
                  style={{
                    color: contextSummary.nearCritical
                      ? "var(--a2-danger)"
                      : contextSummary.needsCompact
                        ? "var(--a2-amber)"
                        : "var(--a2-text-secondary)",
                  }}
                >
                  {contextSummary.hasData
                    ? `${(contextSummary.used / 1000).toFixed(1)}k / ${(
                        contextSummary.size / 1000
                      ).toFixed(0)}k (${contextSummary.percent}%)`
                    : "--"}
                </strong>
                {onCompactContext && (
                  <button
                    type="button"
                    disabled={isSubmitting || isCompacting}
                    onClick={onCompactContext}
                    className="ml-0.5 px-1.5 py-0.5 rounded-full border text-[9.5px] cursor-pointer disabled:opacity-40 transition-colors"
                    style={{
                      background: contextSummary.needsCompact
                        ? "var(--a2-amber-soft)"
                        : "var(--a2-surface-subtle)",
                      borderColor: contextSummary.needsCompact
                        ? "var(--a2-amber)"
                        : "var(--a2-border)",
                      color: contextSummary.needsCompact
                        ? "var(--a2-amber)"
                        : "var(--a2-text-secondary)",
                    }}
                    title="压缩当前上下文并保留轻量摘要"
                  >
                    {isCompacting ? "压缩中…" : "Compact"}
                  </button>
                )}
              </span>
            </div>
            {runCount > 0 && (
              <span className="text-[10px] shrink-0" style={{ color: "var(--a2-text-muted)" }}>
                {runCount} runs
              </span>
            )}
          </div>
        );
      })()}
      </div>
    </div>
  );
};

export const ChatPanel: React.FC<ChatPanelProps> = ({
  messages,
  subThreads = {},
  a2uiSurfaces = {},
  seats = {},
  sessionMetrics,
  sessionTitle = "Orbit 群聊室",
  smoothTyping = true,
  isSubmitting,
  thinkingSeconds,
  lastWarning,
  currentSessionId,
  isCompacting,
  onCompactContext,
  onNewSessionClick,
  showComposer = true,
  onSendMessage,
  onMentionSeat,
  onCancel,
  onCancelSeat,
  onRecallMessage,
  onEditMessage,
  onRestoreDraft,
  onAgentSurfaceAction,
  onNotify,
  runtimeMode,
  hasByokConfigured,
}) => {
  const [isDragOver, setIsDragOver] = useState(false);
  const [localDraftSeed, setLocalDraftSeed] = useState<{
    text: string;
    seq: number;
    append?: boolean;
  } | null>(null);

  const handleRestoreDraftInternal = (text: string) => {
    if (onRestoreDraft) {
      onRestoreDraft(text);
    } else {
      setLocalDraftSeed({ text, seq: Date.now(), append: false });
    }
  };

  const seatList = Object.values(seats);
  const availableMembers = seatList.filter((s) => !s.disabled && s.status !== "offline");
  const busyMembers = seatList.filter(
    (s) => s.status === "working" || s.status === "waiting",
  );
  const hasBusy = Boolean(isSubmitting) || busyMembers.length > 0;

  const scrollRef = useRef<HTMLDivElement>(null);
  const userScrolledUpRef = useRef(false);

  const handleScroll = () => {
    if (!scrollRef.current) return;
    const { scrollTop, scrollHeight, clientHeight } = scrollRef.current;
    const isAtBottom = scrollHeight - scrollTop - clientHeight < 40;
    userScrolledUpRef.current = !isAtBottom;
  };

  useEffect(() => {
    if (scrollRef.current && !userScrolledUpRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, hasBusy, thinkingSeconds]);

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
    if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
      window.dispatchEvent(
        new CustomEvent(ATTACH_FILES_EVENT, { detail: e.dataTransfer.files }),
      );
    }
  };

  return (
    <section
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragOver(true);
      }}
      onDragLeave={() => setIsDragOver(false)}
      onDrop={handleDrop}
      className={`flex-1 min-h-0 flex flex-col relative overflow-hidden select-text ${
        isDragOver ? "ring-2 ring-inset" : ""
      }`}
      style={{
        backgroundColor: "var(--a2-bg)",
        boxShadow: isDragOver ? "inset 0 0 0 2px var(--a2-accent)" : undefined,
      }}
    >
      {/* Group Chat Header */}
      <div
        className="h-11 border-b px-4 flex items-center justify-between gap-3 shrink-0 select-none z-10"
        style={{
          borderColor: "var(--a2-border)",
          background: "var(--a2-bg-alt)",
        }}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <span
            className="w-2 h-2 rounded-full shrink-0"
            style={{ background: hasBusy ? "var(--a2-amber)" : "var(--a2-emerald)" }}
          />
          <h1
            className="text-xs font-semibold truncate"
            style={{ color: "var(--a2-text)" }}
            title={sessionTitle}
          >
            {sessionTitle}
          </h1>
          <span
            className="text-[10.5px] font-mono px-2 py-0.5 rounded-full border shrink-0"
            style={{
              background: "var(--a2-surface)",
              borderColor: "var(--a2-border)",
              color: "var(--a2-text-muted)",
            }}
          >
            {seatList.length} 成员
          </span>
        </div>

        {/* Quick @ member pills */}
        <div className="flex items-center gap-1.5 overflow-x-auto">
          {availableMembers.slice(0, 6).map((seat) => {
            const name = getSeatDisplayName(seat, seat.seatId);
            const cfg = HARNESS_CONFIG[seat.harness];
            const isSeatBusy = seat.status === "working" || seat.status === "waiting";
            return (
              <button
                key={seat.seatId}
                type="button"
                onClick={() => {
                  if (onMentionSeat) {
                    onMentionSeat(seat);
                  } else {
                    setLocalDraftSeed({ text: `@${name} `, seq: Date.now(), append: true });
                  }
                }}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10.5px] font-mono cursor-pointer transition-colors shrink-0"
                style={{
                  background: isSeatBusy ? "var(--a2-amber-soft)" : "var(--a2-surface)",
                  borderColor: isSeatBusy ? "var(--a2-amber)" : "var(--a2-border)",
                  color: "var(--a2-text-secondary)",
                }}
                title={`点击 @${name}`}
              >
                <span
                  className="w-1.5 h-1.5 rounded-full shrink-0"
                  style={{
                    background: isSeatBusy
                      ? "var(--a2-amber)"
                      : cfg?.color || "var(--a2-accent)",
                  }}
                />
                <span>@{name}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Message stream */}
      <div
        ref={scrollRef}
        data-testid="chat-scroll-container"
        onScroll={handleScroll}
        className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-5 md:px-7 py-5"
      >
        <div className="max-w-4xl mx-auto w-full h-full flex flex-col gap-4">
        {messages.length === 0 && !hasBusy ? (
          <div
            className="flex-1 flex flex-col items-center justify-center gap-6 text-xs font-mono text-center px-2 py-6"
            style={{ color: "var(--a2-text-muted)" }}
          >
            <div className="flex flex-col items-center gap-2 max-w-xl">
              <div
                className="w-9 h-9 rounded-2xl border flex items-center justify-center"
                style={{
                  background: "var(--a2-accent-soft)",
                  borderColor: "var(--a2-accent)",
                  color: "var(--a2-accent)",
                }}
              >
                <Icon icon={Sparkles} size={18} />
              </div>
              <div className="text-sm font-semibold" style={{ color: "var(--a2-text)" }}>
                欢迎来到 Orbit 群聊：直接提问将由 Leader 统筹，或输入 @点名指定成员干活
              </div>
              {runtimeMode === "standalone" && (
                <div className="text-[11px] leading-relaxed" style={{ color: "var(--a2-text-muted)" }}>
                  {hasByokConfigured
                    ? "已启用 BYOK 实时大模型模式（数据与密钥仅保存在当前浏览器）"
                    : "免登录在线沙箱（单浏览器独立隔离）· 点击下方 StudyHack 场景即可一键体验多 Agent 协作"}
                </div>
              )}
            </div>

            {onSendMessage && (
              <div
                data-testid="studyhack-starter-grid"
                className="grid grid-cols-1 md:grid-cols-3 gap-2.5 w-full max-w-3xl text-left"
              >
                {STUDYHACK_STARTER_SCENARIOS.map((sc) => (
                  <button
                    key={sc.id}
                    type="button"
                    data-testid={`starter-scenario-${sc.id}`}
                    onClick={() => {
                      const resolved = resolveSeatMentionsFromText(sc.prompt, seats);
                      const targetIds = resolved.targets.map((s) => s.seatId);
                      onSendMessage(
                        sc.prompt,
                        undefined,
                        targetIds.length > 0 ? targetIds : undefined,
                      );
                    }}
                    className="p-3.5 rounded-xl border transition-all cursor-pointer flex flex-col justify-between gap-2 group hover:border-[var(--a2-accent)]"
                    style={{
                      background: "var(--a2-surface)",
                      borderColor: "var(--a2-border-strong)",
                    }}
                  >
                    <div className="space-y-1.5">
                      <span
                        className="inline-block text-[10px] font-mono px-2 py-0.5 rounded-full border"
                        style={{
                          background: "var(--a2-accent-soft)",
                          borderColor: "var(--a2-accent)",
                          color: "var(--a2-accent)",
                        }}
                      >
                        {sc.tag}
                      </span>
                      <div
                        className="text-xs font-semibold leading-snug"
                        style={{ color: "var(--a2-text)" }}
                      >
                        {sc.title}
                      </div>
                      <div
                        className="text-[11px] leading-relaxed font-sans"
                        style={{ color: "var(--a2-text-muted)" }}
                      >
                        {sc.description}
                      </div>
                    </div>
                    <div
                      className="text-[10.5px] font-mono flex items-center gap-1 pt-1"
                      style={{ color: "var(--a2-accent)" }}
                    >
                      <span>一键发起协作</span>
                      <Icon icon={ChevronRight} size={11} />
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          messages.map((msg, idx) => (
            <MessageBubble
              key={msg.id}
              msg={msg}
              seats={seats}
              subThreads={subThreads}
              a2uiSurfaces={a2uiSurfaces}
              smoothTyping={smoothTyping}
              hasFollowingMessages={idx < messages.length - 1}
              onMentionSeat={onMentionSeat}
              onRecallMessage={onRecallMessage}
              onEditMessage={onEditMessage}
              onRestoreDraft={handleRestoreDraftInternal}
              onAgentSurfaceAction={onAgentSurfaceAction}
            />
          ))
        )}

        {/* Active Members Status Strip */}
        {hasBusy && (
          <div
            data-testid="active-members-bar"
            className="rounded-xl border text-xs max-w-[78ch] overflow-hidden"
            style={{
              background: "var(--a2-surface)",
              borderColor: "var(--a2-border-strong)",
              color: "var(--a2-text-secondary)",
            }}
          >
            <div className="px-3.5 py-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0 flex-wrap">
                <span
                  className="w-2 h-2 rounded-full animate-pulse shrink-0"
                  style={{ background: "var(--a2-amber)" }}
                />
                <span className="font-mono text-xs font-medium" style={{ color: "var(--a2-amber)" }}>
                  {busyMembers.length > 0
                    ? `${busyMembers
                        .map((s) => getSeatDisplayName(s, s.seatId))
                        .join("、")} 正在处理…`
                    : "Agent 正在处理…"}
                  {thinkingSeconds !== undefined && thinkingSeconds > 0
                    ? ` ${thinkingSeconds.toFixed(1)}s`
                    : ""}
                </span>
                {busyMembers.length > 1 && onCancelSeat && (
                  <div className="flex items-center gap-1 flex-wrap">
                    {busyMembers.map((s) => (
                      <button
                        key={s.seatId}
                        type="button"
                        onClick={() => onCancelSeat(s.seatId)}
                        className="px-2 py-0.5 rounded-full border text-[10px] font-mono inline-flex items-center gap-1 cursor-pointer"
                        style={{
                          background: "var(--a2-surface-subtle)",
                          borderColor: "var(--a2-border-strong)",
                          color: "var(--a2-text-secondary)",
                        }}
                        title={`单独暂停 ${getSeatDisplayName(s, s.seatId)}`}
                      >
                        <Icon icon={Square} size={8} className="text-[var(--a2-danger)]" />
                        <span>停 {getSeatDisplayName(s, s.seatId)}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {onCancel && (
                <button
                  type="button"
                  onClick={onCancel}
                  className="px-2.5 py-1 rounded-full border text-[10.5px] font-mono font-medium inline-flex items-center gap-1 cursor-pointer shrink-0"
                  style={{
                    background: "var(--a2-danger-soft)",
                    borderColor: "var(--a2-danger)",
                    color: "var(--a2-danger)",
                  }}
                >
                  <Icon icon={Square} size={10} />
                  <span>{busyMembers.length > 1 ? "全部暂停" : "暂停"}</span>
                </button>
              )}
            </div>

            {lastWarning && (
              <div
                data-testid="thinking-warning-banner"
                className="px-3.5 py-2 border-t text-[11px] font-mono flex items-start gap-2"
                style={{
                  background: "var(--a2-amber-soft)",
                  borderColor: "var(--a2-amber)",
                  color: "var(--a2-amber)",
                }}
              >
                <Icon icon={TriangleAlert} size={13} className="shrink-0 mt-0.5" />
                <span className="break-all leading-relaxed">
                  上游状态提示: {redactSensitiveText(lastWarning.message)}
                </span>
              </div>
            )}
          </div>
        )}
        </div>
      </div>

      {showComposer && (
        <ComposerBar
          isSubmitting={hasBusy}
          currentSessionId={currentSessionId}
          seats={seats}
          sessionMetrics={sessionMetrics}
          isCompacting={isCompacting}
          onCompactContext={onCompactContext}
          onNewSessionClick={onNewSessionClick}
          onSendMessage={onSendMessage}
          onCancel={onCancel}
          onNotify={onNotify}
          draftSeed={localDraftSeed}
          runtimeMode={runtimeMode}
          onMessageSent={() => {
            userScrolledUpRef.current = false;
          }}
        />
      )}
    </section>
  );
};

const AttachmentRenderer: React.FC<{ attachments?: Attachment[]; isUser?: boolean }> = ({
  attachments,
  isUser,
}) => {
  if (!attachments || attachments.length === 0) return null;

  const images = attachments.filter((a) => a.kind === "image");
  const files = attachments.filter((a) => a.kind !== "image");

  return (
    <div className="space-y-2 mt-2">
      {images.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {images.map((img) => (
            <a
              key={img.id}
              href={img.url || "#"}
              target="_blank"
              rel="noreferrer"
              className="block rounded-lg overflow-hidden border hover:opacity-90 transition-opacity"
              style={{
                borderColor: "var(--a2-border-strong)",
                background: "var(--a2-code-bg)",
              }}
            >
              <img
                src={img.url || ""}
                alt={img.name}
                className="max-h-48 max-w-[240px] object-cover"
              />
            </a>
          ))}
        </div>
      )}

      {files.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {files.map((file) => (
            <a
              key={file.id}
              href={file.url || "#"}
              download={file.name}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-xs font-mono transition-colors"
              style={{
                background: isUser ? "var(--a2-surface)" : "var(--a2-surface-subtle)",
                borderColor: "var(--a2-border-strong)",
                color: "var(--a2-text)",
              }}
            >
              <Icon icon={FileText} size={12} className="text-[var(--a2-text-secondary)]" />
              <span className="truncate max-w-[160px]">{file.name}</span>
              <span className="text-[10px]" style={{ color: "var(--a2-text-muted)" }}>
                ({(file.size / 1024).toFixed(0)} KB)
              </span>
            </a>
          ))}
        </div>
      )}
    </div>
  );
};

const TOOL_NAME_MAP: Record<string, string> = {
  Terminal: "终端",
  terminal: "终端",
  bash: "终端命令",
  sh: "终端命令",
  exec: "执行命令",
  read: "读取文件",
  write: "写入文件",
  edit: "编辑文件",
  grep: "搜索文本",
  find: "查找文件",
  "mesh.list_agents": "查看群成员",
  "mesh.delegate": "委派成员",
  "mesh.status": "查询状态",
  "mesh.cancel": "取消任务",
  "mesh.render_ui": "渲染 A2UI 视图",
  "literature.scan": "文献检索",
  "workspace.run_benchmark": "运行基准评测",
  "code.static_audit": "静态代码审计",
  "rubric.verify_reproducibility": "复现规范核验",
  "syllabus.extract_hotspots": "考点权重分析",
  "study.design_experiment": "实验方案设计",
  "study.analyze_concepts": "概念结构梳理",
};

function formatToolName(name: string): string {
  if (name.startsWith("`") && name.endsWith("`")) {
    return "终端命令";
  }
  return TOOL_NAME_MAP[name] || name;
}

function extractToolSummary(input: unknown, name?: string): string {
  if (name && name.startsWith("`") && name.endsWith("`")) {
    const rawCmd = name.slice(1, -1).trim();
    if (rawCmd) return rawCmd.replace(/\s+/g, " ").slice(0, 75);
  }
  if (!input) return "";
  if (typeof input === "string") {
    return input.trim().slice(0, 75);
  }
  if (typeof input === "object") {
    const obj = input as Record<string, any>;
    if (obj.command) return String(obj.command).trim().replace(/\s+/g, " ").slice(0, 75);
    if (obj.goal) return String(obj.goal).trim().slice(0, 75);
    if (obj.surfaceId) return `surface: ${String(obj.surfaceId).slice(0, 50)}`;
    if (obj.path || obj.file_path) return String(obj.path || obj.file_path).trim().slice(0, 75);
    const keys = Object.keys(obj);
    if (keys.length === 0) return "";
    const firstVal = obj[keys[0]!];
    if (typeof firstVal === "string") return firstVal.trim().slice(0, 75);
    return JSON.stringify(obj).slice(0, 75);
  }
  return String(input).slice(0, 75);
}

function renderTextWithMentions(text: string): React.ReactNode {
  const parts = text.split(/(@[^\s@,:;，。：；)）\]】]+)/g);
  return parts.map((part, i) => {
    if (part.startsWith("@") && part.length > 1) {
      return (
        <span
          key={i}
          className="inline-block px-1.5 py-0.5 rounded-md font-mono text-[12px] font-semibold"
          style={{
            background: "var(--a2-accent-soft)",
            color: "var(--a2-accent)",
          }}
        >
          {part}
        </span>
      );
    }
    return <React.Fragment key={i}>{part}</React.Fragment>;
  });
}

const MessageBubble: React.FC<{
  msg: ChatMessage;
  seats?: Record<string, SeatView>;
  subThreads?: Record<string, ChatMessage[]>;
  a2uiSurfaces?: Record<string, A2uiSurfaceState>;
  smoothTyping?: boolean;
  isSubThread?: boolean;
  hasFollowingMessages?: boolean;
  onMentionSeat?: (seat: SeatView) => void;
  onRecallMessage?: (msg: ChatMessage) => void;
  onEditMessage?: (msg: ChatMessage, nextText: string) => void;
  onRestoreDraft?: (text: string) => void;
  onAgentSurfaceAction?: (
    action: ActionPayload,
    surfaceState: A2uiSurfaceState,
  ) => void;
}> = ({
  msg,
  seats = {},
  subThreads,
  a2uiSurfaces = {},
  smoothTyping,
  isSubThread,
  hasFollowingMessages,
  onMentionSeat,
  onRecallMessage,
  onEditMessage,
  onRestoreDraft,
  onAgentSurfaceAction,
}) => {
  const [thoughtOpen, setThoughtOpen] = useState(false);
  const [toolOpen, setToolOpen] = useState(false);
  const [subThreadOpen, setSubThreadOpen] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [editDraft, setEditDraft] = useState(msg.text || "");
  const editTextareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (isEditing && editTextareaRef.current) {
      const el = editTextareaRef.current;
      el.focus();
      try {
        const len = el.value.length;
        el.setSelectionRange(len, len);
      } catch {}
    }
  }, [isEditing]);

  const safeRawText = redactSensitiveText(msg.text || "");
  const { displayText, hasStreamingA2uiBlock } = prepareChatTextForA2uiDisplay(safeRawText);
  const isAssistant = msg.channel === "assistant" && !isSubThread;
  const { displayedText, isTyping } = useTypewriter(displayText, {
    enabled: isAssistant && (smoothTyping ?? true),
  });

  const seatObj = msg.senderSeatId ? seats[msg.senderSeatId] : undefined;
  const memberHarness = msg.senderHarness || seatObj?.harness || "claude-code";
  const isLead = msg.senderRole === "lead" || seatObj?.role === "lead";
  const harnessCfg = HARNESS_CONFIG[memberHarness];
  const memberColor = harnessCfg?.color || "var(--a2-accent)";
  const memberName = msg.senderSeatId
    ? getSeatDisplayName(seatObj, msg.senderSeatId)
    : msg.sender || "Agent";

  const handleClickMember = () => {
    if (seatObj && onMentionSeat) {
      onMentionSeat(seatObj);
    } else if (msg.senderSeatId && onMentionSeat) {
      onMentionSeat({
        seatId: msg.senderSeatId,
        harness: memberHarness as any,
        role: isLead ? "lead" : "worker",
        status: "idle",
        label: memberName,
      });
    }
  };

  // Recalled message tombstone pill
  if (msg.recalled) {
    const recalledText = msg.recalled.originalText || "";
    return (
      <div className="flex justify-center my-1" data-testid="chat-bubble-recalled">
        <div
          className="inline-flex items-center gap-2 px-3 py-1 rounded-full border text-[11px] font-mono"
          style={{
            background: "var(--a2-surface)",
            borderColor: "var(--a2-border)",
            color: "var(--a2-text-muted)",
          }}
        >
          <Icon icon={Undo2} size={11} className="shrink-0" />
          <span>已撤回一条消息</span>
          {recalledText && onRestoreDraft && (
            <button
              type="button"
              data-testid="recalled-reedit-btn"
              onClick={() => onRestoreDraft(recalledText)}
              className="inline-flex items-center gap-1 font-medium hover:underline cursor-pointer"
              style={{ color: "var(--a2-accent)" }}
              title="将已撤回的内容恢复到输入框重新编辑"
            >
              <Icon icon={RotateCcw} size={11} />
              <span>重新编辑</span>
            </button>
          )}
        </div>
      </div>
    );
  }

  // User Bubble
  if (msg.sender === "You" || msg.channel === "user" || (isSubThread && msg.sender === "Lead")) {
    const canManageUserMsg =
      !isSubThread &&
      msg.channel === "user" &&
      !msg.a2uiAction &&
      Boolean(onRecallMessage || onEditMessage);

    const submitInlineEdit = () => {
      const trimmed = editDraft.trim();
      if (!trimmed && (!msg.attachments || msg.attachments.length === 0)) return;
      setIsEditing(false);
      onEditMessage?.(msg, trimmed);
    };

    return (
      <div className="group flex flex-col items-end gap-1" data-testid="chat-bubble-user">
        <div
          className={`rounded-[18px] rounded-br-[6px] px-4 py-2.5 leading-relaxed border transition-all ${
            isEditing ? "w-full max-w-[82%]" : "max-w-[76%]"
          }`}
          style={{
            background: "var(--a2-bubble-user)",
            borderColor: isEditing ? "var(--a2-accent)" : "var(--a2-bubble-user-border)",
            color: "var(--a2-text)",
          }}
        >
          <div className="flex items-center justify-between gap-3 mb-1">
            <span
              className="font-mono text-[10px] font-bold inline-flex items-center gap-1"
              style={{ color: "var(--a2-accent)" }}
            >
              <Icon icon={User} size={11} />
              <span>{msg.sender}</span>
              {msg.edited && (
                <span
                  data-testid="msg-edited-badge"
                  className="text-[9px] font-normal px-1.5 py-0.2 rounded-full border"
                  style={{
                    background: "var(--a2-surface-subtle)",
                    borderColor: "var(--a2-border)",
                    color: "var(--a2-text-muted)",
                  }}
                >
                  已编辑
                </span>
              )}
            </span>
            <span className="font-mono text-[9px] tabular-nums" style={{ color: "var(--a2-text-muted)" }}>
              {msg.timestamp}
            </span>
          </div>

          {msg.a2uiAction && (
            <div
              className="mb-1.5 inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[10px] font-mono"
              style={{
                background: "var(--a2-surface)",
                borderColor: "var(--a2-border-strong)",
                color: "var(--a2-accent)",
              }}
            >
              <Icon icon={MousePointerClick} size={11} />
              <span>A2UI · {msg.a2uiAction.actionName}</span>
            </div>
          )}

          {isEditing ? (
            <div className="space-y-2 mt-1">
              <textarea
                ref={editTextareaRef}
                data-testid="msg-edit-textarea"
                rows={Math.min(8, Math.max(2, editDraft.split("\n").length + 1))}
                value={editDraft}
                onChange={(e) => setEditDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setIsEditing(false);
                    setEditDraft(msg.text || "");
                  } else if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    submitInlineEdit();
                  }
                }}
                placeholder="编辑消息内容… (Enter 重发，Shift+Enter 换行，Esc 取消)"
                className="w-full rounded-xl border px-3 py-2 text-[13px] leading-relaxed focus:outline-none resize-y"
                style={{
                  background: "var(--a2-surface)",
                  borderColor: "var(--a2-border-strong)",
                  color: "var(--a2-text)",
                }}
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[10px] font-mono" style={{ color: "var(--a2-text-muted)" }}>
                  {hasFollowingMessages ? "保存后将替换后续回复并重新发送" : "保存后将立即重发"}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="msg-edit-cancel-btn"
                    onClick={() => {
                      setIsEditing(false);
                      setEditDraft(msg.text || "");
                    }}
                    className="px-2.5 py-1 rounded-full border text-[11px] font-mono cursor-pointer"
                    style={{
                      background: "var(--a2-surface)",
                      borderColor: "var(--a2-border-strong)",
                      color: "var(--a2-text-secondary)",
                    }}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    data-testid="msg-edit-submit-btn"
                    disabled={!editDraft.trim() && (!msg.attachments || msg.attachments.length === 0)}
                    onClick={submitInlineEdit}
                    className="px-3 py-1 rounded-full border text-[11px] font-mono font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-45"
                    style={{
                      background: "var(--a2-accent)",
                      borderColor: "var(--a2-accent)",
                      color: "var(--a2ui-color-on-primary)",
                    }}
                  >
                    <Icon icon={Check} size={11} />
                    <span>保存并重发</span>
                  </button>
                </div>
              </div>
            </div>
          ) : (
            safeRawText && (
              <div className="whitespace-pre-wrap text-[13px]">
                {renderTextWithMentions(safeRawText)}
              </div>
            )
          )}
          <AttachmentRenderer attachments={msg.attachments} isUser={true} />
        </div>

        {canManageUserMsg && !isEditing && (
          <div className="flex items-center gap-1 pr-1 opacity-70 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100 transition-opacity">
            {onEditMessage && (
              <button
                type="button"
                data-testid="msg-edit-btn"
                onClick={() => {
                  setEditDraft(msg.text || "");
                  setIsEditing(true);
                }}
                className="px-2 py-0.5 rounded-full border text-[10px] font-mono inline-flex items-center gap-1 cursor-pointer"
                style={{
                  background: "var(--a2-surface-subtle)",
                  borderColor: "var(--a2-border)",
                  color: "var(--a2-text-secondary)",
                }}
              >
                <Icon icon={Pencil} size={10} />
                <span>重新编辑</span>
              </button>
            )}
            {onRecallMessage && (
              <button
                type="button"
                data-testid="msg-recall-btn"
                onClick={() => onRecallMessage(msg)}
                className="px-2 py-0.5 rounded-full border text-[10px] font-mono inline-flex items-center gap-1 cursor-pointer"
                style={{
                  background: "var(--a2-surface-subtle)",
                  borderColor: "var(--a2-border)",
                  color: "var(--a2-text-secondary)",
                }}
              >
                <Icon icon={Undo2} size={10} />
                <span>撤回</span>
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  // Lightweight Delegation Cooperation Notice in Group Chat
  if (msg.delegation) {
    const isDone = msg.delegation.status === "done";
    const isRunning = msg.delegation.status === "running";
    const fromSeat = msg.delegation.fromSeatId ? seats[msg.delegation.fromSeatId] : undefined;
    const toSeat = seats[msg.delegation.toSeatId];
    const fromName = msg.delegation.fromSeatId
      ? getSeatDisplayName(fromSeat, msg.delegation.fromSeatId)
      : msg.sender || "Leader";
    const toName = getSeatDisplayName(toSeat, msg.delegation.toSeatId);
    const legacySubThread = subThreads?.[msg.delegation.taskId] || [];

    return (
      <div className="flex flex-col items-center my-1" data-testid="group-delegation-notice">
        <div
          className="inline-flex flex-wrap items-center gap-2 px-3 py-1.5 rounded-full border text-[11px] font-mono max-w-[90%]"
          style={{
            background: "var(--a2-surface)",
            borderColor: isRunning
              ? "var(--a2-amber)"
              : isDone
              ? "var(--a2-border-strong)"
              : "var(--a2-danger)",
            color: "var(--a2-text-secondary)",
          }}
        >
          {isRunning ? (
            <Icon icon={Loader2} size={12} className="animate-spin text-[var(--a2-amber)] shrink-0" />
          ) : isDone ? (
            <Icon icon={CheckCircle2} size={12} className="text-[var(--a2-emerald)] shrink-0" />
          ) : (
            <Icon icon={TriangleAlert} size={12} className="text-[var(--a2-danger)] shrink-0" />
          )}
          <span>
            <strong style={{ color: "var(--a2-text)" }}>{fromName}</strong> 委派了{" "}
            <strong style={{ color: "var(--a2-accent)" }}>@{toName}</strong>
          </span>
          {msg.delegation.goal && (
            <span className="truncate max-w-[260px]" style={{ color: "var(--a2-text-muted)" }}>
              · {redactSensitiveText(msg.delegation.goal)}
            </span>
          )}
          <span
            className="text-[10px] px-1.5 py-0.2 rounded-full"
            style={{
              background: isRunning
                ? "var(--a2-amber-soft)"
                : isDone
                ? "var(--a2-emerald-soft)"
                : "var(--a2-danger-soft)",
              color: isRunning
                ? "var(--a2-amber)"
                : isDone
                ? "var(--a2-emerald)"
                : "var(--a2-danger)",
            }}
          >
            {isRunning ? "执行中" : isDone ? "已完成" : "失败"}
          </span>
          {legacySubThread.length > 0 && (
            <button
              type="button"
              onClick={() => setSubThreadOpen(!subThreadOpen)}
              className="inline-flex items-center gap-0.5 cursor-pointer"
              style={{ color: "var(--a2-accent)" }}
            >
              <Icon icon={subThreadOpen ? ChevronDown : ChevronRight} size={11} />
              <span>历史记录 ({legacySubThread.length})</span>
            </button>
          )}
        </div>

        {subThreadOpen && legacySubThread.length > 0 && (
          <div
            className="mt-2 w-full max-w-[76ch] p-3 rounded-xl border space-y-2 max-h-80 overflow-y-auto"
            style={{
              background: "var(--a2-surface-subtle)",
              borderColor: "var(--a2-border)",
            }}
          >
            {legacySubThread.map((sm) => (
              <MessageBubble
                key={sm.id}
                msg={sm}
                seats={seats}
                a2uiSurfaces={a2uiSurfaces}
                isSubThread={true}
                onAgentSurfaceAction={onAgentSurfaceAction}
              />
            ))}
          </div>
        )}
      </div>
    );
  }

  // Collapsed Thought Pill
  if (msg.channel === "thought") {
    return (
      <div className="flex items-start gap-2.5 max-w-[82%]">
        <div className="w-7 shrink-0" />
        <div
          className="rounded-xl border text-xs overflow-hidden flex-1"
          style={{
            background: "var(--a2-surface-subtle)",
            borderColor: "var(--a2-border)",
          }}
        >
          <button
            type="button"
            onClick={() => setThoughtOpen(!thoughtOpen)}
            className="w-full px-3 py-1.5 text-left flex items-center justify-between gap-2 cursor-pointer"
            style={{ color: "var(--a2-text-secondary)" }}
          >
            <span className="flex items-center gap-1.5 font-mono text-[10.5px] truncate">
              <Icon icon={Brain} size={11} className="text-[var(--a2-amber)] shrink-0" />
              <span>{memberName} · 思考过程</span>
            </span>
            <span className="text-[10px] font-mono shrink-0" style={{ color: "var(--a2-text-muted)" }}>
              {thoughtOpen ? "收起" : "展开"}
            </span>
          </button>
          {thoughtOpen && (
            <div
              className="px-3 pb-2.5 pt-2 text-[11px] font-mono whitespace-pre-wrap border-t max-h-80 overflow-y-auto leading-relaxed"
              style={{
                background: "var(--a2-surface)",
                borderColor: "var(--a2-border)",
                color: "var(--a2-text-secondary)",
              }}
            >
              {safeRawText}
            </div>
          )}
        </div>
      </div>
    );
  }

  // Collapsed Tool Call Pill
  if (msg.toolCall) {
    const isOk = msg.toolCall.ok !== false;
    const redactedToolName = redactSensitiveText(msg.toolCall.name);
    const redactedInput = redactSensitiveValue(msg.toolCall.input);
    const redactedOutput =
      msg.toolCall.output !== undefined
        ? redactSensitiveValue(msg.toolCall.output)
        : undefined;
    const displayName = formatToolName(redactedToolName);
    const summary = redactSensitiveText(extractToolSummary(redactedInput, redactedToolName));
    const hasInput =
      redactedInput !== undefined &&
      redactedInput !== null &&
      (typeof redactedInput !== "object" ||
        Object.keys(redactedInput as object).length > 0) &&
      redactedInput !== "";

    return (
      <div className="flex items-start gap-2.5 max-w-[82%]">
        <div className="w-7 shrink-0" />
        <div
          className="rounded-xl border text-xs overflow-hidden flex-1"
          style={{
            background: "var(--a2-surface-subtle)",
            borderColor: "var(--a2-border)",
          }}
        >
          <div
            onClick={() => setToolOpen(!toolOpen)}
            className="px-3 py-1.5 flex items-center justify-between cursor-pointer gap-2"
            style={{
              background: toolOpen ? "var(--a2-surface-raised)" : "transparent",
            }}
          >
            <div className="flex items-center gap-2 truncate flex-1 min-w-0">
              <span
                className="text-[9.5px] font-mono px-1.5 py-0.2 rounded border shrink-0"
                style={{
                  background: "var(--a2-surface)",
                  borderColor: "var(--a2-border-strong)",
                  color: memberColor,
                }}
              >
                {memberName}
              </span>
              <span className="font-mono text-[11px] font-medium shrink-0" style={{ color: "var(--a2-text)" }}>
                {displayName}
              </span>
              {summary && (
                <span className="text-[10.5px] font-mono truncate" style={{ color: "var(--a2-text-muted)" }}>
                  · {summary}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {msg.toolCall.ok !== undefined && (
                <span
                  className="text-[9px] font-mono px-1.5 py-0.2 rounded-full border"
                  style={
                    isOk
                      ? {
                          background: "var(--a2-emerald-soft)",
                          borderColor: "var(--a2-emerald)",
                          color: "var(--a2-emerald)",
                        }
                      : {
                          background: "var(--a2-danger-soft)",
                          borderColor: "var(--a2-danger)",
                          color: "var(--a2-danger)",
                        }
                  }
                >
                  {isOk ? "OK" : "ERR"}
                </span>
              )}
              <span style={{ color: "var(--a2-text-muted)" }}>
                {toolOpen ? <Icon icon={ChevronUp} size={11} /> : <Icon icon={ChevronDown} size={11} />}
              </span>
            </div>
          </div>

          {toolOpen && (
            <div
              className="p-3 text-[11px] font-mono space-y-2 border-t"
              style={{
                background: "var(--a2-surface)",
                borderColor: "var(--a2-border)",
              }}
            >
              <div>
                <span style={{ color: "var(--a2-text-muted)" }}>入参:</span>
                {hasInput ? (
                  <pre
                    className="mt-1 overflow-x-auto p-2 rounded-lg border"
                    style={{
                      background: "var(--a2-code-bg)",
                      borderColor: "var(--a2-border)",
                      color: "var(--a2-text-secondary)",
                    }}
                  >
                    {typeof redactedInput === "string"
                      ? redactedInput
                      : JSON.stringify(redactedInput, null, 2)}
                  </pre>
                ) : (
                  <span className="italic ml-1.5" style={{ color: "var(--a2-text-muted)" }}>
                    无参数
                  </span>
                )}
              </div>
              {redactedOutput !== undefined && (
                <div>
                  <span style={{ color: "var(--a2-text-muted)" }}>输出:</span>
                  <pre
                    className="mt-1 overflow-x-auto p-2 rounded-lg border"
                    style={
                      isOk
                        ? {
                            background: "var(--a2-code-bg)",
                            borderColor: "var(--a2-border)",
                            color: "var(--a2-text)",
                          }
                        : {
                            background: "var(--a2-danger-soft)",
                            borderColor: "var(--a2-danger)",
                            color: "var(--a2-danger)",
                          }
                    }
                  >
                    {typeof redactedOutput === "string"
                      ? redactedOutput
                      : JSON.stringify(redactedOutput, null, 2)}
                  </pre>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  if (msg.approval) {
    return (
      <div
        className="rounded-xl p-3.5 border text-xs max-w-[76ch]"
        style={{
          background: "var(--a2-amber-soft)",
          borderColor: "var(--a2-amber)",
        }}
      >
        <div className="flex items-center justify-between gap-2 mb-1.5">
          <span
            className="font-mono text-[10px] font-bold uppercase flex items-center gap-1.5"
            style={{ color: "var(--a2-amber)" }}
          >
            <Icon icon={TriangleAlert} size={12} /> 审批请求 ({msg.approval.approvalId})
          </span>
          <span className="font-mono text-[10px] tabular-nums" style={{ color: "var(--a2-text-muted)" }}>
            {msg.timestamp}
          </span>
        </div>
        <div className="text-xs font-semibold mb-1" style={{ color: "var(--a2-text)" }}>
          {msg.approval.title}
        </div>
        <div className="text-[11px] font-mono" style={{ color: "var(--a2-text-secondary)" }}>
          {msg.approval.detail}
        </div>
      </div>
    );
  }

  if (msg.channel === "system") {
    const rawSystemText = safeRawText;
    const isErrorNotice =
      rawSystemText.startsWith("\u26A0") ||
      /超时|timeout|失败|错误|error|failed/i.test(rawSystemText);
    const isPauseNotice =
      !isErrorNotice &&
      (rawSystemText.startsWith("\u23F8") || /已暂停|已停止|已中断|cancelled/i.test(rawSystemText));
    const cleanSystemText = rawSystemText.replace(/^(?:\u26A0\uFE0F?|\u23F8\uFE0F?|\u2139\uFE0F?)\s*/u, "");
    const SystemIcon = isErrorNotice ? TriangleAlert : isPauseNotice ? PauseCircle : Info;
    const toneColor = isErrorNotice
      ? "var(--a2-danger)"
      : isPauseNotice
        ? "var(--a2-amber)"
        : "var(--a2-accent)";
    const toneBg = isErrorNotice
      ? "var(--a2-danger-soft)"
      : isPauseNotice
        ? "var(--a2-amber-soft)"
        : "var(--a2-surface)";
    const toneBorder = isErrorNotice
      ? "var(--a2-danger)"
      : isPauseNotice
        ? "var(--a2-amber)"
        : "var(--a2-border-strong)";

    return (
      <div className="flex justify-start" data-testid="chat-bubble-system">
        <div
          className="rounded-[16px] rounded-bl-[6px] p-3 border text-xs leading-relaxed max-w-[82%]"
          style={{
            background: toneBg,
            borderColor: toneBorder,
            color: "var(--a2-text)",
          }}
        >
          <div className="flex items-center justify-between gap-2 mb-1">
            <span
              className="font-mono text-[10.5px] uppercase font-bold inline-flex items-center gap-1.5"
              style={{ color: toneColor }}
            >
              <Icon icon={SystemIcon} size={13} />
              <span>{msg.sender}</span>
            </span>
            <span className="font-mono text-[9.5px] tabular-nums" style={{ color: "var(--a2-text-muted)" }}>
              {msg.timestamp}
            </span>
          </div>
          {cleanSystemText && (
            <MarkdownView content={cleanSystemText} className="text-[13px]" />
          )}
        </div>
      </div>
    );
  }

  // Group Chat Agent Member Bubble
  const attachedSurfaceIds = msg.a2uiSurfaces ?? [];
  const attachedSurfaces = attachedSurfaceIds
    .map((sid) => a2uiSurfaces[sid])
    .filter((s): s is A2uiSurfaceState => Boolean(s));

  return (
    <div className="flex items-start gap-2.5 max-w-[85%]" data-testid="chat-bubble-agent">
      <button
        type="button"
        onClick={handleClickMember}
        className={`mt-0.5 shrink-0 ${onMentionSeat ? "cursor-pointer" : "cursor-default"}`}
        title={onMentionSeat ? `点击 @${memberName}` : memberName}
      >
        <HarnessBadge
          harness={memberHarness}
          lead={isLead}
          color={memberColor}
          size={28}
        />
      </button>

      <div className="min-w-0 flex-1 space-y-2">
        {/* Member Header */}
        <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono">
          <button
            type="button"
            onClick={handleClickMember}
            className={`font-semibold ${onMentionSeat ? "hover:underline cursor-pointer" : ""}`}
            style={{ color: memberColor }}
          >
            {memberName}
          </button>
          <span
            className="text-[9.5px] px-1.5 py-0.2 rounded-full border"
            style={{
              background: "var(--a2-surface)",
              borderColor: "var(--a2-border)",
              color: "var(--a2-text-muted)",
            }}
          >
            {isLead ? "Leader" : harnessCfg?.label || memberHarness}
          </span>
          {msg.replyToTaskId && (
            <span
              className="text-[9.5px] px-1.5 py-0.2 rounded-full border inline-flex items-center gap-0.5"
              style={{
                background: "var(--a2-accent-soft)",
                borderColor: "var(--a2-accent)",
                color: "var(--a2-accent)",
              }}
            >
              <Icon icon={CornerDownRight} size={9} />
              <span>受 Leader 委派</span>
            </span>
          )}
          <span className="text-[9.5px] tabular-nums" style={{ color: "var(--a2-text-muted)" }}>
            {msg.timestamp}
          </span>
        </div>

        {(displayText || hasStreamingA2uiBlock || (msg.attachments && msg.attachments.length > 0)) && (
          <div
            className="rounded-[18px] rounded-tl-[6px] px-4 py-2.5 border text-xs leading-relaxed"
            style={{
              background: "var(--a2-bubble-agent)",
              borderColor: isLead ? "var(--a2-border-strong)" : "var(--a2-border)",
              color: "var(--a2-text)",
            }}
          >
            {displayText && <MarkdownView content={displayedText} isTyping={isTyping} />}
            {hasStreamingA2uiBlock && (
              <div
                className="mt-2 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] font-mono"
                style={{
                  background: "var(--a2-accent-soft)",
                  borderColor: "var(--a2-accent)",
                  color: "var(--a2-accent)",
                }}
              >
                <Icon icon={Sparkles} size={12} className="animate-pulse" />
                <span>A2UI Surface 正在实时编排交互组件…</span>
              </div>
            )}
            <AttachmentRenderer attachments={msg.attachments} isUser={false} />
          </div>
        )}

        {attachedSurfaces.map((surface) => (
          <A2uiSurfaceCard
            key={surface.surfaceId}
            surfaceState={surface}
            onAction={onAgentSurfaceAction}
          />
        ))}

        {msg.report && (
          <div
            className="rounded-[18px] rounded-tl-[6px] border p-3.5 text-xs"
            style={{
              background: "var(--a2-emerald-soft)",
              borderColor: "var(--a2-emerald)",
              color: "var(--a2-text)",
            }}
          >
            <div className="flex items-center justify-between gap-2 mb-2.5">
              <div className="flex items-center gap-1.5">
                <Icon icon={ClipboardCheck} size={14} className="text-[var(--a2-emerald)]" />
                <span
                  className="font-semibold text-[11px] uppercase tracking-wider font-mono"
                  style={{ color: "var(--a2-emerald)" }}
                >
                  {memberName} · 交付汇报
                </span>
              </div>
              <span
                className="text-[10px] font-mono px-2 py-0.5 rounded-full border font-bold uppercase"
                style={{
                  background: "var(--a2-surface)",
                  borderColor: "var(--a2-emerald)",
                  color: "var(--a2-emerald)",
                }}
              >
                {msg.report.status}
              </span>
            </div>
            <MarkdownView
              content={redactSensitiveText(msg.report.summary)}
              className="text-xs mb-2.5 leading-relaxed"
            />
            {msg.report.evidence && msg.report.evidence.length > 0 && (
              <div className="mb-2">
                <span
                  className="text-[10px] font-mono uppercase block mb-1 font-semibold"
                  style={{ color: "var(--a2-emerald)" }}
                >
                  执行依据
                </span>
                <ul
                  className="list-disc list-inside space-y-0.5 font-mono text-[11px]"
                  style={{ color: "var(--a2-text-secondary)" }}
                >
                  {msg.report.evidence.map((ev: string, i: number) => (
                    <li key={i}>{redactSensitiveText(ev)}</li>
                  ))}
                </ul>
              </div>
            )}
            {msg.report.artifacts && msg.report.artifacts.length > 0 && (
              <div>
                <span
                  className="text-[10px] font-mono uppercase block mb-1 font-semibold"
                  style={{ color: "var(--a2-emerald)" }}
                >
                  交付产物
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {msg.report.artifacts.map((art: { path: string; kind: string }, i: number) => (
                    <span
                      key={i}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border font-mono text-[10px]"
                      style={{
                        background: "var(--a2-surface)",
                        borderColor: "var(--a2-emerald)",
                        color: "var(--a2-emerald)",
                      }}
                    >
                      <Icon icon={FileText} size={10} />
                      <span>
                        {redactSensitiveText(art.path)} ({art.kind})
                      </span>
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
