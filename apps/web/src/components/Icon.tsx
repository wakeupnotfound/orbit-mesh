import React from "react";
import { Crown } from "lucide-react";
import { HARNESS_CATALOG } from "@orbit/protocol";

/** Single icon wrapper so Lucide icon scale and stroke remain crisp across A2UI themes. */
export function Icon({
  icon: LucideIcon,
  size = 16,
  className,
  label,
  strokeWidth = 1.75,
}: {
  icon: React.ComponentType<{
    size?: number;
    strokeWidth?: number;
    className?: string;
    "aria-label"?: string;
    "aria-hidden"?: boolean | "true" | "false";
  }>;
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

const HARNESS_LETTER: Record<string, string> = Object.fromEntries(
  HARNESS_CATALOG.map((entry) => [entry.id, entry.shortLetter])
);

export function HarnessBadge({
  harness,
  lead,
  color = "var(--a2-accent)",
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
      className="relative inline-flex items-center justify-center rounded-[7px] select-none shrink-0 border"
      style={{
        width: size,
        height: size,
        background: "var(--a2-surface-raised)",
        borderColor: "var(--a2-border-strong)",
        color,
      }}
      title={`${harness}${lead ? " · Lead" : ""}`}
    >
      <span
        style={{
          fontFamily: "var(--a2-font-mono)",
          fontWeight: 700,
          fontSize: Math.round(size * 0.45),
          lineHeight: 1,
        }}
      >
        {letter}
      </span>
      {lead && (
        <span
          className="absolute inline-flex items-center justify-center rounded-full border"
          style={{
            width: crownSize + 4,
            height: crownSize + 4,
            top: -6,
            right: -6,
            background: "var(--a2-amber-soft)",
            borderColor: "var(--a2-amber)",
            color: "var(--a2-amber)",
          }}
          aria-label="Lead"
        >
          <Crown size={crownSize} strokeWidth={2} aria-hidden={true} />
        </span>
      )}
    </span>
  );
}
