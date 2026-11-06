import React, { useEffect, useState } from "react";
import { X, SlidersHorizontal } from "lucide-react";
import { Icon } from "./Icon.js";
import type { SeatView } from "../transport/types.js";

export interface HarnessView {
  id: string;
  name: string;
  configured: boolean;
  status: "ok" | "missing" | "error";
  cliVersion?: string;
  adapterName?: string;
  adapterVersion?: string;
  checkedAt: string;
  installCommand?: string;
  error?: string;
}

interface SettingsDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  seats?: Record<string, SeatView>;
  onResetSeatMemory?: (seatId: string) => Promise<void>;
  token?: string;
}

export const SettingsDrawer: React.FC<SettingsDrawerProps> = ({
  isOpen,
  onClose,
  seats = {},
  onResetSeatMemory,
  token,
}) => {
  const [resettingSeatId, setResettingSeatId] = useState<string | null>(null);
  const [harnesses, setHarnesses] = useState<HarnessView[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const fetchHarnesses = async (forceRefresh = false) => {
    if (forceRefresh) {
      setIsSyncing(true);
    } else {
      setIsLoading(true);
    }
    setErrorMsg(null);

    try {
      const url = forceRefresh ? "/api/harnesses/refresh" : "/api/harnesses";
      const method = forceRefresh ? "POST" : "GET";
      const headers: Record<string, string> = {};
      if (token && token !== "auto") {
        headers["Authorization"] = `Bearer ${token}`;
      }

      const res = await fetch(url, { method, headers });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${res.statusText}`);
      }
      const data = await res.json();
      if (data.harnesses && Array.isArray(data.harnesses)) {
        setHarnesses(data.harnesses);
      }
    } catch (err: any) {
      setErrorMsg(err.message || "获取 Harness 版本失败");
    } finally {
      setIsLoading(false);
      setIsSyncing(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      fetchHarnesses(false);
    }
  }, [isOpen]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isOpen) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  const handleCopy = (id: string, text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end animate-fadeIn select-none">
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-black/20 backdrop-blur-[2px] transition-opacity"
        onClick={onClose}
      />

      {/* Drawer Panel */}
      <div className="relative w-full max-w-md bg-white border-l border-[#d8dbdf] shadow-2xl flex flex-col h-full z-10 animate-slideLeft">
        {/* Header */}
        <div className="p-4 border-b border-[#d8dbdf] flex items-center justify-between shrink-0 bg-[#f6f7f8]">
          <div className="flex items-center gap-2">
            <Icon icon={SlidersHorizontal} size={13} className="text-[#17191c]" />
            <h2 className="text-xs font-semibold uppercase tracking-wider text-[#17191c] font-mono">
              设置 · HARNESS
            </h2>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => fetchHarnesses(true)}
              disabled={isSyncing || isLoading}
              className="px-2.5 py-1 text-xs font-mono font-medium rounded-[3px] bg-white border border-[#17191c] text-[#17191c] hover:bg-[#eceef0] transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              title="立即重新探测各家 CLI 版本"
            >
              <span className={isSyncing ? "animate-spin inline-block" : ""}>↻</span>
              <span>{isSyncing ? "同步中…" : "同步版本"}</span>
            </button>

            <button
              onClick={onClose}
              className="p-1 rounded text-[#6b7280] hover:text-[#17191c] hover:bg-[#eceef0] transition-colors cursor-pointer text-sm"
              title="关闭 (Esc)"
            >
              <Icon icon={X} size={14} />
            </button>
          </div>
        </div>

        {/* Content Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {/* S2-12: Agent Memory Reset Section */}
          <div className="space-y-2 pb-3 border-b border-[#d8dbdf]">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold font-mono text-[#17191c] uppercase tracking-wide">
                Agent 记忆与上下文管理
              </span>
              <span className="text-[10px] font-mono text-[#6b7280]">
                独立会话重置
              </span>
            </div>
            <div className="space-y-1.5">
              {Object.values(seats).length === 0 ? (
                <div className="text-[11px] font-mono text-[#6b7280]">暂无活动席位</div>
              ) : (
                Object.values(seats).map((seat) => (
                  <div
                    key={seat.seatId}
                    className="flex items-center justify-between p-2 rounded-[4px] bg-[#fafafa] border border-[#d8dbdf] text-xs font-mono"
                  >
                    <div className="truncate max-w-[200px]">
                      <span className="font-medium text-[#17191c]">{seat.label || seat.seatId.split("/").pop()}</span>
                      <span className="text-[10px] text-[#6b7280] ml-1.5">({seat.harness})</span>
                    </div>
                    <button
                      type="button"
                      disabled={resettingSeatId === seat.seatId || seat.status === "working"}
                      onClick={async () => {
                        if (!onResetSeatMemory) return;
                        setResettingSeatId(seat.seatId);
                        try {
                          await onResetSeatMemory(seat.seatId);
                        } catch (err: any) {
                          alert(err.message || "重置失败");
                        } finally {
                          setResettingSeatId(null);
                        }
                      }}
                      className="px-2 py-0.5 rounded bg-white hover:bg-[#eceef0] border border-[#d8dbdf] text-[10.5px] text-[#43484f] hover:text-[#b91c1c] transition-colors cursor-pointer disabled:opacity-50"
                      title="重置底层 ACP / DSH 会话，清空模型上下文记忆"
                    >
                      {resettingSeatId === seat.seatId ? "重置中…" : "重置记忆"}
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
          {errorMsg && (
            <div className="p-3 rounded-[4px] bg-[#fef2f2] border border-[#fecaca] text-[#b91c1c] text-xs font-mono">
              {errorMsg}
            </div>
          )}

          {isLoading && harnesses.length === 0 ? (
            <div className="h-48 flex items-center justify-center text-xs text-[#6b7280] font-mono">
              正在检查 Harness 版本…
            </div>
          ) : (
            harnesses.map((h) => {
              const isOk = h.status === "ok";
              const isMissing = h.status === "missing";

              return (
                <div
                  key={h.id}
                  className="rounded-[6px] border border-[#d8dbdf] bg-[#fafafa] p-3.5 space-y-2 hover:border-[#b9bec4] transition-all shadow-2xs"
                >
                  {/* Title & Status */}
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="text-[13px] font-semibold text-[#17191c]">
                        {h.name}
                      </span>
                      <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-white border border-[#d8dbdf] text-[#6b7280]">
                        {h.id}
                      </span>
                    </div>

                    <span
                      className={`text-[10.5px] font-mono font-medium px-2 py-0.5 rounded flex items-center gap-1.5 ${
                        isOk
                          ? "bg-[#dcfce7] text-[#15803d] border border-[#bbf7d0]"
                          : isMissing
                          ? "bg-[#f2f3f4] text-[#71767d] border border-[#d8dbdf]"
                          : "bg-[#fee2e2] text-[#b91c1c] border border-[#fecaca]"
                      }`}
                    >
                      <span className="text-[8px]">{isOk ? "●" : isMissing ? "○" : "▲"}</span>
                      {isOk ? "正常" : isMissing ? "未安装" : "异常"}
                    </span>
                  </div>

                  {/* CLI Version / Detail */}
                  <div className="space-y-1">
                    <div className="text-xs font-mono text-[#43484f] flex items-center justify-between">
                      <span className="text-[#6b7280]">CLI:</span>
                      <span className="font-medium text-[#17191c]">
                        {h.cliVersion || (isMissing ? "未安装" : "未检测到版本")}
                      </span>
                    </div>

                    {h.adapterName && (
                      <div className="text-[11px] font-mono text-[#6b7280] flex items-center justify-between">
                        <span>适配器:</span>
                        <span className="truncate max-w-[220px]" title={h.adapterName}>
                          {h.adapterName.split("/").pop()} {h.adapterVersion || ""}
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Install guide if missing */}
                  {isMissing && h.installCommand && (
                    <div className="mt-2 pt-2 border-t border-[#d8dbdf] flex items-center justify-between gap-2">
                      <code className="text-[10px] font-mono text-[#43484f] bg-white px-2 py-1 rounded border border-[#d8dbdf] truncate flex-1">
                        {h.installCommand}
                      </code>
                      <button
                        onClick={() => handleCopy(h.id, h.installCommand!)}
                        className="px-2 py-1 text-[10px] font-mono rounded bg-white hover:bg-[#eceef0] border border-[#d8dbdf] text-[#17191c] shrink-0 cursor-pointer"
                        title="复制安装命令"
                      >
                        {copiedId === h.id ? "已复制!" : "复制"}
                      </button>
                    </div>
                  )}

                  {h.error && !isMissing && (
                    <div className="text-[10px] font-mono text-[#b91c1c] bg-[#fef2f2] p-1.5 rounded border border-[#fecaca] truncate">
                      {h.error}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* Footer info */}
        <div className="p-3 border-t border-[#d8dbdf] bg-[#f6f7f8] text-[10.5px] font-mono text-[#6b7280] flex items-center justify-between shrink-0">
          <span>旁路探测 · 10分钟缓存</span>
          <span>5 个 Harness</span>
        </div>
      </div>
    </div>
  );
};
