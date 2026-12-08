import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Copy,
  Download,
  Eraser,
  MessageSquarePlus,
  Plus,
  Send,
  Square,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { maskHomePath } from "@orbit/protocol";
import type { OrbitRuntimeMode } from "../a2ui/context.js";
import type { ToastItem } from "./FeedbackOverlay.js";
import { Icon } from "./Icon.js";
import type { PtySessionMeta } from "./devWorkbenchTypes.js";

export interface CliPresetStatus {
  command: string;
  harnessId?: string;
  name: string;
  installed: boolean;
  resolvedPath?: string;
  installCommand?: string;
}

const FALLBACK_CLI_PRESETS: CliPresetStatus[] = [
  { command: "claude", harnessId: "claude-code", name: "Claude Code", installed: true },
  { command: "codex", harnessId: "codex", name: "OpenAI Codex", installed: true },
  { command: "gemini", harnessId: "gemini", name: "Gemini CLI", installed: true },
  { command: "opencode", harnessId: "opencode", name: "OpenCode", installed: true },
  { command: "aider", harnessId: "aider", name: "Aider", installed: true },
  { command: "qwen", harnessId: "qwen-code", name: "Qwen Code", installed: true },
  { command: "kimi", harnessId: "kimi", name: "Kimi CLI", installed: true },
];

/**
 * Splits a shell-style command line respecting single quotes, double quotes, and backslash escapes.
 */
export function tokenizeCommandLine(input: string): string[] {
  const trimmed = input.trim();
  if (!trimmed) return [];
  const tokens: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  let escaping = false;

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]!;
    if (escaping) {
      current += ch;
      escaping = false;
      continue;
    }
    if (ch === "\\" && !inSingle) {
      escaping = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (/\s/.test(ch) && !inSingle && !inDouble) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }

  if (escaping) current += "\\";
  if (current.length > 0) {
    tokens.push(current);
  }
  return tokens;
}

function isRunnableInstallCommand(cmd?: string): cmd is string {
  if (!cmd) return false;
  const trimmed = cmd.trim();
  if (!trimmed) return false;
  return !trimmed.startsWith("Install ") && !trimmed.startsWith("在 ");
}

export interface AnsiSpan {
  text: string;
  fg?: string;
  bg?: string;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
}

export type AnsiLine = AnsiSpan[];

const ANSI_FG_COLORS: Record<number, string> = {
  30: "#4b5563",
  31: "#f28b82",
  32: "#81c995",
  33: "#fdd663",
  34: "#8ab4f8",
  35: "#c58af9",
  36: "#78d9ec",
  37: "#e8eaed",
  90: "#80868b",
  91: "#f6aea9",
  92: "#a8dab5",
  93: "#fde293",
  94: "#aecbfa",
  95: "#d7aefb",
  96: "#a1e4f2",
  97: "#ffffff",
};

const ANSI_BG_COLORS: Record<number, string> = {
  40: "rgba(31, 41, 55, 0.7)",
  41: "rgba(242, 139, 130, 0.22)",
  42: "rgba(129, 201, 149, 0.22)",
  43: "rgba(253, 214, 99, 0.22)",
  44: "rgba(138, 180, 248, 0.22)",
  45: "rgba(197, 138, 249, 0.22)",
  46: "rgba(120, 217, 236, 0.22)",
  47: "rgba(232, 234, 237, 0.22)",
  100: "rgba(75, 85, 99, 0.45)",
  101: "rgba(242, 139, 130, 0.3)",
  102: "rgba(129, 201, 149, 0.3)",
  103: "rgba(253, 214, 99, 0.3)",
  104: "rgba(138, 180, 248, 0.3)",
  105: "rgba(197, 138, 249, 0.3)",
  106: "rgba(120, 217, 236, 0.3)",
  107: "rgba(255, 255, 255, 0.28)",
};

/**
 * Strips ANSI/VT escape codes on the client for clean chat injection.
 */
