import React, { useEffect, useRef, useState } from "react";
import type { ChatMessage } from "../state/reduce.js";
import { useTypewriter } from "./useTypewriter.js";

interface ChatPanelProps {
  messages: ChatMessage[];
  subThreads?: Record<string, ChatMessage[]>;
  smoothTyping?: boolean;
  isSubmitting?: boolean;
  thinkingSeconds?: number;
  onSendMessage?: (text: string) => void;
}

export const ChatPanel: React.FC<ChatPanelProps> = ({
  messages,
  subThreads = {},
  smoothTyping = true,
  isSubmitting,
  thinkingSeconds,
  onSendMessage,
}) => {
  const [inputText, setInputText] = useState("");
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

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputText.trim() || isSubmitting) return;
    onSendMessage?.(inputText);
    setInputText("");
    userScrolledUpRef.current = false;
  };

  return (
    <section className="flex-1 flex flex-col h-full bg-[#0B0E14] relative overflow-hidden">
      {/* Header */}
      <div className="h-12 border-b border-[#1E2430] bg-[#12161F]/60 backdrop-blur px-6 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-3">
          <div className="w-2 h-2 rounded-full bg-[#3B82F6] shadow-[0_0_8px_rgba(59,130,246,0.6)]" />
          <h1 className="text-xs font-semibold uppercase tracking-wider text-[#E1E4EA]">
            Lead Console & Event Stream
          </h1>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-[10px] font-mono text-[#555F71]">
            主聊天仅由 Lead 发言 · 子任务证据隔离
          </span>
          <div className="text-[11px] font-mono text-[#555F71]">
            channel: <span className="text-[#10B981]">active</span>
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
          <div className="h-full flex items-center justify-center text-xs text-[#555F71] font-mono">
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

        {/* P0-3: Active Thinking Indicator */}
        {isSubmitting && (
          <div className="flex items-center gap-3 p-3.5 rounded-lg border border-[#3B82F6]/30 bg-[#12161F]/80 text-xs text-[#8D96A5] max-w-[72ch] shadow-[0_0_12px_rgba(59,130,246,0.08)]">
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-[#3B82F6] animate-pulse" />
              <span className="font-mono text-xs font-semibold text-[#93C5FD]">
                Agent 正在思考… {thinkingSeconds !== undefined ? thinkingSeconds.toFixed(1) + "s" : ""}
              </span>
            </div>
            <span className="text-[10px] text-[#555F71] font-mono ml-auto">
              (正在等待首个输出或派发决策)
            </span>
          </div>
        )}
      </div>

      {/* Input box */}
      <div className="p-4 border-t border-[#1E2430] bg-[#12161F]/40 shrink-0">
        <form onSubmit={handleSubmit} className="flex gap-2">
          <input
            type="text"
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            disabled={isSubmitting}
            placeholder={isSubmitting ? "Agent 正在执行任务中..." : "向主 Agent 提交指令或补充上下文..."}
            className={'flex-1 bg-[#181E29] border border-[#1E2430] rounded-lg px-4 py-2.5 text-xs text-[#E1E4EA] placeholder-[#555F71] focus:outline-none focus:border-[#3B82F6] transition-colors ' + (isSubmitting ? "opacity-60 cursor-not-allowed" : "")}
          />
          <button
            type="submit"
            disabled={isSubmitting || !inputText.trim()}
            className={'px-4 py-2.5 text-white text-xs font-medium rounded-lg transition-colors flex items-center gap-1.5 shrink-0 ' + (isSubmitting || !inputText.trim() ? "bg-[#1E2430] text-[#555F71] cursor-not-allowed border border-[#2A364F]" : "bg-[#3B82F6] hover:bg-[#2563EB] cursor-pointer")}
          >
            {isSubmitting ? (
              <>
                <span className="w-3 h-3 rounded-full border-2 border-white/20 border-t-white animate-spin" />
                思考中…
              </>
            ) : (
              "发送"
            )}
          </button>
        </form>
      </div>
    </section>
  );
};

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

  // P0-2: User Bubble (Right-aligned, neutral/distinct styling)
  if (msg.sender === "You" || msg.channel === "user") {
    return (
      <div className="flex justify-end">
        <div className="rounded-2xl rounded-tr-sm px-4 py-2.5 bg-[#1E293B] border border-[#334155] text-xs text-white leading-relaxed max-w-[72ch] shadow-sm">
          <div className="flex items-center justify-between gap-3 mb-1">
            <span className="font-mono text-[10px] text-[#93C5FD] font-bold">
              You
            </span>
            <span className="font-mono text-[9px] text-[#64748B] tabular-nums">
              {msg.timestamp}
            </span>
          </div>
          <div className="whitespace-pre-wrap text-[13px]">{msg.text}</div>
        </div>
      </div>
    );
  }

  // F2-3: Delegation placeholder card in main chat
  if (msg.delegation) {
    const isDone = msg.delegation.status === "done";
    const isFailed = msg.delegation.status === "failed";
    const isRunning = msg.delegation.status === "running";
    const subThread = subThreads?.[msg.delegation.taskId] || [];

    return (
      <div className="rounded-xl border border-[#2A364F] bg-[#12161F]/90 p-4 text-xs max-w-[72ch] shadow-md transition-all hover:border-[#3B82F6]/50">
        <div className="flex items-center justify-between gap-2 mb-2">
          <div className="flex items-center gap-2">
            <span className="text-base">{isRunning ? "⚙️" : isDone ? "✅" : "⚠️"}</span>
            <span className="font-semibold text-xs text-[#E1E4EA]">
              已派活给 <span className="font-mono text-[#93C5FD]">{msg.delegation.toSeatId.split("/").pop()}</span>
            </span>
          </div>
          <span
            className={'text-[10px] font-mono px-2 py-0.5 rounded font-medium tracking-wide flex items-center gap-1.5 ' + (
              isRunning
                ? "bg-[#F59E0B]/20 text-[#F59E0B] border border-[#F59E0B]/40"
                : isDone
                ? "bg-[#10B981]/20 text-[#10B981] border border-[#10B981]/40"
                : "bg-[#EF4444]/20 text-[#EF4444] border border-[#EF4444]/40"
            )}
          >
            {isRunning && <span className="w-1.5 h-1.5 rounded-full bg-[#F59E0B] animate-ping" />}
            {isRunning ? "运行中" : isDone ? "已交付 · 待主 Agent 复核" : "执行失败"}
          </span>
        </div>

        {msg.delegation.summary && (
          <p className="text-[#8D96A5] text-[11px] mb-2 leading-relaxed bg-[#0B0E14]/40 p-2 rounded border border-[#1E2430]">
            {msg.delegation.summary}
          </p>
        )}

        {/* F2-3: Expandable sub-thread preview */}
        <div className="mt-2 pt-2 border-t border-[#1E2430] flex items-center justify-between">
          <button
            onClick={() => setSubThreadOpen(!subThreadOpen)}
            className="text-[11px] font-mono text-[#93C5FD] hover:text-white transition-colors flex items-center gap-1 cursor-pointer"
          >
            <span>{subThreadOpen ? "▼ 收起子任务执行细节" : "▶ 查看子任务执行细节"}</span>
            <span className="text-[10px] text-[#555F71]">({subThread.length} 条记录)</span>
          </button>
          <span className="text-[10px] font-mono text-[#555F71]">{msg.timestamp}</span>
        </div>

        {subThreadOpen && (
          <div className="mt-3 p-3 rounded-lg bg-[#0B0E14] border border-[#1E2430] space-y-2.5 max-h-80 overflow-y-auto">
            {subThread.length === 0 ? (
              <div className="text-[10px] text-[#555F71] font-mono text-center py-2">
                等待子任务输出...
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
      <div className="rounded-lg border border-[#1E2430] bg-[#12161F]/40 text-xs overflow-hidden max-w-[72ch]">
        <button
          onClick={() => setThoughtOpen(!thoughtOpen)}
          className="w-full px-3 py-2 text-left flex items-center justify-between text-[#8D96A5] hover:text-[#E1E4EA] transition-colors cursor-pointer"
        >
          <span className="flex items-center gap-2 font-mono text-[11px]">
            <span className="text-[#F59E0B]">🧠</span> Agent 思考过程
          </span>
          <span className="text-[10px] font-mono text-[#555F71]">
            {thoughtOpen ? "收起" : "展开"}
          </span>
        </button>
        {thoughtOpen && (
          <div className="px-3 pb-3 pt-1 text-[11px] font-mono text-[#8D96A5] whitespace-pre-wrap border-t border-[#1E2430]/60 bg-[#0B0E14]/30">
            {msg.text}
          </div>
        )}
      </div>
    );
  }

  if (msg.toolCall) {
    const isOk = msg.toolCall.ok !== false;
    return (
      <div className="rounded-lg border border-[#1E2430] bg-[#181E29] text-xs overflow-hidden max-w-[72ch]">
        <div
          onClick={() => setToolOpen(!toolOpen)}
          className="px-3 py-2 flex items-center justify-between cursor-pointer hover:bg-[#1E2430]/40 transition-colors"
        >
          <div className="flex items-center gap-2">
            <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-[#2A364F] text-[#93C5FD]">
              TOOL
            </span>
            <span className="font-mono text-xs text-[#E1E4EA]">
              {msg.toolCall.name}
            </span>
          </div>
          <div className="flex items-center gap-2">
            {msg.toolCall.ok !== undefined && (
              <span
                className={'text-[10px] font-mono px-1.5 py-0.5 rounded ' + (isOk ? "bg-[#10B981]/10 text-[#10B981] border border-[#10B981]/30" : "bg-[#EF4444]/10 text-[#EF4444] border border-[#EF4444]/30")}
              >
                {isOk ? "SUCCESS" : "FAILED"}
              </span>
            )}
            <span className="text-[10px] text-[#555F71] font-mono">
              {toolOpen ? "▲" : "▼"}
            </span>
          </div>
        </div>

        {toolOpen && (
          <div className="p-3 text-[11px] font-mono space-y-2 border-t border-[#1E2430] bg-[#0B0E14]/40">
            <div>
              <span className="text-[#555F71]">Input:</span>
              <pre className="text-[#8D96A5] mt-1 overflow-x-auto">
                {JSON.stringify(msg.toolCall.input, null, 2)}
              </pre>
            </div>
            {msg.toolCall.output !== undefined && (
              <div>
                <span className="text-[#555F71]">Output:</span>
                <pre
                  className={'mt-1 overflow-x-auto ' + (isOk ? "text-[#E1E4EA]" : "text-[#EF4444]")}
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
      <div className="rounded-lg p-3.5 bg-[#181E29] border border-[#F59E0B]/30 text-xs max-w-[72ch]">
        <div className="flex items-center justify-between gap-2 mb-1.5">
          <span className="font-mono text-[10px] text-[#F59E0B] font-bold uppercase flex items-center gap-1.5">
            <span>⚠️</span> 审批请求 ({msg.approval.approvalId})
          </span>
          <span className="font-mono text-[10px] text-[#555F71] tabular-nums">
            {msg.timestamp}
          </span>
        </div>
        <div className="text-xs font-semibold text-[#E1E4EA] mb-1">
          {msg.approval.title}
        </div>
        <div className="text-[11px] font-mono text-[#8D96A5]">
          {msg.approval.detail}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3 max-w-[72ch]">
      {msg.text && (
        <div className="rounded-lg p-3.5 bg-[#181E29] border border-[#1E2430] text-xs text-[#E1E4EA] leading-relaxed">
          <div className="flex items-center justify-between gap-2 mb-1.5">
            <span className="font-mono text-[10px] text-[#8D96A5] uppercase font-bold">
              {msg.sender}
            </span>
            <span className="font-mono text-[10px] text-[#555F71] tabular-nums">
              {msg.timestamp}
            </span>
          </div>
          <div className="whitespace-pre-wrap">
            {displayedText}
            {isTyping && (
              <span className="inline-block w-1.5 h-3.5 bg-[#3B82F6] ml-1 align-middle animate-pulse" />
            )}
          </div>
        </div>
      )}

      {/* P2-1: Report structured card */}
      {msg.report && (
        <div className="rounded-xl border border-[#10B981]/40 bg-[#12161F] p-4 text-xs shadow-[0_0_16px_rgba(16,185,129,0.08)]">
          <div className="flex items-center justify-between gap-2 mb-3">
            <div className="flex items-center gap-2">
              <span className="text-base">📋</span>
              <span className="font-semibold text-xs uppercase tracking-wider text-[#10B981]">
                Agent 交付成果回报
              </span>
            </div>
            <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-[#10B981]/20 text-[#10B981] border border-[#10B981]/40 font-bold uppercase">
              {msg.report.status}
            </span>
          </div>
          <p className="text-[#E1E4EA] text-xs mb-3 leading-relaxed">
            {msg.report.summary}
          </p>

          {msg.report.evidence && msg.report.evidence.length > 0 && (
            <div className="mb-2">
              <span className="text-[10px] font-mono uppercase text-[#8D96A5] block mb-1">
                执行依据
              </span>
              <ul className="list-disc list-inside space-y-0.5 font-mono text-[11px] text-[#8D96A5]">
                {msg.report.evidence.map((ev, i) => (
                  <li key={i}>{ev}</li>
                ))}
              </ul>
            </div>
          )}

          {msg.report.artifacts && msg.report.artifacts.length > 0 && (
            <div>
              <span className="text-[10px] font-mono uppercase text-[#8D96A5] block mb-1">
                交付产物
              </span>
              <div className="flex flex-wrap gap-2">
                {msg.report.artifacts.map((art, i) => (
                  <span
                    key={i}
                    className="px-2 py-1 rounded bg-[#181E29] border border-[#1E2430] font-mono text-[10px] text-[#93C5FD]"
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
