import React, { useState } from "react";
import type { SeatView } from "../transport/types.js";

interface HarnessRailProps {
  seats: Record<string, SeatView>;
  onAddSeat?: (seat: {
    seatId: string;
    harness: string;
    cwd: string;
    role: "lead" | "worker";
    label?: string;
  }) => Promise<void>;
  onSetRole?: (seatId: string, role: "lead" | "worker") => Promise<void>;
  onRemoveSeat?: (seatId: string) => Promise<void>;
  availableHarnesses?: string[];
}

const HARNESS_CONFIG: Record<
  string,
  { label: string; color: string; badgeBg: string }
> = {
  "claude-code": {
    label: "Claude Code",
    color: "var(--harness-claude, #F59E0B)",
    badgeBg: "rgba(245, 158, 11, 0.12)",
  },
  codex: {
    label: "Codex",
    color: "var(--harness-codex, #10B981)",
    badgeBg: "rgba(16, 185, 129, 0.12)",
  },
  hermes: {
    label: "Hermes",
    color: "var(--harness-hermes, #EAB308)",
    badgeBg: "rgba(234, 179, 8, 0.12)",
  },
  dsh: {
    label: "DSH",
    color: "var(--harness-dsh, #3B82F6)",
    badgeBg: "rgba(59, 130, 246, 0.12)",
  },
  openclaw: {
    label: "OpenClaw",
    color: "var(--harness-openclaw, #F97316)",
    badgeBg: "rgba(249, 115, 22, 0.12)",
  },
  opencode: {
    label: "OpenCode",
    color: "var(--harness-opencode, #A855F7)",
    badgeBg: "rgba(168, 85, 247, 0.12)",
  },
};

