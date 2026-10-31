import React, { useEffect, useState } from "react";
import type { PacketAnimation } from "../state/reduce.js";

interface PacketLayerProps {
  packets: PacketAnimation[];
}

interface ActivePacketView {
  id: string;
  x: number;
  y: number;
  opacity: number;
  color: string;
  isCrossHarness: boolean;
  hubFlash: boolean;
}

export const PacketLayer: React.FC<PacketLayerProps> = ({ packets }) => {
  const [activeViews, setActiveViews] = useState<ActivePacketView[]>([]);
  const [hubFlashActive, setHubFlashActive] = useState(false);

  useEffect(() => {
    let animId: number;

    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const tick = () => {
      const now = Date.now();
      const views: ActivePacketView[] = [];
      let anyHubFlash = false;

      const hubX = window.innerWidth * 0.5;
      const hubY = window.innerHeight * 0.35;

      for (const p of packets) {
        const elapsed = now - p.startedAt;
        if (elapsed > p.durationMs + 100) {
          continue;
        }

        const rawProgress = Math.min(1, Math.max(0, elapsed / p.durationMs));

        // Get coordinates of source and target elements
        const fromEl = document.getElementById(
          `seat-${encodeURIComponent(p.fromSeatId)}`
        );
        const toEl = document.getElementById(
          `seat-${encodeURIComponent(p.toSeatId)}`
        );

        let fromX = window.innerWidth * 0.15;
        let fromY = window.innerHeight * 0.4;
        let toX = window.innerWidth * 0.85;
        let toY = window.innerHeight * 0.4;

        if (fromEl) {
          const rect = fromEl.getBoundingClientRect();
          fromX = rect.left + rect.width / 2;
          fromY = rect.top + rect.height / 2;
        }

        if (toEl) {
          const rect = toEl.getBoundingClientRect();
          toX = rect.left + rect.width / 2;
          toY = rect.top + rect.height / 2;
        }

        if (reducedMotion) {
          // Fade in place without motion
          views.push({
            id: p.id,
            x: toX,
            y: toY,
            opacity: Math.sin(rawProgress * Math.PI),
            color: p.color,
            isCrossHarness: false,
            hubFlash: false,
          });
          continue;
        }

        let currX = fromX;
        let currY = fromY;

        if (p.isCrossHarness) {
          // Cross harness: 520ms, passes through central hub, flash at 45%
          if (rawProgress < 0.45) {
            const t = rawProgress / 0.45;
            // Bezier ease
            const easeT = Math.pow(t, 2);
            currX = fromX + (hubX - fromX) * easeT;
            currY = fromY + (hubY - fromY) * easeT;
          } else {
            const t = (rawProgress - 0.45) / 0.55;
            // Bezier out
            const easeT = 1 - Math.pow(1 - t, 2);
            currX = hubX + (toX - hubX) * easeT;
            currY = hubY + (toY - hubY) * easeT;

            if (rawProgress >= 0.43 && rawProgress <= 0.52) {
              anyHubFlash = true;
            }
          }
        } else if (p.type === "return") {
          // Return: 360ms spring simulation
          const t = rawProgress;
          // Approximate spring(260, 24)
          const springT =
            1 - Math.exp(-6 * t) * Math.cos(10 * t);
          currX = fromX + (toX - fromX) * springT;
          currY = fromY + (toY - fromY) * springT;
        } else {
          // Same harness dispatch: 240ms cubic-bezier(.22, 1, .36, 1)
          const t = rawProgress;
          const easeT =
            t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
          // Add a subtle curved arc
          const arcOffset = Math.sin(t * Math.PI) * -35;
          currX = fromX + (toX - fromX) * easeT;
          currY = fromY + (toY - fromY) * easeT + arcOffset;
        }

        views.push({
          id: p.id,
          x: currX,
          y: currY,
          opacity: rawProgress > 0.9 ? (1 - rawProgress) * 10 : 1,
          color: p.color,
          isCrossHarness: p.isCrossHarness,
          hubFlash: anyHubFlash,
        });
      }

      setHubFlashActive(anyHubFlash);
      setActiveViews(views);

      if (packets.length > 0) {
        animId = requestAnimationFrame(tick);
      }
    };

    animId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(animId);
  }, [packets]);

  return (
    <svg
      className="packet-layer fixed inset-0 w-full h-full pointer-events-none z-40 overflow-visible"
      aria-hidden="true"
    >
      <defs>
        {/* Glow filter */}
        <filter id="packet-glow" x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur in="SourceGraphic" stdDeviation="4" result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>

      {/* Central Mesh Hub indicator - only rendered during active cross-harness jump */}
      {activeViews.some((v) => v.isCrossHarness) && (
        <g
          transform={`translate(${window.innerWidth * 0.5}, ${
            window.innerHeight * 0.35
          })`}
          className="transition-all duration-150"
        >
          <circle
            r="8"
            fill="#12161F"
            stroke={hubFlashActive ? "#3B82F6" : "#2E384D"}
            strokeWidth={hubFlashActive ? "2.5" : "1"}
            className={hubFlashActive ? "shadow-[0_0_24px_rgba(59,130,246,0.9)]" : ""}
          />
          {hubFlashActive && (
            <circle
              r="16"
              fill="none"
              stroke="#3B82F6"
              strokeWidth="1.5"
              className="animate-ping"
            />
          )}
        </g>
      )}

      {/* Render active flying packets */}
      {activeViews.map((pv) => (
        <g key={pv.id} transform={`translate(${pv.x}, ${pv.y})`} opacity={pv.opacity}>
          {/* Outer glow aura */}
          <circle r="12" fill={pv.color} opacity="0.25" filter="url(#packet-glow)" />
          {/* Core head */}
          <circle r="4.5" fill="#FFFFFF" />
          {/* Ring */}
          <circle r="6" fill="none" stroke={pv.color} strokeWidth="2" />
        </g>
      ))}
    </svg>
  );
};
