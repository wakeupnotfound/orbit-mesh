import React from "react";
import { Crown } from "lucide-react";

/** F5: single icon wrapper — locks size/stroke so the UI stays visually consistent. */
export function Icon({
  icon: LucideIcon,
  size = 16,
  className,
  label,
  strokeWidth = 1.75,
}: {
  icon: React.ComponentType<{ size?: number; strokeWidth?: number; className?: string; "aria-label"?: string; "aria-hidden"?: boolean | "true" | "false" }>;
  size?: number;
  className?: string;
  label?: string;
  strokeWidth?: number;
}) {
  return (
    <LucideIcon
      size={size}
      strokeWidth={strokeWidth}
      className={className}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    />
  );
}

/** F5: one letter per harness so seats are distinguishable at 20px without emoji. */
const HARNESS_LETTER: Record<string, string> = {
  "claude-code": "C",
  codex: "X",
  dsh: "D",
  opencode: "O",
  openclaw: "K",
  hermes: "H",
};

export function HarnessBadge({
  harness,
  lead,
  color = "#43484f",
  size = 24,
}: {
  harness: string;
  lead?: boolean;
  color?: string;
  size?: number;
}) {
  const letter = HARNESS_LETTER[harness] ?? harness.slice(0, 1).toUpperCase();
  const crownSize = Math.max(9, Math.round(size * 0.42));
  return (
    <span
      className="relative inline-flex items-center justify-center rounded-[6px] select-none shrink-0"
      style={{
        width: size,
        height: size,
        background: "rgba(255,255,255,0.92)",
        border: "1px solid " + color + "40",
        color,
      }}
      title={`${harness}${lead ? " · Lead" : ""}`}
    >
      <span style={{ fontFamily: "ui-monospace,monospace", fontWeight: 700, fontSize: Math.round(size * 0.45), lineHeight: 1 }}>
        {letter}
      </span>
      {lead && (
        <span
          className="absolute inline-flex items-center justify-center rounded-full bg-[#fffbeb] border border-[#fcd34d] text-[#b45309]"
          style={{ width: crownSize + 4, height: crownSize + 4, top: -6, right: -6 }}
          aria-label="Lead"
        >
          <Crown size={crownSize} strokeWidth={2} aria-hidden={true} />
        </span>
      )}
    </span>
  );
}