export function stripAnsiClient(raw: string): string {
  if (!raw) return "";
  return raw
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b[PX^_][^\x1b]*\x1b\\/g, "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b(?:[@-Z\\-_]|[()#%*+\-./][@-~])/g, "")
    .replace(/\r\n/g, "\n");
}

/**
 * Lightweight ANSI/VT terminal output parser supporting SGR colors/styles,
 * `\r` line overwrites, `\x1b[2J` screen clears, and `\x1b[K` erase-to-EOL.
 */
export function parseAnsiToLines(raw: string, maxLines = 600): AnsiLine[] {
  if (!raw) return [[]];

  const lines: AnsiLine[] = [[]];
  let curLineIdx = 0;
  let style: Omit<AnsiSpan, "text"> = {};

  const pushText = (text: string) => {
    if (!text) return;
    const line = lines[curLineIdx]!;
    const last = line[line.length - 1];
    if (
      last &&
      last.fg === style.fg &&
      last.bg === style.bg &&
      last.bold === style.bold &&
      last.dim === style.dim &&
      last.italic === style.italic &&
      last.underline === style.underline
    ) {
      last.text += text;
    } else {
      line.push({ text, ...style });
    }
  };

  const applySgr = (paramsStr: string) => {
    const codes = paramsStr
      ? paramsStr.split(";").map((s) => (s === "" ? 0 : Number.parseInt(s, 10)))
      : [0];
    for (const c of codes) {
      if (Number.isNaN(c) || c === 0) {
        style = {};
      } else if (c === 1) {
        style = { ...style, bold: true };
      } else if (c === 2) {
        style = { ...style, dim: true };
      } else if (c === 3) {
        style = { ...style, italic: true };
      } else if (c === 4) {
        style = { ...style, underline: true };
      } else if (c === 22) {
        style = { ...style, bold: undefined, dim: undefined };
      } else if (c === 23) {
        style = { ...style, italic: undefined };
      } else if (c === 24) {
        style = { ...style, underline: undefined };
      } else if (c === 39) {
        style = { ...style, fg: undefined };
      } else if (c === 49) {
        style = { ...style, bg: undefined };
      } else if (ANSI_FG_COLORS[c]) {
        style = { ...style, fg: ANSI_FG_COLORS[c] };
      } else if (ANSI_BG_COLORS[c]) {
        style = { ...style, bg: ANSI_BG_COLORS[c] };
      }
    }
  };

  let i = 0;
  let buf = "";
  const flush = () => {
    if (buf) {
      pushText(buf);
      buf = "";
    }
  };

  while (i < raw.length) {
    const ch = raw[i]!;
    if (ch === "\x1b") {
      flush();
      const next = raw[i + 1];
      if (next === "[") {
        // CSI sequence
        let j = i + 2;
        while (j < raw.length && !/[ @-~]/.test(raw[j]!)) {
          j += 1;
        }
        if (j < raw.length) {
          const params = raw.slice(i + 2, j);
          const finalChar = raw[j]!;
          if (finalChar === "m") {
            applySgr(params);
          } else if (finalChar === "J" && (params === "2" || params === "3")) {
            lines.length = 0;
            lines.push([]);
            curLineIdx = 0;
          } else if (finalChar === "K") {
            // Erase from cursor to end of line
            if (params === "2" || params === "0" || params === "") {
              if (params === "2") lines[curLineIdx] = [];
            }
          }
          i = j + 1;
          continue;
        }
      } else if (next === "]") {
        // OSC sequence up to BEL or ST
        let j = i + 2;
        while (j < raw.length) {
          if (raw[j] === "\x07") {
            j += 1;
            break;
          }
          if (raw[j] === "\x1b" && raw[j + 1] === "\\") {
            j += 2;
            break;
          }
          j += 1;
        }
        i = j;
        continue;
      } else if (next) {
        i += 2;
        continue;
      }
    }

    if (ch === "\r") {
      flush();
      if (raw[i + 1] === "\n") {
        lines.push([]);
        curLineIdx += 1;
        i += 2;
      } else {
        // Carriage return overwrites current line
        lines[curLineIdx] = [];
        i += 1;
      }
      continue;
    }

    if (ch === "\n") {
      flush();
      lines.push([]);
      curLineIdx += 1;
      i += 1;
      continue;
    }

    if (ch === "\x08" || ch === "\x7f") {
      flush();
      const line = lines[curLineIdx]!;
      const last = line[line.length - 1];
      if (last && last.text.length > 0) {
        last.text = last.text.slice(0, -1);
        if (last.text.length === 0) line.pop();
      }
      i += 1;
      continue;
    }

    buf += ch;
    i += 1;
  }
  flush();

  if (lines.length > maxLines) {
    return lines.slice(lines.length - maxLines);
  }
  return lines;
}

