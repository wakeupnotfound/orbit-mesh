import React from "react";
import type { SeatView } from "../transport/types.js";

interface HarnessRailProps {
  seats: Record<string, SeatView>;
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

export const HarnessRail: React.FC<HarnessRailProps> = ({ seats }) => {
  const seatList = Object.values(seats);

  return (
    <aside className="w-full md:w-[264px] shrink-0 border-r border-[#1E2430] bg-[#12161F] flex flex-col h-full overflow-y-auto">
      <div className="p-4 border-b border-[#1E2430] flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="w-2.5 h-2.5 rounded-full bg-[#10B981] shadow-[0_0_8px_rgba(16,185,129,0.6)]" />
          <h2 className="text-xs font-semibold uppercase tracking-wider text-[#8D96A5]">
            Seats & Harnesses
          </h2>
        </div>
        <span className="text-[11px] font-mono text-[#555F71] tabular-nums">
          {seatList.length} registered
        </span>
      </div>

      <div className="p-3 space-y-3 flex-1">
        {seatList.length === 0 ? (
          <div className="p-4 text-xs text-[#555F71] text-center font-mono">
            No active seats
          </div>
        ) : (
          seatList.map((seat) => {
            const config = HARNESS_CONFIG[seat.harness] ?? {
              label: seat.harness,
              color: "#8D96A5",
              badgeBg: "#1E2430",
            };

            const isLead = seat.role === "lead";

            return (
              <div
                key={seat.seatId}
                id={`seat-${encodeURIComponent(seat.seatId)}`}
                className="relative rounded-lg p-3 bg-[#181E29] border border-[#1E2430] transition-all hover:border-[#2E384D] group"
              >
                {/* Header */}
                <div className="flex items-center justify-between gap-2 mb-2">
                  <span
                    className="text-[11px] font-mono font-medium px-2 py-0.5 rounded"
                    style={{
                      color: config.color,
                      backgroundColor: config.badgeBg,
                    }}
                  >
                    {config.label}
                  </span>
                  <div className="flex items-center gap-1.5">
                    {isLead && (
                      <span className="text-[9px] font-mono font-bold tracking-widest uppercase px-1.5 py-0.5 rounded bg-[#2A364F] text-[#93C5FD] border border-[#3B82F6]/40">
                        LEAD
                      </span>
                    )}
                    {/* Status Indicator */}
                    <StatusIndicator status={seat.status} color={config.color} />
                  </div>
                </div>

                {/* Seat Name & ID */}
                <div className="text-xs font-medium text-[#E1E4EA] truncate mb-1">
                  {seat.label ?? seat.seatId.split("/").pop()}
                </div>
                <div className="text-[10px] font-mono text-[#555F71] truncate">
                  {seat.seatId}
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
          className="w-2.5 h-2.5 rounded-full bg-[#EF4444] animate-shake flex items-center justify-center text-[8px] font-bold text-white shadow-[0_0_8px_rgba(239,68,68,0.8)]"
          title="error"
        >
          !
        </span>
      );

    case "offline":
      return (
        <span
          className="w-2 h-2 rounded-full border border-[#555F71]"
          title="offline"
        />
      );

    case "idle":
    default:
      return (
        <span
          className="w-1.5 h-1.5 rounded-full bg-[#8D96A5]/50"
          title="idle"
        />
      );
  }
};
