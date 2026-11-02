import React, { useEffect, useState } from "react";
import type { PacketAnimation } from "../state/reduce.js";

interface PacketLayerProps {
  packets: PacketAnimation[];
}

interface ActivePlaneView {
  id: string;
  x: number;
  y: number;
  angleDeg: number;
  opacity: number;
  color: string;
  trailD: string;
  trailOpacity: number;
  isCrossHarness: boolean;
  hubFlash: boolean;
  arrived: boolean;
  targetSeatId?: string;
}

export const PacketLayer: React.FC<PacketLayerProps> = ({ packets }) => {
  const [activeViews, setActiveViews] = useState<ActivePlaneView[]>([]);
  const [hubFlashActive, setHubFlashActive] = useState(false);

  useEffect(() => {
    let animId: number;

    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const tick = () => {
      const now = Date.now();
      const views: ActivePlaneView[] = [];
      let anyHubFlash = false;

      const hubX = window.innerWidth * 0.5;
      const hubY = window.innerHeight * 0.35;

      // F2-7: Concurrency cap: max 8 active planes
      const visiblePackets = packets.slice(-8);

      for (let pIdx = 0; pIdx < visiblePackets.length; pIdx++) {
        const p = visiblePackets[pIdx]!;
        // 60ms stagger per flight
        const staggeredStart = p.startedAt + pIdx * 60;
        const elapsed = now - staggeredStart;

        if (elapsed < 0) continue;
        if (elapsed > p.durationMs + 200) {
          continue;
        }

        const rawProgress = Math.min(1, Math.max(0, elapsed / p.durationMs));

        // Ease cubic-bezier(.2,.8,.2,1)
        const t =
          rawProgress < 0.5
            ? 4 * rawProgress * rawProgress * rawProgress
            : 1 - Math.pow(-2 * rawProgress + 2, 3) / 2;

        // F2-7: Find source coordinates
        let fromX = window.innerWidth * 0.5;
        let fromY = window.innerHeight * 0.9; // Console input default

        if (p.fromSeatId === "agent://user/console" || p.fromSeatId.includes("console")) {
          const formInput = document.querySelector("form input") || document.querySelector("form");
          if (formInput) {
            const rect = formInput.getBoundingClientRect();
            fromX = rect.left + rect.width / 2;
            fromY = rect.top; // Launch from top border of input box
          }
        } else {
          const fromEl = document.getElementById(`seat-${encodeURIComponent(p.fromSeatId)}`);
          if (fromEl) {
            const rect = fromEl.getBoundingClientRect();
            fromX = rect.left + rect.width / 2;
            fromY = rect.top + rect.height / 2;
          }
        }

        // Find destination coordinates
        let toX = window.innerWidth * 0.85;
        let toY = window.innerHeight * 0.4;

        if (p.toSeatId === "agent://user/console" || p.toSeatId.includes("console")) {
          const formInput = document.querySelector("form input") || document.querySelector("form");
          if (formInput) {
            const rect = formInput.getBoundingClientRect();
            toX = rect.left + rect.width / 2;
            toY = rect.top;
          }
        } else {
          const toEl = document.getElementById(`seat-${encodeURIComponent(p.toSeatId)}`);
          if (toEl) {
            const rect = toEl.getBoundingClientRect();
            toX = rect.left + rect.width / 2;
            toY = rect.top + rect.height / 2;
          }
        }

        if (reducedMotion) {
          // Reduced motion: fade in place at target
          views.push({
            id: p.id,
            x: toX,
            y: toY,
            angleDeg: 0,
            opacity: Math.sin(rawProgress * Math.PI),
            color: p.color,
            trailD: "",
            trailOpacity: 0,
            isCrossHarness: false,
            hubFlash: false,
            arrived: rawProgress > 0.85,
            targetSeatId: p.toSeatId,
          });
          continue;
        }

        // F2-7 Quadratic Bezier trajectory with control point lifted
        const lift = p.isCrossHarness ? 90 : 60;
        const ctrlX = (fromX + toX) / 2;
        const ctrlY = Math.min(fromY, toY) - lift;

        const getPt = (progress: number) => {
          const u = 1 - progress;
          if (p.isCrossHarness) {
            // Passes through central hub at 0.45
            if (progress < 0.45) {
              const subT = progress / 0.45;
              const subU = 1 - subT;
              const subCtrlY = Math.min(fromY, hubY) - 50;
              return {
                x: subU * subU * fromX + 2 * subU * subT * ((fromX + hubX) / 2) + subT * subT * hubX,
                y: subU * subU * fromY + 2 * subU * subT * subCtrlY + subT * subT * hubY,
              };
            } else {
              const subT = (progress - 0.45) / 0.55;
              const subU = 1 - subT;
              const subCtrlY = Math.min(hubY, toY) - 50;
              return {
                x: subU * subU * hubX + 2 * subU * subT * ((hubX + toX) / 2) + subT * subT * toX,
                y: subU * subU * hubY + 2 * subU * subT * subCtrlY + subT * subT * toY,
              };
            }
          }

          return {
            x: u * u * fromX + 2 * u * progress * ctrlX + progress * progress * toX,
            y: u * u * fromY + 2 * u * progress * ctrlY + progress * progress * toY,
          };
        };

        const currPt = getPt(t);
        const nextPt = getPt(Math.min(1, t + 0.02));
        const angleDeg = (Math.atan2(nextPt.y - currPt.y, nextPt.x - currPt.x) * 180) / Math.PI;

        // Construct dashed trail path
        let trailD = "";
        const steps = 36;
        const maxStep = Math.floor(steps * t);
        for (let i = 0; i <= maxStep; i++) {
          const stepPt = getPt(i / steps);
          trailD += (i === 0 ? "M" : "L") + stepPt.x.toFixed(1) + " " + stepPt.y.toFixed(1) + " ";
        }

        const isHubFlashing = p.isCrossHarness && rawProgress >= 0.42 && rawProgress <= 0.48;
        if (isHubFlashing) {
          anyHubFlash = true;
        }

        // Arrival bounce triggering on target element
        const isArrived = rawProgress >= 0.95;
        if (isArrived && p.toSeatId) {
          const toEl = document.getElementById(`seat-${encodeURIComponent(p.toSeatId)}`);
          if (toEl && !toEl.classList.contains("seat-ping-bounce")) {
            toEl.classList.add("seat-ping-bounce");
            setTimeout(() => toEl?.classList.remove("seat-ping-bounce"), 400);
          }
        }

        views.push({
          id: p.id,
          x: currPt.x,
          y: currPt.y,
          angleDeg,
          opacity: rawProgress > 0.92 ? (1 - rawProgress) * 12 : 1,
          color: p.color,
          trailD,
          trailOpacity: Math.max(0, 0.55 * (1 - t * 0.45)),
          isCrossHarness: p.isCrossHarness,
          hubFlash: isHubFlashing,
          arrived: isArrived,
          targetSeatId: p.toSeatId,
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
        <filter id="plane-glow" x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur in="SourceGraphic" stdDeviation="2.5" result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>

      {/* Central Mesh Hub indicator */}
      {activeViews.some((v) => v.isCrossHarness) && (
        <g
          transform={`translate(${window.innerWidth * 0.5}, ${window.innerHeight * 0.35})`}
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
              r="18"
              fill="none"
              stroke="#3B82F6"
              strokeWidth="1.5"
              className="animate-ping"
            />
          )}
        </g>
      )}

      {/* Render Paper Planes and Dashed Trails (F2-7) */}
      {activeViews.map((pv) => (
        <g key={pv.id}>
          {/* Dashed trail */}
          {pv.trailD && (
            <path
              d={pv.trailD}
              fill="none"
              stroke={pv.color}
              strokeWidth="1.5"
              strokeDasharray="5 6"
              opacity={pv.trailOpacity}
            />
          )}

          {/* Paper Plane SVG */}
          <g
            transform={`translate(${pv.x.toFixed(1)}, ${pv.y.toFixed(1)}) rotate(${pv.angleDeg.toFixed(1)}) scale(1.35)`}
            opacity={pv.opacity}
          >
            <path
              d="M-10 -6 L11 0 L-10 6 L-7 0 Z"
              fill={pv.color}
              stroke="#FFFFFF"
              strokeWidth="1.2"
              strokeLinejoin="round"
              filter="url(#plane-glow)"
            />
          </g>
        </g>
      ))}
    </svg>
  );
};
