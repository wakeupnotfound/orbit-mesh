import React, { useEffect, useRef, useState } from "react";
import { gsap } from "gsap";
import type { PacketAnimation } from "../state/reduce.js";

interface PacketLayerProps {
  packets: PacketAnimation[];
}

interface ActivePlaneView {
  id: string;
  x: number;
  y: number;
  angleDeg: number;
  scale3D: number;
  opacity: number;
  color: string;
  fullArchD: string;
  trailD: string;
  trailOpacity: number;
  isCrossHarness: boolean;
  hubFlash: boolean;
  arrived: boolean;
  landingRipple?: {
    x: number;
    y: number;
    radius: number;
    opacity: number;
  };
}

export const PacketLayer: React.FC<PacketLayerProps> = ({ packets }) => {
  const [activeViews, setActiveViews] = useState<ActivePlaneView[]>([]);
  const [hubFlashActive, setHubFlashActive] = useState(false);

  const triggeredThrows = useRef<Set<string>>(new Set());
  const triggeredLandings = useRef<Set<string>>(new Set());

  useEffect(() => {
    let animId: number;

    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    // F3-5: ?slowmo=3 debug parameter for inspecting flight animation
    const searchParams =
      typeof window !== "undefined"
        ? new URLSearchParams(window.location.search)
        : new URLSearchParams();
    const slowmo = Math.max(1, parseFloat(searchParams.get("slowmo") || "1"));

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

        const effectiveDurationMs = p.durationMs * slowmo;

        if (elapsed < 0) continue;
        if (elapsed > effectiveDurationMs + 400) {
          continue;
        }

        const rawProgress = Math.min(1, Math.max(0, elapsed / effectiveDurationMs));

        // GSAP-aligned smooth cubic easing: cubic-bezier(.2,.8,.2,1)
        const t =
          rawProgress < 0.5
            ? 4 * rawProgress * rawProgress * rawProgress
            : 1 - Math.pow(-2 * rawProgress + 2, 3) / 2;

        // F2-7: Find source coordinates
        let fromX = window.innerWidth * 0.5;
        let fromY = window.innerHeight * 0.9; // Console input default

        const isFromConsole =
          p.fromSeatId === "agent://user/console" || p.fromSeatId.includes("console");

        if (isFromConsole) {
          const formInput =
            document.querySelector("form input") || document.querySelector("form");
          if (formInput) {
            const rect = formInput.getBoundingClientRect();
            fromX = rect.left + rect.width / 2;
            fromY = rect.top; // Launch from top border of input box
          }
        } else {
          const fromEl =
            document.getElementById(`seat-icon-${encodeURIComponent(p.fromSeatId)}`) ||
            document.getElementById(`seat-${encodeURIComponent(p.fromSeatId)}`);
          if (fromEl) {
            const rect = fromEl.getBoundingClientRect();
            fromX = rect.left + rect.width / 2;
            fromY = rect.top + rect.height / 2;
          }
        }

        // Trigger Leader Throw gesture once at flight launch
        if (!triggeredThrows.current.has(p.id) && rawProgress < 0.15) {
          triggeredThrows.current.add(p.id);

          if (isFromConsole) {
            const sendBtn =
              document.querySelector("form button") || document.querySelector("form");
            if (sendBtn) {
              gsap.killTweensOf(sendBtn);
              gsap
                .timeline()
                .to(sendBtn, { scale: 0.92, duration: 0.08 * slowmo, ease: "power1.in" })
                .to(sendBtn, { scale: 1.08, duration: 0.12 * slowmo, ease: "back.out(2)" })
                .to(sendBtn, { scale: 1.0, duration: 0.25 * slowmo, ease: "power1.out" });
            }
          } else {
            // Physical Throw Gesture for Leader icon/card
            const leaderIcon =
              document.getElementById(`seat-icon-${encodeURIComponent(p.fromSeatId)}`) ||
              document.getElementById(`seat-${encodeURIComponent(p.fromSeatId)}`);
            if (leaderIcon) {
              gsap.killTweensOf(leaderIcon);
              gsap
                .timeline()
                // Phase 1: Wind-up (anticipation: lean back, compress, tilt)
                .to(leaderIcon, {
                  x: -10,
                  y: 4,
                  rotation: -24,
                  scale: 0.88,
                  duration: 0.16 * slowmo,
                  ease: "power2.in",
                })
                // Phase 2: Snappy release throw (fling forward)
                .to(leaderIcon, {
                  x: 16,
                  y: -6,
                  rotation: 28,
                  scale: 1.18,
                  duration: 0.12 * slowmo,
                  ease: "power3.out",
                })
                // Phase 3: Elastic follow-through recoil settling back
                .to(leaderIcon, {
                  x: 0,
                  y: 0,
                  rotation: 0,
                  scale: 1.0,
                  duration: 0.48 * slowmo,
                  ease: "elastic.out(1.2, 0.4)",
                });
            }
          }
        }

        // Find destination coordinates
        let toX = window.innerWidth * 0.85;
        let toY = window.innerHeight * 0.4;

        const isToConsole =
          p.toSeatId === "agent://user/console" || p.toSeatId.includes("console");

        if (isToConsole) {
          const formInput =
            document.querySelector("form input") || document.querySelector("form");
          if (formInput) {
            const rect = formInput.getBoundingClientRect();
            toX = rect.left + rect.width / 2;
            toY = rect.top;
          }
        } else {
          const toEl =
            document.getElementById(`seat-icon-${encodeURIComponent(p.toSeatId)}`) ||
            document.getElementById(`seat-${encodeURIComponent(p.toSeatId)}`);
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
            scale3D: 1.0,
            opacity: Math.sin(rawProgress * Math.PI),
            color: p.color,
            fullArchD: "",
            trailD: "",
            trailOpacity: 0,
            isCrossHarness: false,
            hubFlash: false,
            arrived: rawProgress > 0.85,
          });
          continue;
        }

        // Semicircular High-Arch Geometry:
        // Chord distance D
        const chordDx = toX - fromX;
        const chordDy = toY - fromY;
        const chordDist = Math.sqrt(chordDx * chordDx + chordDy * chordDy);

        const midX = (fromX + toX) / 2;
        const midY = (fromY + toY) / 2;

        // P2-3: Clamp arch height against available vertical headroom (midY - 40)
        // so long vertical flights never hit and flatten against y=25
        const availableHeadroom = Math.max(60, midY - 40);
        const archHeight = Math.max(60, Math.min(chordDist * 0.48, availableHeadroom));

        const ctrlX = midX;
        const ctrlY = Math.max(35, midY - 2 * archHeight);

        // Point calculation on semicircle
        const getSemicirclePt = (progress: number) => {
          const u = 1 - progress;
          if (p.isCrossHarness && !isFromConsole && !isToConsole) {
            // Passes through central hub at 0.45
            if (progress < 0.45) {
              const subT = progress / 0.45;
              const subU = 1 - subT;
              const subMidY = Math.min(fromY, hubY);
              const subCtrlY = Math.max(25, subMidY - archHeight * 0.7);
              return {
                x: subU * subU * fromX + 2 * subU * subT * ((fromX + hubX) / 2) + subT * subT * hubX,
                y: subU * subU * fromY + 2 * subU * subT * subCtrlY + subT * subT * hubY,
              };
            } else {
              const subT = (progress - 0.45) / 0.55;
              const subU = 1 - subT;
              const subMidY = Math.min(hubY, toY);
              const subCtrlY = Math.max(25, subMidY - archHeight * 0.7);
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

        const currPt = getSemicirclePt(t);
        const nextPt = getSemicirclePt(Math.min(1, t + 0.015));
        const angleDeg = (Math.atan2(nextPt.y - currPt.y, nextPt.x - currPt.x) * 180) / Math.PI;

        // 3D perspective scale: glides closer to viewer at semicircle apex
        let scale3D = 1.35 + 0.38 * Math.sin(t * Math.PI);
        let planeOpacity = rawProgress > 0.94 ? (1 - rawProgress) * 16 : 1;

        // P2-2: Landing shrink and quick fade so fuselage doesn't stamp on card text
        if (rawProgress > 0.92) {
          const landT = (rawProgress - 0.92) / 0.08;
          scale3D = Math.max(0.65, scale3D * (1 - landT * 0.4));
          planeOpacity = Math.max(0, 1 - landT);
        }

        // Full ambient semicircular dashed guide arch
        let fullArchD = "";
        const archSteps = 36;
        for (let i = 0; i <= archSteps; i++) {
          const pt = getSemicirclePt(i / archSteps);
          fullArchD += (i === 0 ? "M" : "L") + pt.x.toFixed(1) + " " + pt.y.toFixed(1) + " ";
        }

        // Active glowing flight dashed trail: progress > 4% only, keeping recent ~260px
        let trailD = "";
        let trailOpacity = 0;
        if (t > 0.04) {
          const currentStep = Math.floor(archSteps * t);
          const startStep = Math.max(0, currentStep - 15);
          for (let i = startStep; i <= currentStep; i++) {
            const pt = getSemicirclePt(i / archSteps);
            trailD += (i === startStep ? "M" : "L") + pt.x.toFixed(1) + " " + pt.y.toFixed(1) + " ";
          }
          trailOpacity = Math.max(0, 0.75 * (1 - t * 0.35));
        }

        const isHubFlashing = p.isCrossHarness && rawProgress >= 0.42 && rawProgress <= 0.48;
        if (isHubFlashing) {
          anyHubFlash = true;
        }

        // Target Catching feedback upon arrival
        const isArrived = rawProgress >= 0.94;
        let landingRipple: ActivePlaneView["landingRipple"] = undefined;

        if (isArrived && !triggeredLandings.current.has(p.id)) {
          triggeredLandings.current.add(p.id);

          if (!isToConsole) {
            const targetIcon =
              document.getElementById(`seat-icon-${encodeURIComponent(p.toSeatId)}`) ||
              document.getElementById(`seat-${encodeURIComponent(p.toSeatId)}`);
            if (targetIcon) {
              gsap.killTweensOf(targetIcon);
              gsap
                .timeline()
                .to(targetIcon, {
                  y: 5,
                  scaleX: 1.12,
                  scaleY: 0.88,
                  duration: 0.1 * slowmo,
                  ease: "power2.out",
                })
                .to(targetIcon, {
                  y: 0,
                  scaleX: 1.0,
                  scaleY: 1.0,
                  duration: 0.42 * slowmo,
                  ease: "elastic.out(1.4, 0.35)",
                });
            }
          }
        }

        if (rawProgress >= 0.92) {
          const rippleT = (rawProgress - 0.92) / 0.08;
          landingRipple = {
            x: toX,
            y: toY,
            radius: 8 + rippleT * 26,
            opacity: (1 - rippleT) * 0.8,
          };
        }

        views.push({
          id: p.id,
          x: currPt.x,
          y: currPt.y,
          angleDeg,
          scale3D,
          opacity: planeOpacity,
          color: p.color,
          fullArchD,
          trailD,
          trailOpacity,
          isCrossHarness: p.isCrossHarness,
          hubFlash: isHubFlashing,
          arrived: isArrived,
          landingRipple,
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
        {/* Glow filter for trails and plane */}
        <filter id="plane-glow" x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur in="SourceGraphic" stdDeviation="3" result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>

        <filter id="trail-glow" x="-50%" y="-50%" width="200%" height="200%">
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
              r="22"
              fill="none"
              stroke="#3B82F6"
              strokeWidth="2"
              className="animate-ping"
            />
          )}
        </g>
      )}

      {/* Render Semicircular Dashed Paths and 3D Origami Paper Planes */}
      {activeViews.map((pv) => (
        <g key={pv.id}>
          {/* Ambient full semicircular dashed arch */}
          {pv.fullArchD && (
            <path
              d={pv.fullArchD}
              fill="none"
              stroke={pv.color}
              strokeWidth="1.2"
              strokeDasharray="4 6"
              opacity="0.22"
            />
          )}

          {/* Active bright dashed flight trail */}
          {pv.trailD && (
            <path
              d={pv.trailD}
              fill="none"
              stroke={pv.color}
              strokeWidth="2.2"
              strokeDasharray="6 6"
              opacity={pv.trailOpacity}
              filter="url(#trail-glow)"
            />
          )}

          {/* Landing Ripple Ring */}
          {pv.landingRipple && (
            <circle
              cx={pv.landingRipple.x}
              cy={pv.landingRipple.y}
              r={pv.landingRipple.radius}
              fill="none"
              stroke={pv.color}
              strokeWidth="2"
              opacity={pv.landingRipple.opacity}
            />
          )}

          {/* 3D Folded Origami Paper Plane */}
          <g
            transform={`translate(${pv.x.toFixed(1)}, ${pv.y.toFixed(1)}) rotate(${pv.angleDeg.toFixed(1)}) scale(${pv.scale3D.toFixed(2)})`}
            opacity={pv.opacity}
          >
            {/* Subtle under-wing shadow for depth */}
            <path
              d="M -12 2 L 18 2 L -2 6 Z"
              fill="rgba(0,0,0,0.35)"
              filter="blur(1.5px)"
            />

            {/* Left Wing (Upper / Sunlit facet) */}
            <path
              d="M 18 0 L -12 -8 L -3 0 Z"
              fill={pv.color}
              fillOpacity="0.95"
              stroke="#FFFFFF"
              strokeWidth="0.8"
              strokeLinejoin="round"
            />

            {/* Right Wing (Lower / Shaded facet) */}
            <path
              d="M 18 0 L -12 8 L -3 0 Z"
              fill={pv.color}
              fillOpacity="0.65"
              stroke="#FFFFFF"
              strokeWidth="0.8"
              strokeLinejoin="round"
            />

            {/* Keel fold underside */}
            <path
              d="M 18 0 L -8 0 L -12 4 L 14 0 Z"
              fill="#FFFFFF"
              fillOpacity="0.3"
            />

            {/* Crisp center spine fold */}
            <line
              x1="-12"
              y1="0"
              x2="18"
              y2="0"
              stroke="#FFFFFF"
              strokeWidth="1.2"
              strokeLinecap="round"
            />

            {/* Wingtip micro-glows */}
            <circle cx="-12" cy="-8" r="1" fill="#FFFFFF" opacity="0.9" />
            <circle cx="-12" cy="8" r="1" fill="#FFFFFF" opacity="0.9" />
          </g>
        </g>
      ))}
    </svg>
  );
};
