import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Download,
  MessageSquarePlus,
  Pause,
  Play,
  RefreshCw,
  ScrollText,
  Search,
  Send,
  Trash2,
  X,
} from "lucide-react";
import { maskHomePath } from "@orbit/protocol";
import type { OrbitRuntimeMode } from "../a2ui/context.js";
import type { ConfirmOptions, ToastItem } from "./FeedbackOverlay.js";
import { Icon } from "./Icon.js";
import {
  STANDALONE_DEMO_LOGS,
  type LogEntry,
  type LogLevel,
  type LogQueryResponse,
  type LogStats,
} from "./devWorkbenchTypes.js";

const DEFAULT_CATEGORIES = [
  "server",
  "http",
  "ws",
  "agent",
  "harness",
  "pty",
  "workspace",
  "client",
  "system",
];

const LEVEL_STYLES: Record<
  LogLevel,
  { label: string; color: string; bg: string }
> = {
  debug: {
    label: "DEBUG",
    color: "var(--a2-text-muted)",
    bg: "var(--a2-surface-raised)",
  },
  info: {
    label: "INFO",
    color: "var(--a2-accent)",
    bg: "var(--a2-accent-soft)",
  },
  warn: {
    label: "WARN",
    color: "var(--a2-amber)",
    bg: "var(--a2-amber-soft)",
  },
  error: {
    label: "ERROR",
    color: "var(--a2-danger)",
    bg: "var(--a2-danger-soft)",
  },
};

export function filterLogEntries(
  entries: readonly LogEntry[],
  opts: { level?: LogLevel | "all"; category?: string; search?: string }
): LogEntry[] {
  const searchLower = opts.search?.trim().toLowerCase() || "";
  return entries.filter((entry) => {
    if (opts.level && opts.level !== "all" && entry.level !== opts.level) {
      return false;
    }
    if (opts.category && opts.category !== "all" && entry.category !== opts.category) {
      return false;
    }
    if (searchLower) {
      const hay = [
        entry.message,
        entry.category,
        entry.source || "",
        entry.meta ? JSON.stringify(entry.meta) : "",
      ]
        .join("\n")
        .toLowerCase();
      if (!hay.includes(searchLower)) return false;
    }
    return true;
  });
}

export function formatLogsForAgent(
  entries: readonly LogEntry[],
  targetMention?: string
): string {
  const tail = entries.slice(-60);
  const lines = tail.map((e) => {
    const src = e.source ? ` (${e.source})` : "";
    const meta = e.meta ? ` ${JSON.stringify(e.meta)}` : "";
    return `${e.ts.slice(11, 23)} [${e.level.toUpperCase()}] [${e.category}]${src} ${e.message}${meta}`;
  });
  const prefix = targetMention ? `${targetMention} ` : "";
  return `${prefix}以下是系统最新运行日志片段（共 ${tail.length} 条），请帮忙排查分析：\n\`\`\`log\n${lines.join("\n")}\n\`\`\``;
}