function translateKeyToTerminalBytes(e: React.KeyboardEvent<HTMLDivElement>): string | null {
  if (e.nativeEvent.isComposing) return null;

  if (e.ctrlKey && !e.metaKey && !e.altKey) {
    const k = e.key.toLowerCase();
    if (k === "c") return "\x03";
    if (k === "d") return "\x04";
    if (k === "l") return "\x0c";
    if (k === "z") return "\x1a";
    if (k === "u") return "\x15";
    if (k === "a") return "\x01";
    if (k === "e") return "\x05";
  }

  if (e.metaKey) return null;

  switch (e.key) {
    case "Enter":
      return "\r";
    case "Backspace":
      return "\x7f";
    case "Tab":
      return "\t";
    case "Escape":
      return "\x1b";
    case "ArrowUp":
      return "\x1b[A";
    case "ArrowDown":
      return "\x1b[B";
    case "ArrowRight":
      return "\x1b[C";
    case "ArrowLeft":
      return "\x1b[D";
    case "Home":
      return "\x1b[H";
    case "End":
      return "\x1b[F";
    case "Delete":
      return "\x1b[3~";
    default:
      if (e.key.length === 1) return e.key;
      return null;
  }
}

export interface InteractiveTerminalViewProps {
  token: string;
  currentSessionId: string;
  effectiveWorkspace: string;
  runtimeMode?: OrbitRuntimeMode;
  onSendMessage: (text: string, attachments?: string[], mentions?: string[]) => void;
  onInsertDraft: (text: string, append?: boolean) => void;
  onNotify: (toast: Omit<ToastItem, "id">) => void;
}

