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
    color: "#b45309",
    badgeBg: "rgba(180, 83, 9, 0.08)",
  },
  codex: {
    label: "Codex",
    color: "#15803d",
    badgeBg: "rgba(21, 128, 61, 0.08)",
  },
  hermes: {
    label: "Hermes",
    color: "#b45309",
    badgeBg: "rgba(180, 83, 9, 0.08)",
  },
  dsh: {
    label: "DSH",
    color: "#0369a1",
    badgeBg: "rgba(3, 105, 161, 0.08)",
  },
  openclaw: {
    label: "OpenClaw",
    color: "#c2410c",
    badgeBg: "rgba(194, 65, 12, 0.08)",
  },
  opencode: {
    label: "OpenCode",
    color: "#7e22ce",
    badgeBg: "rgba(126, 34, 206, 0.08)",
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
    <aside className="w-full md:w-[280px] shrink-0 border-r border-[#d8dbdf] bg-[#f2f3f4] flex flex-col h-full overflow-y-auto select-none">
      {/* Header */}
      <div className="p-4 border-b border-[#d8dbdf] flex items-center justify-between shrink-0 bg-[#f2f3f4]">
        <div className="flex items-center gap-2.5">
          <span className="w-2.5 h-2.5 bg-[#17191c] inline-block" />
          <h2 className="text-xs font-semibold uppercase tracking-wider text-[#17191c] font-mono">
            SEATS
          </h2>
        </div>
        <button
          onClick={handleOpenAddForm}
          className="text-[11px] font-mono px-2.5 py-1 rounded-[3px] bg-white hover:bg-[#eceef0] text-[#17191c] border border-[#17191c] uppercase transition-colors cursor-pointer"
        >
          {showAddForm ? "取消" : "+ 添加 Agent"}
        </button>
      </div>

      {/* Inline Add Seat Form (P1-1) */}
      {showAddForm && (
        <form onSubmit={handleAddSubmit} className="p-3.5 bg-white border-b border-[#d8dbdf] text-xs space-y-2.5 shadow-sm">
          <div className="font-semibold text-[#17191c] text-[11.5px] flex items-center justify-between">
            <span>新增 Agent 座位</span>
            <span className="text-[10px] text-[#6b7280] font-mono">热插拔接入</span>
          </div>

          <div>
            <label className="text-[10px] text-[#6b7280] font-mono uppercase block mb-1">选择 Harness</label>
            <select
              value={newHarness}
              onChange={(e) => handleHarnessChange(e.target.value)}
              className="w-full bg-[#f6f7f8] border border-[#d8dbdf] rounded-[3px] px-2.5 py-1.5 text-xs text-[#17191c] focus:outline-none focus:border-[#17191c] font-mono"
            >
              {availableHarnesses.map((h) => (
                <option key={h} value={h}>
                  {HARNESS_CONFIG[h]?.label || h}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="text-[10px] text-[#6b7280] font-mono uppercase block mb-1">座位 ID (seatId)</label>
            <input
              type="text"
              value={newSeatId}
              onChange={(e) => setNewSeatId(e.target.value)}
              placeholder="agent://harness/worker-..."
              className="w-full bg-[#f6f7f8] border border-[#d8dbdf] rounded-[3px] px-2.5 py-1.5 text-xs text-[#17191c] focus:outline-none focus:border-[#17191c] font-mono"
            />
          </div>

          <div className="flex gap-2">
            <div className="flex-1">
              <label className="text-[10px] text-[#6b7280] font-mono uppercase block mb-1">别名 (可选)</label>
              <input
                type="text"
                value={newLabel}
                onChange={(e) => setNewLabel(e.target.value)}
                placeholder="如: 代码审查员"
                className="w-full bg-[#f6f7f8] border border-[#d8dbdf] rounded-[3px] px-2.5 py-1.5 text-xs text-[#17191c] focus:outline-none focus:border-[#17191c]"
              />
            </div>
            <div className="w-24">
              <label className="text-[10px] text-[#6b7280] font-mono uppercase block mb-1">角色</label>
              <select
                value={newRole}
                onChange={(e) => setNewRole(e.target.value as any)}
                className="w-full bg-[#f6f7f8] border border-[#d8dbdf] rounded-[3px] px-2 py-1.5 text-xs text-[#17191c] focus:outline-none focus:border-[#17191c] font-mono"
              >
                <option value="worker">Worker</option>
                <option value="lead">Lead</option>
              </select>
            </div>
          </div>

          {formError && (
            <div className="text-[10px] text-[#b91c1c] font-mono">{formError}</div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setShowAddForm(false)}
              className="px-2.5 py-1 rounded text-[#6b7280] hover:text-[#17191c] text-[11px] font-mono cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="px-3.5 py-1 rounded-[3px] bg-[#17191c] hover:bg-[#2a2e33] text-white text-[11px] font-mono font-medium cursor-pointer disabled:opacity-50"
            >
              {isSubmitting ? "创建中…" : "确认添加"}
            </button>
          </div>
        </form>
      )}

      {/* Seats List */}
      <div className="p-3 space-y-3 flex-1">
        {seatList.length === 0 ? (
          <div className="p-4 text-xs text-[#6b7280] text-center font-mono">
            暂无注册座位
          </div>
        ) : (
          seatList.map((seat) => {
            const config = HARNESS_CONFIG[seat.harness] ?? {
              label: seat.harness,
              color: "#43484f",
              badgeBg: "#eceef0",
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

            const isModelMismatch = Boolean(
              seat.model &&
                ((seat.harness === "codex" && !seat.model.toLowerCase().includes("gpt") && !seat.model.toLowerCase().includes("codex") && !seat.model.toLowerCase().includes("o1") && !seat.model.toLowerCase().includes("o3")) ||
                 (seat.harness === "claude-code" && !seat.model.toLowerCase().includes("claude")))
            );

            const isMenuOpen = activeMenuSeatId === seat.seatId;

            return (
              <div
                key={seat.seatId}
                id={`seat-${encodeURIComponent(seat.seatId)}`}
                data-name={seat.seatId}
                data-label={primaryTitle}
                className={`relative rounded-[6px] p-3.5 transition-all group ${
                  isLead
                    ? "bg-white border border-[#17191c] shadow-sm hover:shadow"
                    : "bg-[#f6f7f8] border border-[#b9bec4] hover:border-[#17191c] hover:bg-white hover:shadow-sm"
                }`}
              >
                {/* Header */}
                <div className="flex items-center justify-between gap-2 mb-2">
                  <div className="flex items-center gap-2 flex-wrap">
                    {/* Animated throw/catch avatar icon */}
                    <div
                      id={`seat-icon-${encodeURIComponent(seat.seatId)}`}
                      className={`badge inline-flex items-center justify-center w-7 h-7 rounded-[5px] origin-center select-none ${
                        isLead
                          ? "bg-[#17191c] border border-[#17191c] text-white shadow-sm"
                          : "bg-[#eceef0] border border-[#b9bec4] text-[#43484f]"
                      }`}
                      title={isLead ? "主 Agent (Leader)" : "工作 Agent (Worker)"}
                    >
                      <span className="text-[12px]">{isLead ? "👑" : "🤖"}</span>
                    </div>

                    <span
                      className="text-[11px] font-mono font-medium px-2 py-0.5 rounded border border-[#d8dbdf] bg-white text-[#43484f]"
                    >
                      {config.label}
                    </span>

                    {/* P1-2: Amber badge when actual Agent differs from config */}
                    {isMismatch && (
                      <span
                        className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-[#fef3c7] text-[#b45309] border border-[#fde68a]"
                        title={`实际 Agent 为 ${seat.agentName}，与配置的 harness "${seat.harness}" 不符`}
                      >
                        ⚠️ 配置不符
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 relative">
                    {isLead && (
                      <span className="text-[9px] font-mono font-bold tracking-widest uppercase px-1.5 py-0.5 rounded bg-[#17191c] text-white">
                        LEAD
                      </span>
                    )}

                    <StatusIndicator status={seat.status} />

                    {/* P1-1: Actions menu toggle */}
                    <button
                      onClick={() => setActiveMenuSeatId(isMenuOpen ? null : seat.seatId)}
                      className="p-1 rounded text-[#6b7280] hover:text-[#17191c] hover:bg-[#e2e8f0] transition-colors cursor-pointer text-xs"
                      title="席位操作"
                    >
                      ⋯
                    </button>

                    {/* Dropdown Menu */}
                    {isMenuOpen && (
                      <div className="absolute right-0 top-7 w-36 bg-white border border-[#d8dbdf] rounded-[4px] shadow-lg py-1 z-30 text-xs font-mono text-[#17191c]">
                        {!isLead ? (
                          <button
                            onClick={async () => {
                              setActiveMenuSeatId(null);
                              await onSetRole?.(seat.seatId, "lead");
                            }}
                            className="w-full text-left px-3 py-1.5 text-[#0e7569] hover:bg-[#f2f3f4] flex items-center gap-1.5 cursor-pointer"
                          >
                            <span>👑</span> 设为 Lead
                          </button>
                        ) : (
                          <button
                            onClick={async () => {
                              setActiveMenuSeatId(null);
                              await onSetRole?.(seat.seatId, "worker");
                            }}
                            className="w-full text-left px-3 py-1.5 text-[#43484f] hover:bg-[#f2f3f4] flex items-center gap-1.5 cursor-pointer"
                          >
                            <span>💼</span> 设为 Worker
                          </button>
                        )}
                        <button
                          onClick={async () => {
                            setActiveMenuSeatId(null);
                            await onRemoveSeat?.(seat.seatId);
                          }}
                          className="w-full text-left px-3 py-1.5 text-[#b91c1c] hover:bg-[#fee2e2] flex items-center gap-1.5 cursor-pointer border-t border-[#d8dbdf] mt-0.5"
                        >
                          <span>🗑</span> 移除该席位
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                {/* P2-1: Label/alias as primary title */}
                <div className="text-[13px] font-semibold text-[#17191c] truncate mb-0.5" title={primaryTitle}>
                  {primaryTitle}
                </div>

                {/* Secondary subtitle: agentName / harness · seatId */}
                <div className="text-[10px] font-mono text-[#6b7280] truncate" title={subtitle}>
                  {subtitle}
                </div>

                {/* P2-1: Model tag & heterogeneous model badge */}
                {seat.model && (
                  <div className="mt-1.5 flex items-center gap-1.5 flex-wrap">
                    <span
                      className="text-[9.5px] font-mono px-1.5 py-0.5 rounded bg-white border border-[#d8dbdf] text-[#43484f] inline-flex items-center gap-1"
                      title={`当前模型: ${seat.model}`}
                    >
                      <span className="text-[8px] text-[#0e7569]">⚡</span>
                      {seat.model}
                    </span>
                    {isModelMismatch && (
                      <span
                        className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-[#fef3c7] text-[#b45309] border border-[#fde68a]"
                        title={`座位配置为 "${seat.harness}"，但实际运行模型为异构的 "${seat.model}"`}
                      >
                        异构模型
                      </span>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
};

const StatusIndicator: React.FC<{ status: string }> = ({ status }) => {
  switch (status) {
    case "working":
      return (
        <span
          className="sdot inline-block w-2 h-2 rounded-full bg-[#b45309] animate-pulse"
          title="working / busy"
        />
      );

    case "waiting":
      return (
        <span
          className="sdot inline-block w-2.5 h-2.5 rounded-full border-2 border-[#b45309] animate-pulse"
          title="waiting for approval"
        />
      );

    case "error":
      return (
        <span
          className="sdot inline-block w-2 h-2 rounded-full bg-[#b91c1c]"
          title="error"
        />
      );

    case "offline":
      return (
        <span
          className="sdot inline-block w-2 h-2 rounded-full bg-[#71767d]"
          title="offline"
        />
      );

    case "idle":
    default:
      return (
        <span
          className="sdot inline-block w-2 h-2 rounded-full bg-[#15803d]"
          title="idle / ready"
        />
      );
  }
};