function computeStats(entries: readonly LogEntry[]): LogStats {
  const stats: LogStats = { debug: 0, info: 0, warn: 0, error: 0, total: 0 };
  for (const e of entries) {
    stats[e.level] += 1;
    stats.total += 1;
  }
  return stats;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export interface LogsViewerPanelProps {
  token: string;
  runtimeMode?: OrbitRuntimeMode;
  onSendMessage: (text: string, attachments?: string[], mentions?: string[]) => void;
  onInsertDraft: (text: string, append?: boolean) => void;
  onNotify: (toast: Omit<ToastItem, "id">) => void;
  onRequestConfirm: (opts: ConfirmOptions) => Promise<boolean>;
}

export const LogsViewerPanel: React.FC<LogsViewerPanelProps> = ({
  token,
  runtimeMode,
  onSendMessage,
  onInsertDraft,
  onNotify,
  onRequestConfirm,
}) => {
  const isStandalone = runtimeMode === "standalone";
  const [entries, setEntries] = useState<LogEntry[]>(() =>
    isStandalone ? STANDALONE_DEMO_LOGS : []
  );
  const [stats, setStats] = useState<LogStats>(() =>
    isStandalone
      ? computeStats(STANDALONE_DEMO_LOGS)
      : { debug: 0, info: 0, warn: 0, error: 0, total: 0 }
  );
  const [minLevel, setMinLevel] = useState<LogLevel>("info");
  const [filePath, setFilePath] = useState<string>("");
  const [fileSizeBytes, setFileSizeBytes] = useState<number>(0);

  const [levelFilter, setLevelFilter] = useState<LogLevel | "all">("all");
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [paused, setPaused] = useState<boolean>(false);
  const [wsConnected, setWsConnected] = useState<boolean>(false);
  const [expandedIds, setExpandedIds] = useState<Record<number, boolean>>({});
  const [loading, setLoading] = useState<boolean>(false);

  const pausedRef = useRef<boolean>(paused);
  pausedRef.current = paused;
  const listRef = useRef<HTMLDivElement | null>(null);

  const authHeaders = useCallback(
    (extra?: Record<string, string>) => {
      const headers: Record<string, string> = { ...extra };
      if (token) headers["Authorization"] = `Bearer ${token}`;
      return headers;
    },
    [token]
  );

  const fetchLogs = useCallback(async () => {
    if (isStandalone) {
      setEntries(STANDALONE_DEMO_LOGS);
      setStats(computeStats(STANDALONE_DEMO_LOGS));
      return;
    }
    setLoading(true);
    try {
      const res = await fetch("/api/logs?limit=500", { headers: authHeaders() });
      if (!res.ok) return;
      const data = (await res.json()) as LogQueryResponse;
      setEntries(Array.isArray(data.entries) ? data.entries : []);
      if (data.stats) setStats(data.stats);
      if (data.minLevel) setMinLevel(data.minLevel);
      if (typeof data.filePath === "string") setFilePath(data.filePath);
      if (typeof data.fileSizeBytes === "number") setFileSizeBytes(data.fileSizeBytes);
    } catch {} finally {
      setLoading(false);
    }
  }, [authHeaders, isStandalone]);

  useEffect(() => {
    if (isStandalone) {
      setEntries(STANDALONE_DEMO_LOGS);
      setStats(computeStats(STANDALONE_DEMO_LOGS));
      setWsConnected(false);
      return;
    }
    if (typeof window === "undefined") return;

    void fetchLogs();

    const loc = window.location;
    const proto = loc.protocol === "https:" ? "wss:" : "ws:";
    const host = loc.host || "127.0.0.1:53292";
    const qs = new URLSearchParams(token ? { t: token } : {});
    const ws = new WebSocket(`${proto}//${host}/ws/logs?${qs.toString()}`);

    ws.onopen = () => {
      setWsConnected(true);
    };

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as any;
        if (msg.type === "snapshot") {
          setEntries(Array.isArray(msg.entries) ? msg.entries : []);
          if (msg.stats) setStats(msg.stats);
          if (msg.minLevel) setMinLevel(msg.minLevel);
          if (typeof msg.filePath === "string") setFilePath(msg.filePath);
          if (typeof msg.fileSizeBytes === "number") setFileSizeBytes(msg.fileSizeBytes);
        } else if (msg.type === "entry" && msg.entry) {
          if (msg.stats) setStats(msg.stats);
          if (!pausedRef.current) {
            setEntries((prev) => {
              const withoutDup = prev.filter((item) => item.id !== msg.entry.id);
              const next = [...withoutDup, msg.entry as LogEntry];
              return next.length > 2000 ? next.slice(next.length - 2000) : next;
            });
          }
        } else if (msg.type === "cleared") {
          setEntries([]);
          if (msg.stats) setStats(msg.stats);
        }
      } catch {}
    };

    ws.onclose = () => {
      setWsConnected(false);
    };

    return () => {
      ws.close();
    };
  }, [fetchLogs, isStandalone, token]);

  const filteredEntries = useMemo(
    () =>
      filterLogEntries(entries, {
        level: levelFilter,
        category: categoryFilter,
        search: searchQuery,
      }),
    [entries, levelFilter, categoryFilter, searchQuery]
  );

  useEffect(() => {
    if (paused) return;
    const el = listRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [filteredEntries.length, paused]);

  const categories = useMemo(() => {
    const set = new Set<string>(DEFAULT_CATEGORIES);
    for (const e of entries) {
      if (e.category) set.add(e.category);
    }
    return Array.from(set);
  }, [entries]);

  const handleChangeMinLevel = async (nextLevel: LogLevel) => {
    setMinLevel(nextLevel);
    if (isStandalone) {
      onNotify({ type: "info", message: `沙箱模式已切换视图采集级别为 ${nextLevel}` });
      return;
    }
    try {
      const res = await fetch("/api/logs/level", {
        method: "PATCH",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ level: nextLevel }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `HTTP ${res.status}`);
      }
      onNotify({ type: "success", message: `服务端日志采集级别已调整为 ${nextLevel.toUpperCase()}` });
    } catch (err: any) {
      onNotify({ type: "error", message: err?.message || "更新日志级别失败" });
    }
  };

  const handleClear = async () => {
    const ok = await onRequestConfirm({
      title: "清空系统日志",
      description: "确认清空当前内存缓冲与活跃日志文件（orbit.log.jsonl）吗？此操作不可撤销。",
      confirmText: "确认清空",
      tone: "danger",
    });
    if (!ok) return;

    if (isStandalone) {
      setEntries([]);
      setStats({ debug: 0, info: 0, warn: 0, error: 0, total: 0 });
      onNotify({ type: "success", message: "已清空示例日志" });
      return;
    }

    try {
      const res = await fetch("/api/logs/clear", {
        method: "POST",
        headers: authHeaders(),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      onNotify({ type: "success", message: "已清空运行日志" });
      void fetchLogs();
    } catch (err: any) {
      onNotify({ type: "error", message: err?.message || "清空日志失败" });
    }
  };

  const handleExport = async (format: "text" | "jsonl") => {
    const content =
      format === "jsonl"
        ? filteredEntries.map((e) => JSON.stringify(e)).join("\n")
        : filteredEntries
            .map((e) => {
              const src = e.source ? ` (${e.source})` : "";
              const meta = e.meta ? ` ${JSON.stringify(e.meta)}` : "";
              return `${e.ts} [${e.level.toUpperCase()}] [${e.category}]${src} ${e.message}${meta}`;
            })
            .join("\n");

    if (typeof window === "undefined" || typeof document === "undefined") return;
    const blob = new Blob([content + (content ? "\n" : "")], {
      type: format === "jsonl" ? "application/x-ndjson;charset=utf-8" : "text/plain;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = format === "jsonl" ? "orbit-logs.jsonl" : "orbit-logs.log";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    onNotify({ type: "success", message: `已导出 ${filteredEntries.length} 条日志 (${format})` });
  };

  const handleSendToAgent = (sendImmediately: boolean) => {
    if (filteredEntries.length === 0) {
      onNotify({ type: "warning", message: "当前筛选结果为空，暂无可发送的日志" });
      return;
    }
    const prompt = formatLogsForAgent(filteredEntries);
    if (sendImmediately) {
      onSendMessage(prompt);
      onNotify({ type: "success", message: "已将最新日志发送给 Agent 排查" });
    } else {
      onInsertDraft(prompt, false);
      onNotify({ type: "info", message: "已将日志片段填入底部输入框" });
    }
  };

  return (
    <div data-testid="logs-viewer-panel" className="flex-1 min-h-0 flex flex-col overflow-hidden">
      {/* Toolbar Row 1: Level Pills & Runtime Level Control */}
      <div
        className="px-3 py-2 border-b flex flex-wrap items-center justify-between gap-2 shrink-0"
        style={{ borderColor: "var(--a2-border)" }}
      >
        <div className="flex flex-wrap items-center gap-1">
          {(["all", "debug", "info", "warn", "error"] as const).map((lvl) => {
            const active = levelFilter === lvl;
            const count = lvl === "all" ? stats.total : stats[lvl];
            const styleMeta = lvl === "all" ? null : LEVEL_STYLES[lvl];
            return (
              <button
                key={lvl}
                type="button"
                data-testid={`logs-filter-${lvl}`}
                onClick={() => setLevelFilter(lvl)}
                className="px-2 py-0.5 rounded-full border text-[10px] font-mono inline-flex items-center gap-1 cursor-pointer transition-colors"
                style={{
                  background: active
                    ? styleMeta?.bg || "var(--a2-accent-soft)"
                    : "var(--a2-surface)",
                  borderColor: active
                    ? styleMeta?.color || "var(--a2-accent)"
                    : "var(--a2-border-strong)",
                  color: active
                    ? styleMeta?.color || "var(--a2-accent)"
                    : "var(--a2-text-secondary)",
                }}
              >
                <span>{lvl === "all" ? "全部" : lvl.toUpperCase()}</span>
                <span className="tabular-nums opacity-80">{count}</span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5 text-[10px] font-mono">
          <span style={{ color: "var(--a2-text-muted)" }}>采集级别:</span>
          <select
            aria-label="运行日志采集级别"
            value={minLevel}
            onChange={(e) => void handleChangeMinLevel(e.target.value as LogLevel)}
            className="px-1.5 py-0.5 rounded border outline-none cursor-pointer"
            style={{
              background: "var(--a2-surface)",
              borderColor: "var(--a2-border-strong)",
              color: "var(--a2-text)",
            }}
          >
            <option value="debug">DEBUG</option>
            <option value="info">INFO</option>
            <option value="warn">WARN</option>
            <option value="error">ERROR</option>
          </select>
        </div>
      </div>

      {/* Toolbar Row 2: Category, Search & Actions */}
      <div
        className="px-3 py-1.5 border-b flex flex-wrap items-center gap-1.5 shrink-0"
        style={{
          borderColor: "var(--a2-border)",
          background: "var(--a2-surface-subtle)",
        }}
      >
        <select
          aria-label="模块分类筛选"
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          className="px-2 py-1 rounded-md border text-[11px] font-mono outline-none cursor-pointer"
          style={{
            background: "var(--a2-surface)",
            borderColor: "var(--a2-border-strong)",
            color: "var(--a2-text)",
          }}
        >
          <option value="all">全部模块</option>
          {categories.map((cat) => (
            <option key={cat} value={cat}>
              {cat}
            </option>
          ))}
        </select>

        <div
          className="flex-1 min-w-[140px] flex items-center gap-1.5 rounded-md border px-2 py-1"
          style={{
            background: "var(--a2-bg)",
            borderColor: "var(--a2-border-strong)",
          }}
        >
          <Icon icon={Search} size={11} className="opacity-60 shrink-0" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="搜索日志内容 / 来源 / 元数据…"
            className="flex-1 bg-transparent text-[11px] font-mono outline-none min-w-0"
            style={{ color: "var(--a2-text)" }}
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              className="opacity-60 hover:opacity-100 cursor-pointer"
              title="清除搜索"
            >
              <Icon icon={X} size={11} />
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={() => setPaused((p) => !p)}
          className="px-2 py-1 rounded-md border text-[10px] font-mono inline-flex items-center gap-1 cursor-pointer"
          style={{
            background: paused ? "var(--a2-amber-soft)" : "var(--a2-surface)",
            borderColor: paused ? "var(--a2-amber)" : "var(--a2-border-strong)",
            color: paused ? "var(--a2-amber)" : "var(--a2-text-secondary)",
          }}
          title={paused ? "恢复实时日志流" : "暂停自动追加滚动"}
        >
          <Icon icon={paused ? Play : Pause} size={10} />
          <span>{paused ? "继续" : "暂停"}</span>
        </button>

        <button
          type="button"
          onClick={() => void handleExport("jsonl")}
          className="px-2 py-1 rounded-md border text-[10px] font-mono inline-flex items-center gap-1 cursor-pointer"
          style={{
            background: "var(--a2-surface)",
            borderColor: "var(--a2-border-strong)",
            color: "var(--a2-text-secondary)",
          }}
          title="导出筛选后的结构化 JSONL 日志"
        >
          <Icon icon={Download} size={10} />
          <span>导出</span>
        </button>

        <button
          type="button"
          onClick={() => handleSendToAgent(false)}
          className="px-2 py-1 rounded-md border text-[10px] inline-flex items-center gap-1 cursor-pointer"
          style={{
            background: "var(--a2-surface)",
            borderColor: "var(--a2-border-strong)",
            color: "var(--a2-text-secondary)",
          }}
          title="把当前筛选日志填入对话输入框"
        >
          <Icon icon={MessageSquarePlus} size={10} />
          <span>引用</span>
        </button>

        <button
          type="button"
          onClick={() => handleSendToAgent(true)}
          className="px-2 py-1 rounded-md text-[10px] font-semibold inline-flex items-center gap-1 cursor-pointer"
          style={{
            background: "var(--a2-accent)",
            color: "var(--a2-bg)",
          }}
          title="直接将当前日志发给 Agent 分析排查"
        >
          <Icon icon={Send} size={10} />
          <span>发给 Agent</span>
        </button>

        <button
          type="button"
          onClick={() => void fetchLogs()}
          disabled={loading}
          className="p-1 rounded-md border cursor-pointer disabled:opacity-50"
          style={{
            background: "var(--a2-surface)",
            borderColor: "var(--a2-border-strong)",
            color: "var(--a2-text-secondary)",
          }}
          title="刷新日志"
        >
          <Icon icon={RefreshCw} size={11} />
        </button>

        <button
          type="button"
          onClick={() => void handleClear()}
          className="p-1 rounded-md border cursor-pointer"
          style={{
            background: "var(--a2-surface)",
            borderColor: "var(--a2-border-strong)",
            color: "var(--a2-danger)",
          }}
          title="清空日志"
        >
          <Icon icon={Trash2} size={11} />
        </button>
      </div>

      {/* Log Stream List */}
      <div
        ref={listRef}
        className="flex-1 min-h-0 overflow-auto font-mono text-[11px] divide-y"
        style={{
          background: "var(--a2-code-bg)",
          borderColor: "var(--a2-border)",
        }}
      >
        {filteredEntries.length === 0 ? (
          <div
            className="h-full flex flex-col items-center justify-center p-6 text-center gap-2"
            style={{ color: "var(--a2-text-muted)" }}
          >
            <Icon icon={ScrollText} size={24} />
            <div>暂无匹配的运行日志条目</div>
          </div>
        ) : (
          filteredEntries.map((entry) => {
            const lvlMeta = LEVEL_STYLES[entry.level];
            const hasMeta = Boolean(entry.meta && Object.keys(entry.meta).length > 0);
            const isExpanded = Boolean(expandedIds[entry.id]);
            return (
              <div
                key={entry.id}
                className="px-3 py-1.5 hover:bg-[var(--a2-hover-bg)] transition-colors"
                style={{ borderColor: "var(--a2-border)" }}
              >
                <div className="flex items-start gap-2">
                  <span
                    className="shrink-0 text-[10px] tabular-nums pt-0.5"
                    style={{ color: "var(--a2-text-muted)" }}
                    title={entry.ts}
                  >
                    {entry.ts.slice(11, 23)}
                  </span>

                  <span
                    className="shrink-0 px-1.5 py-0.2 rounded text-[9px] font-semibold mt-0.5"
                    style={{
                      background: lvlMeta.bg,
                      color: lvlMeta.color,
                    }}
                  >
                    {lvlMeta.label}
                  </span>

                  <span
                    className="shrink-0 px-1.5 py-0.2 rounded border text-[9px] mt-0.5"
                    style={{
                      background: "var(--a2-surface)",
                      borderColor: "var(--a2-border-strong)",
                      color: "var(--a2-text-secondary)",
                    }}
                  >
                    {entry.category}
                  </span>

                  {entry.source && (
                    <span
                      className="shrink-0 text-[10px] max-w-[140px] truncate pt-0.5"
                      style={{ color: "var(--a2-accent)" }}
                      title={entry.source}
                    >
                      {entry.source}
                    </span>
                  )}

                  <span
                    className="flex-1 min-w-0 break-all leading-[17px]"
                    style={{ color: "var(--a2-text)" }}
                  >
                    {entry.message}
                  </span>

                  {hasMeta && (
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedIds((prev) => ({
                          ...prev,
                          [entry.id]: !prev[entry.id],
                        }))
                      }
                      className="shrink-0 p-0.5 rounded opacity-70 hover:opacity-100 cursor-pointer"
                      style={{ color: "var(--a2-text-muted)" }}
                      title={isExpanded ? "收起元数据" : "展开结构化元数据"}
                    >
                      <Icon icon={isExpanded ? ChevronDown : ChevronRight} size={12} />
                    </button>
                  )}
                </div>

                {hasMeta && isExpanded && (
                  <pre
                    className="mt-1.5 ml-16 p-2 rounded border text-[10px] overflow-x-auto leading-relaxed"
                    style={{
                      background: "var(--a2-surface)",
                      borderColor: "var(--a2-border-strong)",
                      color: "var(--a2-text-secondary)",
                    }}
                  >
                    {JSON.stringify(entry.meta, null, 2)}
                  </pre>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Footer Status */}
      <div
        className="px-3 py-1 border-t flex items-center justify-between gap-2 text-[10px] font-mono shrink-0"
        style={{
          background: "var(--a2-surface-subtle)",
          borderColor: "var(--a2-border)",
          color: "var(--a2-text-muted)",
        }}
      >
        <div className="flex items-center gap-2">
          <span
            className="inline-flex items-center gap-1"
            style={{
              color: isStandalone
                ? "var(--a2-accent)"
                : wsConnected
                  ? "var(--a2-emerald)"
                  : "var(--a2-amber)",
            }}
          >
            <span
              className="w-1.5 h-1.5 rounded-full"
              style={{
                background: isStandalone
                  ? "var(--a2-accent)"
                  : wsConnected
                    ? "var(--a2-emerald)"
                    : "var(--a2-amber)",
              }}
            />
            {isStandalone ? "沙箱示例日志" : wsConnected ? "实时日志流已连接" : "轮询 / 未连接"}
          </span>
          <span>
            显示 {filteredEntries.length}/{entries.length} 条
          </span>
        </div>

        <div className="truncate max-w-[260px]" title={filePath ? maskHomePath(filePath) : undefined}>
          {filePath ? `${maskHomePath(filePath)} (${formatBytes(fileSizeBytes)})` : "内存缓冲"}
        </div>
      </div>
    </div>
  );
};