export const InteractiveTerminalView: React.FC<InteractiveTerminalViewProps> = ({
  token,
  currentSessionId,
  effectiveWorkspace,
  runtimeMode,
  onSendMessage,
  onInsertDraft,
  onNotify,
}) => {
  const isStandalone = runtimeMode === "standalone";
  const [sessions, setSessions] = useState<PtySessionMeta[]>([]);
  const [cliPresets, setCliPresets] = useState<CliPresetStatus[]>(FALLBACK_CLI_PRESETS);
  const [activeId, setActiveId] = useState<string>("");
  const [rawOutput, setRawOutput] = useState<string>("");
  const [wsConnected, setWsConnected] = useState<boolean>(false);
  const [creating, setCreating] = useState<boolean>(false);
  const [launchCmd, setLaunchCmd] = useState<string>("");
  const [lineInput, setLineInput] = useState<string>("");
  const [missingCliBanner, setMissingCliBanner] = useState<{
    command: string;
    installCommand?: string;
    message: string;
  } | null>(null);
  const [copiedInstall, setCopiedInstall] = useState<boolean>(false);

  const wsRef = useRef<WebSocket | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);

  const authHeaders = useCallback(
    (extra?: Record<string, string>) => {
      const headers: Record<string, string> = { ...extra };
      if (token) headers["Authorization"] = `Bearer ${token}`;
      return headers;
    },
    [token]
  );

  const fetchSessions = useCallback(async () => {
    if (isStandalone) return;
    try {
      const res = await fetch("/api/workspace/pty/sessions", {
        headers: authHeaders(),
      });
      if (!res.ok) return;
      const data = await res.json();
      const list = Array.isArray(data.sessions) ? (data.sessions as PtySessionMeta[]) : [];
      if (Array.isArray(data.cliPresets) && data.cliPresets.length > 0) {
        setCliPresets(data.cliPresets as CliPresetStatus[]);
      }
      setSessions(list);
      setActiveId((prev) => {
        if (prev && list.some((s) => s.id === prev)) return prev;
        return list[0]?.id ?? "";
      });
    } catch {}
  }, [authHeaders, isStandalone]);

  useEffect(() => {
    void fetchSessions();
  }, [fetchSessions]);

  const handleCreateSession = async (
    commandOverride?: string,
    opts?: { title?: string; initialInput?: string }
  ) => {
    if (isStandalone) {
      onNotify({
        type: "info",
        message: "在线沙箱模式不支持打开本地宿主机 PTY，请在本地运行服务或桌面端体验。",
      });
      return;
    }
    setCreating(true);
    try {
      const cmdRaw = (commandOverride ?? launchCmd).trim();
      const parts = tokenizeCommandLine(cmdRaw);
      const res = await fetch("/api/workspace/pty/sessions", {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          sessionId: currentSessionId || undefined,
          worktree: effectiveWorkspace || undefined,
          ...(parts.length > 0
            ? { command: parts[0], args: parts.slice(1), title: opts?.title || parts[0] }
            : opts?.title
              ? { title: opts.title }
              : {}),
          ...(opts?.initialInput ? { initialInput: opts.initialInput } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status === 400 && data?.code === "COMMAND_NOT_FOUND") {
          setMissingCliBanner({
            command: data.command || parts[0] || cmdRaw,
            installCommand: data.installCommand,
            message: data.error || `未在本机 PATH 中找到命令 "${parts[0] || cmdRaw}"`,
          });
        }
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      setMissingCliBanner(null);
      if (!commandOverride) setLaunchCmd("");
      const created = data.session as PtySessionMeta;
      await fetchSessions();
      setActiveId(created.id);
    } catch (err: any) {
      onNotify({ type: "error", message: err?.message || "创建 PTY 终端失败" });
    } finally {
      setCreating(false);
    }
  };

  const handleCloseSession = async (id: string) => {
    if (id.startsWith("seat:")) return;
    try {
      const res = await fetch(
        `/api/workspace/pty/sessions/${encodeURIComponent(id)}`,
        {
          method: "DELETE",
          headers: authHeaders(),
        }
      );
      if (res.ok) {
        if (activeId === id) {
          setRawOutput("");
          setActiveId("");
        }
        await fetchSessions();
      }
    } catch {}
  };

  // Connect WebSocket to active PTY session
  useEffect(() => {
    if (isStandalone || !activeId || typeof window === "undefined") {
      setWsConnected(false);
      return;
    }

    setRawOutput("");
    const loc = window.location;
    const proto = loc.protocol === "https:" ? "wss:" : "ws:";
    const host = loc.host || "127.0.0.1:53292";
    const qs = new URLSearchParams({
      id: activeId,
      ...(token ? { t: token } : {}),
    });
    const ws = new WebSocket(`${proto}//${host}/ws/pty?${qs.toString()}`);
    wsRef.current = ws;

    ws.onopen = () => {
      setWsConnected(true);
      const el = viewportRef.current;
      if (el) {
        const cols = Math.max(40, Math.floor((el.clientWidth - 20) / 7.2));
        const rows = Math.max(12, Math.floor((el.clientHeight - 16) / 17));
        try {
          ws.send(JSON.stringify({ type: "resize", cols, rows }));
        } catch {}
      }
    };

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data));
        if (msg.type === "scrollback" && typeof msg.data === "string") {
          setRawOutput(msg.data);
        } else if (msg.type === "output" && typeof msg.data === "string") {
          setRawOutput((prev) => {
            const combined = prev + msg.data;
            return combined.length > 180_000
              ? combined.slice(combined.length - 180_000)
              : combined;
          });
        } else if (msg.type === "exit") {
          setRawOutput(
            (prev) =>
              prev + `\r\n\x1b[90m[process exited: code=${msg.exitCode ?? "?"}]\x1b[0m\r\n`
          );
          void fetchSessions();
        }
      } catch {}
    };

    ws.onclose = () => {
      setWsConnected(false);
    };

    return () => {
      ws.close();
      if (wsRef.current === ws) wsRef.current = null;
    };
  }, [activeId, isStandalone, token, fetchSessions]);

  // Sync PTY dimensions automatically when workbench container is dragged / resized
  useEffect(() => {
    const el = viewportRef.current;
    if (!el || typeof ResizeObserver === "undefined" || !wsConnected) return;

    let timer: ReturnType<typeof setTimeout> | null = null;
    const sendResize = () => {
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      const cols = Math.max(40, Math.floor((el.clientWidth - 20) / 7.2));
      const rows = Math.max(12, Math.floor((el.clientHeight - 16) / 17));
      try {
        ws.send(JSON.stringify({ type: "resize", cols, rows }));
      } catch {}
    };

    const observer = new ResizeObserver(() => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(sendResize, 60);
    });
    observer.observe(el);

    return () => {
      if (timer) clearTimeout(timer);
      observer.disconnect();
    };
  }, [wsConnected, activeId]);

  // Auto-scroll to bottom on output
  useEffect(() => {
    const el = viewportRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [rawOutput]);

  const sendPtyInput = (data: string) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ type: "input", data }));
  };

  const sendPtySignal = (signal: "SIGINT" | "SIGTERM") => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ type: "signal", signal }));
  };

  const parsedLines = useMemo(() => parseAnsiToLines(rawOutput), [rawOutput]);

  const handleCaptureToAgent = (sendImmediately: boolean) => {
    const cleaned = stripAnsiClient(rawOutput).trim();
    if (!cleaned) {
      onNotify({ type: "warning", message: "当前终端暂无输出可截取" });
      return;
    }
    const tail = cleaned.length > 3000 ? `...\n${cleaned.slice(-3000)}` : cleaned;
    const prompt = `以下是终端实时输出的最新片段（工作目录：${maskHomePath(effectiveWorkspace)}），请查看并协助处理：\n\`\`\`text\n${tail}\n\`\`\``;
    if (sendImmediately) {
      onSendMessage(prompt);
      onNotify({ type: "success", message: "已将终端输出发送给 Agent" });
    } else {
      onInsertDraft(prompt, false);
      onNotify({ type: "info", message: "已将终端输出填入底部输入框" });
    }
  };

  if (isStandalone) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-6 text-center gap-3">
        <Icon icon={Terminal} size={28} className="text-[var(--a2-accent)]" />
        <div className="text-xs font-medium">
          交互式 PTY 终端需要本地 Node/Tauri 后端支持
        </div>
        <div
          className="text-[11px] max-w-sm leading-relaxed"
          style={{ color: "var(--a2-text-muted)" }}
        >
          在本地执行 <code className="font-mono">npm start</code> 或启动桌面客户端后，可在当前工作区或隔离的 Git Worktree 中打开真实交互式 Shell，并直接接管或运行{" "}
          <code className="font-mono">claude / codex / opencode / aider</code> 等任意 CLI Agent。
        </div>
      </div>
    );
  }

  return (
    <div data-testid="interactive-terminal-view" className="flex-1 min-h-0 flex flex-col overflow-hidden">
      {/* PTY Session Tabs + Launcher */}
      <div
        className="px-3 py-2 border-b flex flex-col gap-2 shrink-0"
        style={{ borderColor: "var(--a2-border)" }}
      >
        <div className="flex flex-wrap items-center gap-1.5">
          {sessions.map((s) => {
            const active = s.id === activeId;
            return (
              <div
                key={s.id}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-mono"
                style={{
                  background: active ? "var(--a2-accent-soft)" : "var(--a2-surface)",
                  borderColor: active ? "var(--a2-accent)" : "var(--a2-border-strong)",
                  color: active ? "var(--a2-accent)" : "var(--a2-text-secondary)",
                }}
              >
                <span
                  className="w-1.5 h-1.5 rounded-full"
                  style={{
                    background: s.alive ? "var(--a2-emerald)" : "var(--a2-text-muted)",
                  }}
                />
                <button
                  type="button"
                  onClick={() => setActiveId(s.id)}
                  className="cursor-pointer truncate max-w-[130px]"
                  title={`${s.command}\n${maskHomePath(s.cwd)}`}
                >
                  {s.title}
                </button>
                {s.kind === "shell" && (
                  <button
                    type="button"
                    onClick={() => void handleCloseSession(s.id)}
                    className="opacity-60 hover:opacity-100 cursor-pointer"
                    title="关闭此终端"
                  >
                    <Icon icon={Trash2} size={10} />
                  </button>
                )}
              </div>
            );
          })}

          <button
            type="button"
            disabled={creating}
            onClick={() => void handleCreateSession()}
            className="px-2 py-0.5 rounded-md border text-[11px] font-mono flex items-center gap-1 cursor-pointer"
            style={{
              background: "var(--a2-surface)",
              borderColor: "var(--a2-border-strong)",
              color: "var(--a2-text)",
            }}
          >
            <Icon icon={Plus} size={11} />
            <span>新建 Shell</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <span
            className="text-[10px] font-mono mr-0.5"
            style={{ color: "var(--a2-text-muted)" }}
          >
            CLI 速启:
          </span>
          {cliPresets.map((preset) => (
            <button
              key={preset.command}
              type="button"
              disabled={creating}
              onClick={() => {
                if (!preset.installed) {
                  setMissingCliBanner({
                    command: preset.command,
                    installCommand: preset.installCommand,
                    message: `未在本机 PATH 中检测到 ${preset.name} (${preset.command})`,
                  });
                  return;
                }
                void handleCreateSession(preset.command);
              }}
              className={`px-1.5 py-0.5 rounded border text-[10px] font-mono cursor-pointer inline-flex items-center gap-1 hover:brightness-110 disabled:opacity-40 ${
                preset.installed ? "" : "border-dashed opacity-75"
              }`}
              style={{
                background: "var(--a2-surface-subtle)",
                borderColor: preset.installed ? "var(--a2-border-strong)" : "var(--a2-border)",
                color: preset.installed ? "var(--a2-text-secondary)" : "var(--a2-text-muted)",
              }}
              title={
                preset.installed
                  ? `启动 ${preset.name}${preset.resolvedPath ? ` (${preset.resolvedPath})` : ""}`
                  : `未安装 ${preset.name} · 点击查看安装命令`
              }
            >
              <span
                className="w-1.5 h-1.5 rounded-full shrink-0"
                style={{
                  background: preset.installed ? "var(--a2-emerald)" : "transparent",
                  border: preset.installed ? undefined : "1px solid var(--a2-text-muted)",
                }}
              />
              <span>{preset.command}</span>
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5">
          <input
            type="text"
            value={launchCmd}
            onChange={(e) => setLaunchCmd(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void handleCreateSession();
              }
            }}
            placeholder="启动交互式 CLI Agent（如 claude / codex / opencode / aider）"
            className="flex-1 rounded-md border px-2 py-1 text-[11px] font-mono outline-none"
            style={{
              background: "var(--a2-bg)",
              borderColor: "var(--a2-border-strong)",
              color: "var(--a2-text)",
            }}
          />
          <button
            type="button"
            disabled={creating || !launchCmd.trim()}
            onClick={() => void handleCreateSession()}
            className="px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer disabled:opacity-40"
            style={{
              background: "var(--a2-accent)",
              color: "var(--a2-bg)",
            }}
          >
            启动 CLI
          </button>
        </div>

        {missingCliBanner && (
          <div
            data-testid="pty-missing-cli-banner"
            className="rounded-lg border px-2.5 py-2 flex flex-col gap-1.5 text-[11px]"
            style={{
              background: "var(--a2-amber-soft)",
              borderColor: "var(--a2-amber)",
              color: "var(--a2-text)",
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono font-medium truncate" style={{ color: "var(--a2-amber)" }}>
                未在本机检测到 &quot;{missingCliBanner.command}&quot;
              </span>
              <button
                type="button"
                onClick={() => setMissingCliBanner(null)}
                className="opacity-70 hover:opacity-100 cursor-pointer shrink-0"
                title="关闭提示"
              >
                <Icon icon={X} size={12} />
              </button>
            </div>
            {missingCliBanner.installCommand ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <code
                  className="px-1.5 py-0.5 rounded border text-[10px] font-mono truncate max-w-full"
                  style={{
                    background: "var(--a2-code-bg)",
                    borderColor: "var(--a2-border-strong)",
                    color: "var(--a2-text)",
                  }}
                >
                  {missingCliBanner.installCommand}
                </code>
                {isRunnableInstallCommand(missingCliBanner.installCommand) && (
                  <button
                    type="button"
                    disabled={creating}
                    onClick={() => {
                      const installCmd = missingCliBanner.installCommand!;
                      const targetCmd = missingCliBanner.command;
                      setMissingCliBanner(null);
                      void handleCreateSession("", {
                        title: `install-${targetCmd}`,
                        initialInput: `${installCmd}\r`,
                      });
                    }}
                    className="px-2 py-0.5 rounded text-[10px] font-semibold cursor-pointer inline-flex items-center gap-1"
                    style={{
                      background: "var(--a2-accent)",
                      color: "var(--a2-bg)",
                    }}
                  >
                    <Icon icon={Download} size={10} />
                    <span>在 Shell 中安装</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    try {
                      void navigator.clipboard?.writeText(missingCliBanner.installCommand || "");
                      setCopiedInstall(true);
                      setTimeout(() => setCopiedInstall(false), 1500);
                      onNotify({ type: "success", message: "已复制安装命令" });
                    } catch {}
                  }}
                  className="px-2 py-0.5 rounded border text-[10px] font-mono cursor-pointer inline-flex items-center gap-1"
                  style={{
                    background: "var(--a2-surface)",
                    borderColor: "var(--a2-border-strong)",
                    color: "var(--a2-text-secondary)",
                  }}
                >
                  <Icon icon={copiedInstall ? Check : Copy} size={10} />
                  <span>{copiedInstall ? "已复制" : "复制命令"}</span>
                </button>
              </div>
            ) : (
              <div className="text-[10px] font-mono" style={{ color: "var(--a2-text-secondary)" }}>
                {missingCliBanner.message} · 请先在本机安装该命令或使用「新建 Shell」检查 PATH。
              </div>
            )}
          </div>
        )}
      </div>

      {/* Terminal Action Bar */}
      {activeId && (
        <div
          className="px-3 py-1 border-b flex flex-wrap items-center justify-between gap-2 shrink-0 text-[11px]"
          style={{
            background: "var(--a2-surface-subtle)",
            borderColor: "var(--a2-border)",
          }}
        >
          <div className="flex items-center gap-2 font-mono">
            <span
              className="px-1.5 py-0.2 rounded text-[10px]"
              style={{
                background: wsConnected
                  ? "var(--a2-emerald-soft)"
                  : "var(--a2-amber-soft)",
                color: wsConnected ? "var(--a2-emerald)" : "var(--a2-amber)",
              }}
            >
              {wsConnected ? "PTY 已连接" : "未连接"}
            </span>
            <span
              className="truncate max-w-[180px]"
              style={{ color: "var(--a2-text-muted)" }}
            >
              {maskHomePath(effectiveWorkspace)}
            </span>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => sendPtySignal("SIGINT")}
              className="px-2 py-0.5 rounded border font-mono cursor-pointer flex items-center gap-1"
              style={{
                borderColor: "var(--a2-border-strong)",
                color: "var(--a2-danger)",
              }}
              title="发送 Ctrl+C (SIGINT)"
            >
              <Icon icon={Square} size={10} />
              <span>Ctrl+C</span>
            </button>
            <button
              type="button"
              onClick={() => setRawOutput("")}
              className="px-2 py-0.5 rounded border font-mono cursor-pointer flex items-center gap-1"
              style={{
                borderColor: "var(--a2-border-strong)",
                color: "var(--a2-text-secondary)",
              }}
            >
              <Icon icon={Eraser} size={10} />
              <span>清屏</span>
            </button>
            <button
              type="button"
              onClick={() => handleCaptureToAgent(false)}
              className="px-2 py-0.5 rounded border cursor-pointer flex items-center gap-1"
              style={{
                borderColor: "var(--a2-border-strong)",
                color: "var(--a2-text-secondary)",
              }}
              title="把当前终端输出填入对话输入框"
            >
              <Icon icon={MessageSquarePlus} size={10} />
              <span>引用输出</span>
            </button>
            <button
              type="button"
              onClick={() => handleCaptureToAgent(true)}
              className="px-2 py-0.5 rounded font-semibold cursor-pointer flex items-center gap-1"
              style={{
                background: "var(--a2-accent)",
                color: "var(--a2-bg)",
              }}
            >
              <Icon icon={Send} size={10} />
              <span>发给 Agent</span>
            </button>
          </div>
        </div>
      )}

      {/* ANSI Terminal Viewport */}
      {activeId ? (
        <>
          <div
            ref={viewportRef}
            tabIndex={0}
            onKeyDown={(e) => {
              const bytes = translateKeyToTerminalBytes(e);
              if (bytes !== null) {
                e.preventDefault();
                sendPtyInput(bytes);
              }
            }}
            onPaste={(e) => {
              const pasted = e.clipboardData?.getData("text");
              if (pasted) {
                e.preventDefault();
                sendPtyInput(pasted);
              }
            }}
            className="flex-1 min-h-0 overflow-auto p-3 font-mono text-[11.5px] leading-[17px] outline-none focus:ring-1 focus:ring-[var(--a2-accent)] cursor-text"
            style={{
              background: "var(--a2-code-bg)",
              color: "var(--a2-text)",
            }}
            title="点击此处可直接键盘交互（支持 Ctrl+C / 方向键 / 粘贴）"
          >
            {parsedLines.map((line, idx) => (
              <div key={idx} className="min-h-[17px] whitespace-pre-wrap break-all">
                {line.length === 0 ? (
                  " "
                ) : (
                  line.map((span, sIdx) => (
                    <span
                      key={sIdx}
                      style={{
                        color: span.fg,
                        background: span.bg,
                        fontWeight: span.bold ? 700 : undefined,
                        opacity: span.dim ? 0.68 : undefined,
                        fontStyle: span.italic ? "italic" : undefined,
                        textDecoration: span.underline ? "underline" : undefined,
                      }}
                    >
                      {span.text}
                    </span>
                  ))
                )}
              </div>
            ))}
          </div>

          {/* Quick Line Input Bar (IME-friendly fallback) */}
          <div
            className="px-3 py-1.5 border-t flex items-center gap-2 shrink-0"
            style={{
              background: "var(--a2-surface)",
              borderColor: "var(--a2-border)",
            }}
          >
            <span
              className="text-xs font-mono"
              style={{ color: "var(--a2-accent)" }}
            >
              &gt;
            </span>
            <input
              type="text"
              value={lineInput}
              onChange={(e) => setLineInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  sendPtyInput(`${lineInput}\r`);
                  setLineInput("");
                }
              }}
              placeholder="输入命令或中文回复后按 Enter 发送至 PTY..."
              className="flex-1 bg-transparent text-xs font-mono outline-none"
              style={{ color: "var(--a2-text)" }}
            />
          </div>
        </>
      ) : (
        <div
          className="flex-1 flex flex-col items-center justify-center p-6 text-center text-xs gap-3"
          style={{ color: "var(--a2-text-muted)" }}
        >
          <Icon icon={Terminal} size={26} />
          <div>点击「新建 Shell」或在上方输入任意 CLI Agent 命令即可开启实时 PTY 终端。</div>
        </div>
      )}
    </div>
  );
};