export const HarnessRail: React.FC<HarnessRailProps> = ({
  seats,
  onAddSeat,
  onSetRole,
  onRemoveSeat,
  availableHarnesses = ["claude-code", "dsh"],
}) => {
  const seatList = Object.values(seats);
  const [showAddForm, setShowAddForm] = useState(false);
  const [activeMenuSeatId, setActiveMenuSeatId] = useState<string | null>(null);

  // Form states
  const [newHarness, setNewHarness] = useState(availableHarnesses[0] || "dsh");
  const [newSeatId, setNewSeatId] = useState("");
  const [newLabel, setNewLabel] = useState("");
  const [newRole, setNewRole] = useState<"lead" | "worker">("worker");
  const [formError, setFormError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleOpenAddForm = () => {
    setShowAddForm(!showAddForm);
    setFormError("");
    const defaultHarness = availableHarnesses[0] || "dsh";
    setNewHarness(defaultHarness);
    setNewSeatId(`agent://${defaultHarness}/worker-${Date.now().toString().slice(-3)}`);
  };

  const handleHarnessChange = (h: string) => {
    setNewHarness(h);
    setNewSeatId(`agent://${h}/worker-${Date.now().toString().slice(-3)}`);
  };

  const handleAddSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSeatId.trim()) {
      setFormError("Seat ID 不能为空");
      return;
    }
    setIsSubmitting(true);
    setFormError("");
    try {
      await onAddSeat?.({
        seatId: newSeatId.trim(),
        harness: newHarness,
        cwd: typeof window !== "undefined" ? window.location.pathname : "/workspace",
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
    <aside className="w-full md:w-[280px] shrink-0 border-r border-[#1E2430] bg-[#12161F] flex flex-col h-full overflow-y-auto">
      {/* Header */}
      <div className="p-4 border-b border-[#1E2430] flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2">
          <div className="w-2.5 h-2.5 rounded-full bg-[#10B981] shadow-[0_0_8px_rgba(16,185,129,0.6)]" />
          <h2 className="text-xs font-semibold uppercase tracking-wider text-[#8D96A5]">
            Seats & Harnesses
          </h2>
        </div>
        <button
          onClick={handleOpenAddForm}
          className="text-[11px] font-mono px-2 py-0.5 rounded bg-[#181E29] hover:bg-[#252D3D] text-[#93C5FD] border border-[#2A364F] transition-colors cursor-pointer"
        >
          {showAddForm ? "取消" : "+ 添加 Agent"}
        </button>
      </div>

      {/* Inline Add Seat Form (P1-1) */}
      {showAddForm && (
        <form onSubmit={handleAddSubmit} className="p-3 bg-[#181E29] border-b border-[#1E2430] text-xs space-y-2.5">
          <div className="font-semibold text-[#E1E4EA] text-[11px] flex items-center justify-between">
            <span>新增 Agent 座位</span>
            <span className="text-[10px] text-[#555F71]">热拔插接入</span>
          </div>

          <div>
            <label className="text-[10px] text-[#8D96A5] block mb-1">选择 Harness</label>
            <select
              value={newHarness}
              onChange={(e) => handleHarnessChange(e.target.value)}
              className="w-full bg-[#12161F] border border-[#2A364F] rounded px-2.5 py-1.5 text-xs text-[#E1E4EA] focus:outline-none focus:border-[#3B82F6]"
            >
              {availableHarnesses.map((h) => (
                <option key={h} value={h}>
                  {HARNESS_CONFIG[h]?.label || h}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="text-[10px] text-[#8D96A5] block mb-1">座位 ID (seatId)</label>
            <input
              type="text"
              value={newSeatId}
              onChange={(e) => setNewSeatId(e.target.value)}
              placeholder="agent://harness/worker-..."
              className="w-full bg-[#12161F] border border-[#2A364F] rounded px-2.5 py-1.5 text-xs text-[#E1E4EA] focus:outline-none focus:border-[#3B82F6] font-mono"
            />
          </div>

          <div className="flex gap-2">
            <div className="flex-1">
              <label className="text-[10px] text-[#8D96A5] block mb-1">别名 (可选)</label>
              <input
                type="text"
                value={newLabel}
                onChange={(e) => setNewLabel(e.target.value)}
                placeholder="如: 代码审查员"
                className="w-full bg-[#12161F] border border-[#2A364F] rounded px-2.5 py-1.5 text-xs text-[#E1E4EA] focus:outline-none focus:border-[#3B82F6]"
              />
            </div>
            <div className="w-24">
              <label className="text-[10px] text-[#8D96A5] block mb-1">角色</label>
              <select
                value={newRole}
                onChange={(e) => setNewRole(e.target.value as any)}
                className="w-full bg-[#12161F] border border-[#2A364F] rounded px-2 py-1.5 text-xs text-[#E1E4EA] focus:outline-none focus:border-[#3B82F6]"
              >
                <option value="worker">Worker</option>
                <option value="lead">Lead</option>
              </select>
            </div>
          </div>

          {formError && (
            <div className="text-[10px] text-[#EF4444] font-mono">{formError}</div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setShowAddForm(false)}
              className="px-2.5 py-1 rounded text-[#8D96A5] hover:text-[#E1E4EA] text-[11px] cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="px-3 py-1 rounded bg-[#3B82F6] hover:bg-[#2563EB] text-white text-[11px] font-medium cursor-pointer disabled:opacity-50"
            >
              {isSubmitting ? "创建中…" : "确认添加"}
            </button>
          </div>
        </form>
      )}

      {/* Seats List */}
      <div className="p-3 space-y-3 flex-1">
        {seatList.length === 0 ? (
          <div className="p-4 text-xs text-[#555F71] text-center font-mono">
            暂无注册座位
          </div>
        ) : (
          seatList.map((seat) => {
            const config = HARNESS_CONFIG[seat.harness] ?? {
              label: seat.harness,
              color: "#8D96A5",
              badgeBg: "#1E2430",
            };

            const isLead = seat.role === "lead";

            // P2-1: Consistent user-friendly primary title (label/alias priority), agentName moved to secondary
            const primaryTitle = seat.label || seat.seatId.split("/").pop();
            const subtitle = seat.agentName
              ? `${seat.agentName} · ${seat.seatId}`
              : `${seat.harness} · ${seat.seatId}`;

            const isMismatch = Boolean(
              seat.agentName &&
                !seat.agentName.toLowerCase().includes(seat.harness.toLowerCase().replace("-code", "")) &&
                !seat.harness.toLowerCase().includes(seat.agentName.toLowerCase())
            );

            const isMenuOpen = activeMenuSeatId === seat.seatId;

            return (
              <div
                key={seat.seatId}
                id={`seat-${encodeURIComponent(seat.seatId)}`}
                className="relative rounded-lg p-3 bg-[#181E29] border border-[#1E2430] transition-all hover:border-[#2E384D] group"
              >
                {/* Header */}
                <div className="flex items-center justify-between gap-2 mb-2">
                  <div className="flex items-center gap-2 flex-wrap">
                    {/* Animated throw/catch avatar icon */}
                    <div
                      id={`seat-icon-${encodeURIComponent(seat.seatId)}`}
                      className={`inline-flex items-center justify-center w-6 h-6 rounded-md origin-center select-none ${
                        isLead
                          ? "bg-gradient-to-tr from-[#F59E0B]/30 to-[#EAB308]/15 border border-[#F59E0B]/50 shadow-[0_0_12px_rgba(245,158,11,0.25)]"
                          : "bg-[#12161F] border border-[#2E384D] text-[#8D96A5]"
                      }`}
                      title={isLead ? "主 Agent (Leader)" : "工作 Agent (Worker)"}
                    >
                      <span className="text-[12px]">{isLead ? "👑" : "🤖"}</span>
                    </div>

                    <span
                      className="text-[11px] font-mono font-medium px-2 py-0.5 rounded"
                      style={{
                        color: config.color,
                        backgroundColor: config.badgeBg,
                      }}
                    >
                      {config.label}
                    </span>

                    {/* P1-2: Amber badge when actual Agent differs from config */}
                    {isMismatch && (
                      <span
                        className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-[#F59E0B]/15 text-[#F59E0B] border border-[#F59E0B]/30"
                        title={`实际 Agent 为 ${seat.agentName}，与配置的 harness "${seat.harness}" 不符`}
                      >
                        ⚠️ 配置不符
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 relative">
                    {isLead && (
                      <span className="text-[9px] font-mono font-bold tracking-widest uppercase px-1.5 py-0.5 rounded bg-[#2A364F] text-[#93C5FD] border border-[#3B82F6]/40">
                        LEAD
                      </span>
                    )}

                    <StatusIndicator status={seat.status} color={config.color} />

                    {/* P1-1: Actions menu toggle */}
                    <button
                      onClick={() => setActiveMenuSeatId(isMenuOpen ? null : seat.seatId)}
                      className="p-1 rounded text-[#555F71] hover:text-[#E1E4EA] hover:bg-[#1E2430] transition-colors cursor-pointer text-xs"
                      title="席位操作"
                    >
                      ⋯
                    </button>

                    {/* Dropdown Menu */}
                    {isMenuOpen && (
                      <div className="absolute right-0 top-6 w-36 bg-[#181E29] border border-[#2A364F] rounded-lg shadow-xl py-1 z-30 text-xs font-mono">
                        {!isLead ? (
                          <button
                            onClick={async () => {
                              setActiveMenuSeatId(null);
                              await onSetRole?.(seat.seatId, "lead");
                            }}
                            className="w-full text-left px-3 py-1.5 text-[#93C5FD] hover:bg-[#2A364F]/50 flex items-center gap-1.5 cursor-pointer"
                          >
                            <span>👑</span> 设为 Lead
                          </button>
                        ) : (
                          <button
                            onClick={async () => {
                              setActiveMenuSeatId(null);
                              await onSetRole?.(seat.seatId, "worker");
                            }}
                            className="w-full text-left px-3 py-1.5 text-[#8D96A5] hover:bg-[#2A364F]/50 flex items-center gap-1.5 cursor-pointer"
                          >
                            <span>💼</span> 设为 Worker
                          </button>
                        )}
                        <button
                          onClick={async () => {
                            setActiveMenuSeatId(null);
                            await onRemoveSeat?.(seat.seatId);
                          }}
                          className="w-full text-left px-3 py-1.5 text-[#EF4444] hover:bg-[#EF4444]/10 flex items-center gap-1.5 cursor-pointer border-t border-[#1E2430] mt-0.5"
                        >
                          <span>🗑</span> 移除该席位
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                {/* P2-1: Label/alias as primary title */}
                <div className="text-xs font-semibold text-[#E1E4EA] truncate mb-0.5" title={primaryTitle}>
                  {primaryTitle}
                </div>

                {/* Secondary subtitle: agentName / harness · seatId */}
                <div className="text-[10px] font-mono text-[#555F71] truncate" title={subtitle}>
                  {subtitle}
                </div>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
};

const StatusIndicator: React.FC<{ status: string; color: string }> = ({
  status,
  color,
}) => {
  switch (status) {
    case "working":
      return (
        <div className="flex items-center gap-1.5" title="working">
          <div className="flex items-end gap-0.5 h-3">
            <span
              className="w-0.5 bg-[#10B981] rounded-full eq-bar-1"
              style={{ backgroundColor: color }}
            />
            <span
              className="w-0.5 bg-[#10B981] rounded-full eq-bar-2"
              style={{ backgroundColor: color }}
            />
            <span
              className="w-0.5 bg-[#10B981] rounded-full eq-bar-3"
              style={{ backgroundColor: color }}
            />
          </div>
          <span
            className="w-2 h-2 rounded-full animate-breathe"
            style={{ backgroundColor: color }}
          />
        </div>
      );

    case "waiting":
      return (
        <span
          className="w-2.5 h-2.5 rounded-full border-2 border-[#F59E0B] animate-pulse-slow"
          title="waiting for approval"
        />
      );

    case "error":
      return (
        <span
          className="w-2.5 h-2.5 rounded-full bg-[#EF4444]"
          title="error"
        />
      );

    case "offline":
      return (
        <span
          className="w-2 h-2 rounded-full bg-[#555F71]"
          title="offline"
        />
      );

    case "idle":
    default:
      return (
        <span
          className="w-2 h-2 rounded-full border border-[#10B981]/50 bg-[#10B981]/20"
          title="idle"
        />
      );
  }
};
