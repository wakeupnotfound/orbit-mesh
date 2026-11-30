import type { SeatView } from "../transport/types.js";

export const CONTEXT_COMPACT_THRESHOLD = 0.75;
export const CONTEXT_CRITICAL_THRESHOLD = 0.9;

export interface ActiveContextSummary {
  seat?: SeatView;
  seatLabel: string;
  used: number;
  size: number;
  ratio: number;
  percent: number;
  hasData: boolean;
  needsCompact: boolean;
  nearCritical: boolean;
}

/**
 * Selects the primary tracked context window from seats (preferring the active Lead seat,
 * or the fullest context seat if a worker exceeds threshold) so the chat bar displays
 * real-time context usage and surfaces the Compact / New Session prompt at >= 75%.
 */
export function selectActiveContextSummary(
  seats: Record<string, SeatView> | undefined,
): ActiveContextSummary {
  const list = Object.values(seats || {});
  if (list.length === 0) {
    return {
      seatLabel: "Lead",
      used: 0,
      size: 0,
      ratio: 0,
      percent: 0,
      hasData: false,
      needsCompact: false,
      nearCritical: false,
    };
  }

  const withMetrics = list.filter((s) => Boolean(s.contextSize && s.contextSize > 0));
  const leadWithMetrics = withMetrics.find((s) => s.role === "lead");
  const overThreshold = withMetrics.find(
    (s) => ((s.contextUsed || 0) / (s.contextSize || 1)) >= CONTEXT_COMPACT_THRESHOLD,
  );
  const chosen =
    overThreshold ||
    leadWithMetrics ||
    withMetrics[0] ||
    list.find((s) => s.role === "lead") ||
    list[0]!;

  const used = Math.max(0, chosen.contextUsed || 0);
  const size = Math.max(0, chosen.contextSize || 0);
  const hasData = size > 0;
  const ratio = hasData ? Math.min(1, used / size) : 0;
  const percent = hasData ? Math.round(ratio * 100) : 0;

  return {
    seat: chosen,
    seatLabel: chosen.seatId.split("/").pop() || chosen.harness,
    used,
    size,
    ratio,
    percent,
    hasData,
    needsCompact: hasData && ratio >= CONTEXT_COMPACT_THRESHOLD,
    nearCritical: hasData && ratio >= CONTEXT_CRITICAL_THRESHOLD,
  };
}
