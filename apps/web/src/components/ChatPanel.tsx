import React, { useEffect, useRef, useState } from "react";
import { X, Paperclip, Settings, CheckCircle2, TriangleAlert, ChevronUp, ChevronDown, Loader2 } from "lucide-react";
import { Icon } from "./Icon.js";
import type { Attachment } from "@orbit/protocol";
import type { ChatMessage } from "../state/reduce.js";
import { useTypewriter } from "./useTypewriter.js";

interface ChatPanelProps {
  messages: ChatMessage[];
  subThreads?: Record<string, ChatMessage[]>;
  smoothTyping?: boolean;
  isSubmitting?: boolean;
  thinkingSeconds?: number;
  currentSessionId?: string;
  onSendMessage?: (text: string, attachments?: string[]) => void;
}

export const ChatPanel: React.FC<ChatPanelProps> = ({
  messages,
  subThreads = {},
  smoothTyping = true,
  isSubmitting,
  thinkingSeconds,
  currentSessionId,
  onSendMessage,
}) => {
  const [inputText, setInputText] = useState("");
  const [pendingAttachments, setPendingAttachments] = useState<Attachment[]>([]);
  const [isUploading, setIsUploading] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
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
  }, [messages, isSubmitting, thinkingSeconds]);

  const handleFileUpload = async (files: FileList | File[]) => {
    if (!files || files.length === 0) return;
    setIsUploading(true);

    for (const file of Array.from(files)) {
      // 20MB single file check
      if (file.size > 20 * 1024 * 1024) {
        alert(`文件 "${file.name}" 超过 20MB 上限`);
        continue;
      }
      // Max 4 images check
      const currentImages = pendingAttachments.filter((a) => a.kind === "image").length;
      if (file.type.startsWith("image/") && currentImages >= 4) {
        alert("单条消息最多附加 4 张图片");
        continue;
      }

      try {
        const formData = new FormData();
        formData.append("file", file);

        const sessQuery = currentSessionId ? `?session=${encodeURIComponent(currentSessionId)}` : "";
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
        alert(`上传失败: ${err.message}`);
      }
    }
    setIsUploading(false);
  };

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
      handleFileUpload(files);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
    if (e.dataTransfer?.files) {
      handleFileUpload(e.dataTransfer.files);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if ((!inputText.trim() && pendingAttachments.length === 0) || isSubmitting) return;
    onSendMessage?.(inputText, pendingAttachments.map((a) => a.id));
    setInputText("");
    setPendingAttachments([]);
    userScrolledUpRef.current = false;
  };

  return (
    <section
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragOver(true);
      }}
      onDragLeave={() => setIsDragOver(false)}
      onDrop={handleDrop}
      className={`flex-1 flex flex-col h-full bg-[#fcfcfd] swarm-stage-bg relative overflow-hidden select-text ${
        isDragOver ? "ring-2 ring-inset ring-[#0e7569]" : ""
      }`}
    >
      {/* Header */}
      <div className="h-12 border-b border-[#d8dbdf] bg-white/90 backdrop-blur px-6 flex items-center justify-between shrink-0 select-none z-10">
        <div className="flex items-center gap-2.5">
          <span className="w-2 h-2 rounded-full bg-[#15803d]" />
          <h1 className="text-xs font-semibold uppercase tracking-wider text-[#17191c] font-mono">
            02 CONSOLE · LEAD STREAM
          </h1>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-[10px] font-mono text-[#6b7280]">
            主聊天仅由 Lead 发言 · 子任务证据隔离
          </span>
          <div className="text-[11px] font-mono text-[#6b7280]">
            channel: <span className="text-[#15803d] font-semibold">active</span>
          </div>
        </div>
      </div>

      {/* Message stream */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto p-6 space-y-4"
      >
        {messages.length === 0 && !isSubmitting ? (
          <div className="h-full flex items-center justify-center text-xs text-[#6b7280] font-mono">
            等待主 Agent 会话就绪...
          </div>
        ) : (
          messages.map((msg) => (
            <MessageBubble
              key={msg.id}
              msg={msg}
              subThreads={subThreads}
              smoothTyping={smoothTyping}
            />
          ))
        )}

        {/* Active Thinking Indicator */}
        {isSubmitting && (
          <div className="flex items-center gap-3 p-3.5 rounded-[6px] border border-[#b9bec4] bg-white text-xs text-[#43484f] max-w-[72ch] shadow-sm">
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-[#b45309] animate-pulse" />
              <span className="font-mono text-xs font-semibold text-[#b45309]">
                Agent 正在思考… {thinkingSeconds !== undefined ? thinkingSeconds.toFixed(1) + "s" : ""}
              </span>
            </div>
            <span className="text-[10px] text-[#6b7280] font-mono ml-auto">
              (正在等待首个输出或派发决策)
            </span>
          </div>
        )}
      </div>

      {/* Input box */}
      <div className="p-4 border-t border-[#d8dbdf] bg-white shrink-0 z-10">
        {/* Pending attachment chips */}
        {pendingAttachments.length > 0 && (
          <div className="flex flex-wrap gap-2 mb-2.5">
            {pendingAttachments.map((att) => (
              <div
                key={att.id}
                className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-[#f6f7f8] border border-[#d8dbdf] text-xs font-mono text-[#17191c]"
              >
                <span>{att.kind === "image" ? "🖼️" : "📄"}</span>
                <span className="truncate max-w-[160px]">{att.name}</span>
                <button
                  type="button"
                  onClick={() => setPendingAttachments((prev) => prev.filter((a) => a.id !== att.id))}
                  className="text-[#b91c1c] hover:text-[#dc2626] ml-1 cursor-pointer font-bold"
                  title="移除此附件"
                >
                  <Icon icon={X} size={12} />
                </button>
              </div>
            ))}
          </div>
        )}

        <form onSubmit={handleSubmit} className="flex gap-2 items-center">
          {/* File Picker Button 📎 */}
          <input
            type="file"
            ref={fileInputRef}
            multiple
            onChange={(e) => e.target.files && handleFileUpload(e.target.files)}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={isSubmitting || isUploading}
            className="p-2 rounded-[4px] bg-[#f2f3f4] hover:bg-[#e2e4e7] border border-[#d8dbdf] text-[#43484f] hover:text-[#17191c] transition-colors cursor-pointer text-sm disabled:opacity-50"
            title="添加附件或图片 (支持粘贴和拖拽)"
          >
            <Icon icon={Paperclip} size={15} />
          </button>

          <input
            id="composer-input"
            type="text"
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            onPaste={handlePaste}
            disabled={isSubmitting}
            placeholder={
              isSubmitting
                ? "Agent 正在执行任务中..."
                : "向主 Agent 提交指令（支持拖入图片/文档或粘贴截图）..."
            }
            className={
              'flex-1 bg-[#f2f3f4] border border-[#d8dbdf] rounded-[4px] px-4 py-2 text-xs text-[#17191c] placeholder-[#6b7280] focus:outline-none focus:border-[#17191c] focus:bg-white transition-colors ' +
              (isSubmitting ? "opacity-60 cursor-not-allowed" : "")
            }
          />

          <button
            type="submit"
            disabled={isSubmitting || (!inputText.trim() && pendingAttachments.length === 0)}
            className={
              'px-4 py-2 text-[#f4f5f6] text-xs font-medium font-mono uppercase tracking-wider rounded-[3px] transition-colors flex items-center gap-1.5 shrink-0 ' +
              (isSubmitting || (!inputText.trim() && pendingAttachments.length === 0)
                ? "bg-[#d8dbdf] text-[#71767d] cursor-not-allowed border border-[#d8dbdf]"
                : "bg-[#17191c] hover:bg-[#2a2e33] cursor-pointer")
            }
          >
            {isSubmitting ? (
              <>
                <span className="w-3 h-3 rounded-full border-2 border-white/20 border-t-white animate-spin" />
                思考中…
              </>
            ) : isUploading ? (
              "上传中…"
            ) : (
              "发送"
            )}
          </button>
        </form>
      </div>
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
              className="block rounded-[4px] overflow-hidden border border-[#d8dbdf] bg-black/5 hover:opacity-90 transition-opacity"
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
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded border text-xs font-mono transition-colors ${
                isUser
                  ? "bg-white/10 hover:bg-white/20 border-white/20 text-white"
                  : "bg-[#f6f7f8] hover:bg-[#eceef0] border-[#d8dbdf] text-[#17191c]"
              }`}
            >
              <span>📄</span>
              <span className="truncate max-w-[160px]">{file.name}</span>
              <span className={`text-[10px] ${isUser ? "text-white/60" : "text-[#6b7280]"}`}>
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
  "mesh.delegate": "委派子任务",
  "mesh.status": "查询子任务状态",
  "mesh.cancel": "取消子任务",
};

function formatToolName(name: string): string {
  return TOOL_NAME_MAP[name] || name;
}

function extractToolSummary(input: unknown): string {
  if (!input) return "";
  if (typeof input === "string") {
    return input.trim().slice(0, 65);
  }
  if (typeof input === "object") {
    const obj = input as Record<string, any>;
    if (obj.command) return String(obj.command).trim().slice(0, 65);
    if (obj.goal) return String(obj.goal).trim().slice(0, 65);
    if (obj.path || obj.file_path) return String(obj.path || obj.file_path).trim().slice(0, 65);
    const keys = Object.keys(obj);
    if (keys.length === 0) return "";
    const firstVal = obj[keys[0]!];
    if (typeof firstVal === "string") return firstVal.trim().slice(0, 65);
    return JSON.stringify(obj).slice(0, 65);
  }
  return String(input).slice(0, 65);
}


const MessageBubble: React.FC<{
  msg: ChatMessage;
  subThreads?: Record<string, ChatMessage[]>;
  smoothTyping?: boolean;
  isSubThread?: boolean;
}> = ({ msg, subThreads, smoothTyping, isSubThread }) => {
  const [thoughtOpen, setThoughtOpen] = useState(false);
  const [toolOpen, setToolOpen] = useState(false);
  const [subThreadOpen, setSubThreadOpen] = useState(false);

  // F2-6: Typewriter smooth text rendering on assistant messages
  const isAssistant = msg.channel === "assistant" && !isSubThread;
  const { displayedText, isTyping } = useTypewriter(msg.text || "", {
    enabled: isAssistant && (smoothTyping ?? true),
  });

  // F4-#4: User Bubble (SwarmDeck signature deep moss green, softer than pure black)
  if (msg.sender === "You" || msg.channel === "user") {
    return (
      <div className="flex justify-end">
        <div className="rounded-2xl rounded-tr-sm px-4 py-2.5 bg-[#2f3a34] text-[#f3f5f2] leading-relaxed max-w-[72ch] shadow-sm border border-[#3e4c44]/40">
          <div className="flex items-center justify-between gap-3 mb-1">
            <span className="font-mono text-[10px] text-[#86efac] font-bold">
              You
            </span>
            <span className="font-mono text-[9px] text-[#cbd5e1] tabular-nums">
              {msg.timestamp}
            </span>
          </div>
          {msg.text ? <div className="whitespace-pre-wrap text-[13px] text-[#f3f5f2]">{msg.text}</div> : null}
          <AttachmentRenderer attachments={msg.attachments} isUser={true} />
        </div>
      </div>
    );
  }

  // Delegation card
  if (msg.delegation) {
    const isDone = msg.delegation.status === "done";
    const isFailed = msg.delegation.status === "failed";
    const isRunning = msg.delegation.status === "running";
    const subThread = subThreads?.[msg.delegation.taskId] || [];

    return (
      <div className="rounded-[6px] border border-[#b9bec4] bg-white p-4 text-xs max-w-[72ch] shadow-sm transition-all hover:border-[#17191c]">
        <div className="flex items-center justify-between gap-2 mb-2">
          <div className="flex items-center gap-2">
            <span className="text-base">{isRunning ? <Icon icon={Loader2} size={15} className="animate-spin" /> : isDone ? <Icon icon={CheckCircle2} size={15} className="text-[#15803d]" /> : <Icon icon={TriangleAlert} size={15} className="text-[#b45309]" />}</span>
            <span className="font-semibold text-xs text-[#17191c]">
              已派活给 <span className="font-mono text-[#0e7569]">{msg.delegation.toSeatId.split("/").pop()}</span>
            </span>
          </div>
          <span
            className={'text-[10px] font-mono px-2 py-0.5 rounded font-medium tracking-wide flex items-center gap-1.5 ' + (
              isRunning
                ? "bg-[#fef3c7] text-[#b45309] border border-[#fde68a]"
                : isDone
                ? "bg-[#dcfce7] text-[#15803d] border border-[#bbf7d0]"
                : "bg-[#fee2e2] text-[#b91c1c] border border-[#fecaca]"
            )}
          >
            {isRunning && <span className="w-1.5 h-1.5 rounded-full bg-[#b45309] animate-ping" />}
            {isRunning ? "运行中" : isDone ? "已交付 · 待主 Agent 复核" : "执行失败"}
          </span>
        </div>

        {msg.delegation.summary && (
          <p className="text-[#43484f] text-[11px] mb-2 leading-relaxed bg-[#f6f7f8] p-2 rounded border border-[#d8dbdf]">
            {msg.delegation.summary}
          </p>
        )}

        <div className="mt-2 pt-2 border-t border-[#d8dbdf] flex items-center justify-between">
          <button
            onClick={() => setSubThreadOpen(!subThreadOpen)}
            className="text-[11px] font-mono text-[#0e7569] hover:text-[#0a5a51] font-medium transition-colors flex items-center gap-1 cursor-pointer"
          >
            <span>{subThreadOpen ? "▼ 收起子任务执行细节" : "▶ 查看子任务执行细节"}</span>
            <span className="text-[10px] text-[#6b7280]">({subThread.length > 0 ? `${subThread.length} 条记录` : "无输出"})</span>
          </button>
          <span className="text-[10px] font-mono text-[#6b7280]">{msg.timestamp}</span>
        </div>

        {subThreadOpen && (
          <div className="mt-3 p-3 rounded-[4px] bg-[#f6f7f8] border border-[#d8dbdf] space-y-2.5 max-h-80 overflow-y-auto">
            {subThread.length === 0 ? (
              <div className="text-[10px] text-[#6b7280] font-mono text-center py-2">
                暂无子任务独立输出记录
              </div>
            ) : (
              subThread.map((sm) => <MessageBubble key={sm.id} msg={sm} isSubThread={true} />)
            )}
          </div>
        )}
      </div>
    );
  }

  if (msg.channel === "thought") {
    return (
      <div className="rounded-[6px] border border-[#d8dbdf] bg-[#f6f7f8] text-xs overflow-hidden max-w-[72ch]">
        <button
          onClick={() => setThoughtOpen(!thoughtOpen)}
          className="w-full px-3 py-2 text-left flex items-center justify-between text-[#43484f] hover:text-[#17191c] transition-colors cursor-pointer"
        >
          <span className="flex items-center gap-2 font-mono text-[11px]">
            <span className="text-[#b45309]">🧠</span> Agent 思考过程
          </span>
          <span className="text-[10px] font-mono text-[#6b7280]">
            {thoughtOpen ? "收起" : "展开"}
          </span>
        </button>
        {thoughtOpen && (
          <div className="px-3 pb-3 pt-1 text-[11px] font-mono text-[#43484f] whitespace-pre-wrap border-t border-[#d8dbdf] bg-white">
            {msg.text}
          </div>
        )}
      </div>
    );
  }

  // F4-#2 & F4-#3: Tool Call Card (Collapsed single-line chip with translated name, command summary & clean input display)
  if (msg.toolCall) {
    const isOk = msg.toolCall.ok !== false;
    const displayName = formatToolName(msg.toolCall.name);
    const summary = extractToolSummary(msg.toolCall.input);
    const hasInput =
      msg.toolCall.input !== undefined &&
      msg.toolCall.input !== null &&
      (typeof msg.toolCall.input !== "object" || Object.keys(msg.toolCall.input as object).length > 0) &&
      msg.toolCall.input !== "";

    return (
      <div className="rounded-[6px] border border-[#d8dbdf] bg-[#f6f7f8] text-xs overflow-hidden max-w-[72ch] transition-all hover:border-[#b9bec4]">
        <div
          onClick={() => setToolOpen(!toolOpen)}
          className="px-3 py-1.5 flex items-center justify-between cursor-pointer hover:bg-[#eceef0] transition-colors gap-2"
        >
          <div className="flex items-center gap-2 truncate flex-1 min-w-0">
            <span className="text-[9.5px] font-mono uppercase px-1.5 py-0.2 rounded bg-[#eceef0] border border-[#b9bec4] text-[#43484f] shrink-0 font-medium">
              TOOL
            </span>
            <span className="font-mono text-xs text-[#17191c] font-medium shrink-0">
              {displayName}
            </span>
            {summary && (
              <span
                className="text-[11px] font-mono text-[#6b7280] truncate"
                title={typeof msg.toolCall.input === "string" ? msg.toolCall.input : JSON.stringify(msg.toolCall.input)}
              >
                · {summary}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {msg.toolCall.ok !== undefined && (
              <span
                className={'text-[9.5px] font-mono px-1.5 py-0.2 rounded ' + (isOk ? "bg-[#dcfce7] text-[#15803d] border border-[#86efac]" : "bg-[#fee2e2] text-[#b91c1c] border border-[#fca5a5]")}
              >
                {isOk ? "SUCCESS" : "FAILED"}
              </span>
            )}
            <span className="text-[10px] text-[#6b7280] font-mono">
              {toolOpen ? <Icon icon={ChevronUp} size={11} /> : <Icon icon={ChevronDown} size={11} />}
            </span>
          </div>
        </div>

        {toolOpen && (
          <div className="p-3 text-[11px] font-mono space-y-2 border-t border-[#d8dbdf] bg-white">
            <div>
              <span className="text-[#6b7280]">入参 (Input):</span>
              {hasInput ? (
                <pre className="text-[#43484f] mt-1 overflow-x-auto bg-[#f6f7f8] p-2 rounded border border-[#d8dbdf]">
                  {typeof msg.toolCall.input === "string"
                    ? msg.toolCall.input
                    : JSON.stringify(msg.toolCall.input, null, 2)}
                </pre>
              ) : (
                <span className="text-[#8a909a] italic ml-1.5">无参数</span>
              )}
            </div>
            {msg.toolCall.output !== undefined && (
              <div>
                <span className="text-[#6b7280]">输出 (Output):</span>
                <pre
                  className={'mt-1 overflow-x-auto p-2 rounded border ' + (isOk ? "text-[#17191c] bg-[#f6f7f8] border-[#d8dbdf]" : "text-[#b91c1c] bg-[#fef2f2] border-[#fecaca]")}
                >
                  {typeof msg.toolCall.output === "string"
                    ? msg.toolCall.output
                    : JSON.stringify(msg.toolCall.output, null, 2)}
                </pre>
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  if (msg.approval) {
    return (
      <div className="rounded-[6px] p-3.5 bg-[#fffbeb] border border-[#fde68a] text-xs max-w-[72ch] shadow-sm">
        <div className="flex items-center justify-between gap-2 mb-1.5">
          <span className="font-mono text-[10px] text-[#b45309] font-bold uppercase flex items-center gap-1.5">
            <Icon icon={TriangleAlert} size={12} /> 审批请求 ({msg.approval.approvalId})
          </span>
          <span className="font-mono text-[10px] text-[#6b7280] tabular-nums">
            {msg.timestamp}
          </span>
        </div>
        <div className="text-xs font-semibold text-[#17191c] mb-1">
          {msg.approval.title}
        </div>
        <div className="text-[11px] font-mono text-[#43484f]">
          {msg.approval.detail}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3 max-w-[72ch]">
      {msg.text && (
        <div className="rounded-[6px] p-4 bg-white border border-[#d8dbdf] text-xs text-[#17191c] leading-relaxed shadow-sm">
          <div className="flex items-center justify-between gap-2 mb-1.5">
            <span className="font-mono text-[10.5px] text-[#43484f] uppercase font-bold">
              {msg.sender}
            </span>
            <span className="font-mono text-[9.5px] text-[#6b7280] tabular-nums">
              {msg.timestamp}
            </span>
          </div>
          <div className="whitespace-pre-wrap text-[13px]">
            {displayedText}
            {isTyping && (
              <span className="inline-block w-1.5 h-3.5 bg-[#0e7569] ml-1 align-middle animate-pulse" />
            )}
          </div>
          <AttachmentRenderer attachments={msg.attachments} isUser={false} />
        </div>
      )}

      {/* P2-1: Report structured card */}
      {msg.report && (
        <div className="rounded-[6px] border border-[#86efac] bg-[#f0fdf4] p-4 text-xs shadow-sm text-[#14532d]">
          <div className="flex items-center justify-between gap-2 mb-3">
            <div className="flex items-center gap-2">
              <span className="text-base">📋</span>
              <span className="font-semibold text-xs uppercase tracking-wider text-[#15803d] font-mono">
                Agent 交付成果回报
              </span>
            </div>
            <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-[#dcfce7] text-[#15803d] border border-[#86efac] font-bold uppercase">
              {msg.report.status}
            </span>
          </div>
          <p className="text-[#14532d] text-xs mb-3 leading-relaxed">
            {msg.report.summary}
          </p>

          {msg.report.evidence && msg.report.evidence.length > 0 && (
            <div className="mb-2">
              <span className="text-[10px] font-mono uppercase text-[#166534] block mb-1 font-semibold">
                执行依据
              </span>
              <ul className="list-disc list-inside space-y-0.5 font-mono text-[11px] text-[#166534]">
                {msg.report.evidence.map((ev: string, i: number) => (
                  <li key={i}>{ev}</li>
                ))}
              </ul>
            </div>
          )}

          {msg.report.artifacts && msg.report.artifacts.length > 0 && (
            <div>
              <span className="text-[10px] font-mono uppercase text-[#166534] block mb-1 font-semibold">
                交付产物
              </span>
              <div className="flex flex-wrap gap-2">
                {msg.report.artifacts.map((art: { path: string; kind: string }, i: number) => (
                  <span
                    key={i}
                    className="px-2 py-1 rounded bg-white border border-[#86efac] font-mono text-[10px] text-[#0e7569]"
                  >
                    📄 {art.path} ({art.kind})
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
