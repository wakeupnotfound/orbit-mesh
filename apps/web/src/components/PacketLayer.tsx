import React, { useEffect, useRef, useState } from "react";
import { gsap } from "gsap";
import type { PacketAnimation } from "../state/reduce.js";

interface PacketLayerProps {
  packets: PacketAnimation[];
}

interface PlaneInstance {
  x: number;
  y: number;
  angle: number;
  scale: number;
  opacity: number;
}

interface SpeedLine {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  opacity: number;
}

interface RippleRing {
  id: string;
  cx: number;
  cy: number;
  r: number;
  color: string;
  opacity: number;
}

interface ActivePlaneView {
  id: string;
  kind: "dispatch" | "return";
  main: PlaneInstance;
  g1?: PlaneInstance; // 3级残影 1
  g2?: PlaneInstance; // 3级残影 2
  speedLines: SpeedLine[];
  guideD: string;
  trailD: string;
  haloD: string;
  strokeColor: string;
  strokeDashoffset: number;
  pathLength: number;
  isCrossHarness: boolean;
  hubFlash: boolean;
}

// SwarmDeck: S曲线缓动求解器 cubic-bezier(0.55, 0.03, 0.42, 0.97)
function bezier(x1: number, y1: number, x2: number, y2: number) {
  function fx1(t: number) {
    const u = 1 - t;
    return 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t;
  }
  function fy1(t: number) {
    const u = 1 - t;
    return 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t;
  }
  return function (x: number): number {
    let lo = 0;
    let hi = 1;
    let t = x;
    for (let i = 0; i < 24; i++) {
      t = (lo + hi) / 2;
      if (fx1(t) < x) lo = t;
      else hi = t;
    }
    return fy1(t);
  };
}

const EASE_FLIGHT = bezier(0.55, 0.03, 0.42, 0.97);

// 气流微幅颤动包络窗
function wobWin(e: number): number {
  if (e < 0.12 || e > 0.85) return 0;
  if (e < 0.25) return (e - 0.12) / 0.13;
  if (e > 0.72) return (0.85 - e) / 0.13;
  return 1;
}

// 节点上方对话气泡
function triggerSay(nodeEl: HTMLElement, text: string) {
  const old = nodeEl.querySelector(".orbit-say");
  if (old) old.remove();
  const r = nodeEl.getBoundingClientRect();
  const b = document.createElement("span");
  const isNearTop = r.top < 150;
  b.className = `orbit-say ${isNearTop ? "flip" : ""}`;
  b.textContent = text;
  nodeEl.appendChild(b);
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      b.classList.add("show");
    });
  });
  setTimeout(() => {
    b.classList.remove("show");
    setTimeout(() => {
      if (b.parentNode) b.remove();
    }, 240);
  }, 1800);
}

// 投掷方手势：预摆 (-12°) → 挥出 (+11°) → 弹簧回正
function runThrowGesture(
  nodeEl: HTMLElement,
  dir: number,
  onRelease: () => void,
  slowmo: number
) {
  const badge =
    nodeEl.querySelector<HTMLElement>(".badge") ||
    nodeEl.querySelector<HTMLElement>("[id^='seat-icon-']") ||
    nodeEl;

  const D1 = 0.16 * slowmo;
  const D2 = 0.14 * slowmo;
  const D3 = 0.26 * slowmo;

  gsap.killTweensOf([badge, nodeEl]);
  const tl = gsap.timeline();

  tl.to(
    badge,
    {
      rotation: -12 * dir,
      x: -3 * dir,
      y: 1.5,
      duration: D1,
      ease: "power2.in",
    },
    0
  )
    .to(
      nodeEl,
      {
        rotation: -1.4 * dir,
        duration: D1,
        ease: "power2.in",
      },
      0
    )
    .to(badge, {
      rotation: 11 * dir,
      x: 4 * dir,
      y: -1,
      duration: D2,
      ease: "power2.out",
      onComplete: onRelease,
    })
    .to(
      nodeEl,
      {
        rotation: 1.2 * dir,
        duration: D2,
        ease: "power2.out",
      },
      "<"
    )
    .to(badge, {
      rotation: 0,
      x: 0,
      y: 0,
      duration: D3,
      ease: "elastic.out(1.4, 0.4)",
    })
    .to(
      nodeEl,
      {
        rotation: 0,
        duration: D3,
        ease: "elastic.out(1.4, 0.4)",
      },
      "<"
    );
}

export const PacketLayer: React.FC<PacketLayerProps> = ({ packets }) => {
  const [activeViews, setActiveViews] = useState<ActivePlaneView[]>([]);
  const [ripples, setRipples] = useState<RippleRing[]>([]);
  const [hubFlashActive, setHubFlashActive] = useState(false);

  const triggeredThrows = useRef<Set<string>>(new Set());
  const triggeredReleases = useRef<Set<string>>(new Set());
  const triggeredPreTilts = useRef<Set<string>>(new Set());
  const triggeredLandings = useRef<Set<string>>(new Set());

  useEffect(() => {
    let animId: number;

    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    // F3-5: ?slowmo=3 支持慢放细品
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

      const visiblePackets = packets.slice(-8);

      for (let pIdx = 0; pIdx < visiblePackets.length; pIdx++) {
        const p = visiblePackets[pIdx]!;
        const staggeredStart = p.startedAt + pIdx * 60;
        const elapsed = now - staggeredStart;

        const effectiveDurationMs = p.durationMs * slowmo;

        if (elapsed < 0) continue;
        if (elapsed > effectiveDurationMs + 400) continue;

        const isReturn = p.type === "return";
        const dir = isReturn ? -1 : 1;

        // 1. 获取起止点坐标
        let fromX = window.innerWidth * 0.5;
        let fromY = window.innerHeight * 0.9;
        const isFromConsole =
          p.fromSeatId === "agent://user/console" || p.fromSeatId.includes("console");

        let fromEl: HTMLElement | null = null;
        if (isFromConsole) {
          // F4-#6: Specific lookup for composer input, avoiding folded sidebar forms
          const compInput = document.getElementById("composer-input");
          const rect = compInput ? compInput.getBoundingClientRect() : null;
          if (compInput && rect && rect.width > 0 && rect.height > 0) {
            fromEl = compInput;
            fromX = rect.left + rect.width / 2;
            fromY = rect.top;
          } else {
            // Fallback to bottom center of viewport
            fromX = window.innerWidth * 0.55;
            fromY = window.innerHeight - 70;
          }
        } else {
          fromEl =
            document.getElementById(`seat-${encodeURIComponent(p.fromSeatId)}`) ||
            document.getElementById(`seat-icon-${encodeURIComponent(p.fromSeatId)}`);
          if (fromEl) {
            const b =
              fromEl.querySelector(".badge") ||
              fromEl.querySelector("[id^='seat-icon-']") ||
              fromEl;
            const rect = b.getBoundingClientRect();
            fromX = isReturn ? rect.left : rect.right;
            fromY = rect.top + rect.height / 2;
          }
        }

        let toX = window.innerWidth * 0.85;
        let toY = window.innerHeight * 0.4;
        const isToConsole =
          p.toSeatId === "agent://user/console" || p.toSeatId.includes("console");

        let toEl: HTMLElement | null = null;
        if (isToConsole) {
          // F4-#6: Specific lookup for composer input
          const compInput = document.getElementById("composer-input");
          const rect = compInput ? compInput.getBoundingClientRect() : null;
          if (compInput && rect && rect.width > 0 && rect.height > 0) {
            toEl = compInput;
            toX = rect.left + rect.width / 2;
            toY = rect.top;
          } else {
            toX = window.innerWidth * 0.55;
            toY = window.innerHeight - 70;
          }
        } else {
          toEl =
            document.getElementById(`seat-${encodeURIComponent(p.toSeatId)}`) ||
            document.getElementById(`seat-icon-${encodeURIComponent(p.toSeatId)}`);
          if (toEl) {
            const b =
              toEl.querySelector(".badge") ||
              toEl.querySelector("[id^='seat-icon-']") ||
              toEl;
            const rect = b.getBoundingClientRect();
            toX = isReturn ? rect.right : rect.left;
            toY = rect.top + rect.height / 2;
          }
        }

        // 2. 触发投掷手势与出发台词 (Throw Gesture & Speech Bubble)
        if (!triggeredThrows.current.has(p.id)) {
          triggeredThrows.current.add(p.id);

          if (fromEl) {
            const targetLabel =
              toEl?.getAttribute("data-label") ||
              toEl?.querySelector(".nt")?.textContent?.split("\n")[0] ||
              p.toSeatId.split("/").pop();

            if (isReturn) {
              triggerSay(fromEl, "完成交付，回传结果");
            } else {
              triggerSay(fromEl, `${targetLabel || "子 Agent"}，该干活了`);
            }

            runThrowGesture(
              fromEl,
              dir,
              () => {
                triggeredReleases.current.add(p.id);
              },
              slowmo
            );
          } else {
            triggeredReleases.current.add(p.id);
          }
        }

        // 3. 计算二次贝塞尔拱高 (SwarmDeck 拱高算法)
        const dx = toX - fromX;
        const dy = toY - fromY;
        const chord = Math.sqrt(dx * dx + dy * dy);
        const mid = { x: fromX + dx / 2, y: fromY + dy / 2 };
        const head = Math.max(25, mid.y - 14);

        // P2-3 & F4-#6: 拱高基于 chord * 0.34 与头部余量限幅，保证长距离竖飞不削平且顶高不飞出视口(min Y >= 60)
        const apex = Math.max(24, Math.min(chord * 0.34, head * 0.8, 220));
        const cpY = Math.max(60, mid.y - 2 * apex);
        const cp = { x: mid.x, y: cpY };

        const d = `M${fromX.toFixed(1)},${fromY.toFixed(1)} Q${cp.x.toFixed(1)},${cp.y.toFixed(1)} ${toX.toFixed(1)},${toY.toFixed(1)}`;

        // 预估弧长
        const chordLength = Math.max(chord * 1.08, chord + apex * 0.6);

        // 4. 飞行插值与姿态计算
        const rawProgress = Math.min(1, Math.max(0, elapsed / effectiveDurationMs));
        const e = EASE_FLIGHT(rawProgress);

        const getPt = (prog: number) => {
          const u = 1 - prog;
          const px = u * u * fromX + 2 * u * prog * cp.x + prog * prog * toX;
          const py = u * u * fromY + 2 * u * prog * cp.y + prog * prog * toY;
          const tx = 2 * u * (cp.x - fromX) + 2 * prog * (toX - cp.x);
          const ty = 2 * u * (cp.y - fromY) + 2 * prog * (toY - cp.y);
          const ang =
            (Math.atan2(ty, tx) * 180) / Math.PI +
            Math.sin(prog * Math.PI * 3.2) * 2.6 * wobWin(prog);

          let sc = 0.95;
          let op = 1.0;
          if (prog < 0.15) {
            sc *= 0.62 + 0.4 * (prog / 0.15);
          } else if (prog < 0.88) {
            sc *= 1.02 + 0.05 * ((prog - 0.15) / 0.73);
          } else {
            // P2-2: 落地收缩吸收进卡片，机身不硬压文字
            const kk = (prog - 0.88) / 0.12;
            sc *= 1.07 - 0.38 * kk;
            op = Math.max(0, 1 - kk * 0.95);
          }

          return { x: px, y: py, angle: ang, scale: sc, opacity: op };
        };

        const mainPlane = getPt(e);

        // 三级残影 (Ghosts)
        let g1: PlaneInstance | undefined;
        let g2: PlaneInstance | undefined;
        if (e - 0.06 > 0) {
          const p1 = getPt(e - 0.06);
          g1 = { ...p1, opacity: 0.3 * p1.opacity };
        }
        if (e - 0.12 > 0) {
          const p2 = getPt(e - 0.12);
          g2 = { ...p2, opacity: 0.15 * p2.opacity };
        }

        // 三道速度线 (Speed lines at launch)
        const speedLines: SpeedLine[] = [];
        if (rawProgress < 0.22) {
          const kk = rawProgress / 0.22;
          for (let i = 0; i < 3; i++) {
            speedLines.push({
              x1: fromX - dir * (8 + i * 7),
              y1: fromY + (i - 1) * 4.5,
              x2: fromX - dir * (15 + i * 7 + kk * 16),
              y2: fromY + (i - 1) * 4.5,
              opacity: 0.55 * (1 - kk),
            });
          }
        }

        // 接机预备微倾 (Anticipation at 60%)
        if (rawProgress >= 0.58 && !triggeredPreTilts.current.has(p.id)) {
          triggeredPreTilts.current.add(p.id);
          if (toEl && !reducedMotion) {
            const tb =
              toEl.querySelector<HTMLElement>(".badge") ||
              toEl.querySelector<HTMLElement>("[id^='seat-icon-']");
            if (tb) {
              gsap.to(tb, {
                rotation: dir > 0 ? -5 : 5,
                x: dir > 0 ? -2 : 2,
                duration: 0.22 * slowmo,
                ease: "power2.out",
              });
            }
          }
        }

        // 中央 Hub 节点闪烁
        const isHubFlashing = p.isCrossHarness && rawProgress >= 0.42 && rawProgress <= 0.48;
        if (isHubFlashing) {
          anyHubFlash = true;
        }

        // 5. 命中着陆 (Hit & Catch Arrival)
        if (rawProgress >= 0.95 && !triggeredLandings.current.has(p.id)) {
          triggeredLandings.current.add(p.id);

          if (toEl) {
            // 对话气泡回复
            if (isReturn) {
              triggerSay(toEl, "收到结果，开始复核");
              toEl.classList.remove("recv-flash");
              void toEl.offsetWidth;
              toEl.classList.add("recv-flash");
              setTimeout(() => toEl?.classList.remove("recv-flash"), 600);
            } else {
              triggerSay(toEl, "收到，开始处理");
              toEl.classList.remove("node-bounce");
              void toEl.offsetWidth;
              toEl.classList.add("node-bounce");
              setTimeout(() => toEl?.classList.remove("node-bounce"), 350);
            }

            // 接收方徽章回正
            const tb =
              toEl.querySelector<HTMLElement>(".badge") ||
              toEl.querySelector<HTMLElement>("[id^='seat-icon-']");
            if (tb) {
              gsap.to(tb, {
                rotation: 0,
                x: 0,
                duration: 0.24 * slowmo,
                ease: "elastic.out(1.2, 0.4)",
              });
            }

            // 双层涟漪冲击波
            const rippleColor = isReturn ? "#15803D" : "#3B82F6";
            const ripId = `rip_${p.id}_${Date.now()}`;

            setRipples((prev) => [
              ...prev,
              { id: ripId + "_1", cx: toX, cy: toY, r: 4, color: rippleColor, opacity: 0.6 },
            ]);

            setTimeout(() => {
              setRipples((prev) => [
                ...prev,
                { id: ripId + "_2", cx: toX, cy: toY, r: 4, color: rippleColor, opacity: 0.35 },
              ]);
            }, 130 * slowmo);
          }
        }

        views.push({
          id: p.id,
          kind: isReturn ? "return" : "dispatch",
          main: mainPlane,
          g1,
          g2,
          speedLines,
          guideD: d,
          trailD: d,
          haloD: d,
          strokeColor: isReturn ? "#10B981" : "#3B82F6",
          strokeDashoffset: chordLength * (1 - e),
          pathLength: chordLength,
          isCrossHarness: p.isCrossHarness,
          hubFlash: isHubFlashing,
        });
      }

      setHubFlashActive(anyHubFlash);
      setActiveViews(views);

      // 涟漪扩散更新
      setRipples((prev) =>
        prev
          .map((r) => ({ ...r, r: r.r + 0.65, opacity: r.opacity - 0.016 }))
          .filter((r) => r.opacity > 0)
      );

      if (packets.length > 0 || ripples.length > 0) {
        animId = requestAnimationFrame(tick);
      }
    };

    animId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(animId);
  }, [packets, ripples.length]);

  return (
    <svg
      className="packet-layer fixed inset-0 w-full h-full pointer-events-none z-40 overflow-visible"
      aria-hidden="true"
    >
      <defs>
        {/* SwarmDeck 阴影滤镜 */}
        <filter id="pshadow" x="-40%" y="-40%" width="180%" height="180%">
          <feDropShadow
            dx="2"
            dy="3.5"
            stdDeviation="2"
            floodColor="#000000"
            floodOpacity="0.45"
          />
        </filter>
      </defs>

      {/* Central Mesh Hub indicator (only flashes during active cross-harness transit) */}
      {activeViews.some((v) => v.isCrossHarness && v.hubFlash) && (
        <g
          transform={`translate(${window.innerWidth * 0.5}, ${window.innerHeight * 0.35})`}
          className="transition-all duration-150"
        >
          <circle
            r="7"
            fill="#ffffff"
            stroke="#0e7569"
            strokeWidth="2"
            className="shadow-[0_0_16px_rgba(14,117,105,0.6)]"
          />
          <circle
            r="20"
            fill="none"
            stroke="#0e7569"
            strokeWidth="1.5"
            className="animate-ping"
          />
        </g>
      )}

      {/* 渲染所有处于活动状态的航线与纸飞机 */}
      {activeViews.map((pv) => {
        const isReturn = pv.kind === "return";
        const ink = isReturn ? "#059669" : "#1E293B";
        const fold = isReturn ? "#10B981" : "#64748B";
        const fA = isReturn ? "#ECFDF5" : "#FFFFFF"; // 远翼阳面
        const fB = isReturn ? "#D1FAE5" : "#E2E8F0"; // 近翼背阴面
        const cK = isReturn ? "#A7F3D0" : "#CBD5E1"; // 龙骨底面

        return (
          <g key={pv.id}>
            {/* 1. 计划航线虚线导轨 (预先铺设微光虚线) */}
            <path
              d={pv.guideD}
              fill="none"
              stroke="#b9bec4"
              strokeWidth="1"
              strokeDasharray="3 6"
              opacity="0.25"
            />

            {/* 2. 随行动态虚线航迹 (消退长实线，改用 0.35 柔和虚线) */}
            <path
              d={pv.trailD}
              fill="none"
              stroke={pv.strokeColor}
              strokeWidth="1.5"
              strokeDasharray="4 6"
              strokeDashoffset={pv.strokeDashoffset}
              opacity="0.35"
            />

            {/* 3. 出手初段速度线 */}
            {pv.speedLines.map((sl, i) => (
              <line
                key={i}
                x1={sl.x1}
                y1={sl.y1}
                x2={sl.x2}
                y2={sl.y2}
                stroke="#64748B"
                strokeWidth="1.2"
                opacity={sl.opacity}
              />
            ))}

            {/* 4. 残影 2 (三级残影，透明度 0.15) */}
            {pv.g2 && (
              <g
                transform={`translate(${pv.g2.x.toFixed(1)},${pv.g2.y.toFixed(1)}) rotate(${pv.g2.angle.toFixed(1)}) scale(${pv.g2.scale.toFixed(3)})`}
                opacity={pv.g2.opacity}
              >
                <g transform="translate(-20,-17)">
                  <polygon points="51,16 18,31 16,14" fill={cK} stroke={ink} strokeWidth="1" />
                  <polygon points="51,16 2,5 16,14" fill={fA} stroke={ink} strokeWidth="1" />
                  <polygon points="51,16 16,14 8,23" fill={fB} stroke={ink} strokeWidth="1" />
                </g>
              </g>
            )}

            {/* 5. 残影 1 (二级残影，透明度 0.3) */}
            {pv.g1 && (
              <g
                transform={`translate(${pv.g1.x.toFixed(1)},${pv.g1.y.toFixed(1)}) rotate(${pv.g1.angle.toFixed(1)}) scale(${pv.g1.scale.toFixed(3)})`}
                opacity={pv.g1.opacity}
              >
                <g transform="translate(-20,-17)">
                  <polygon points="51,16 18,31 16,14" fill={cK} stroke={ink} strokeWidth="1" />
                  <polygon points="51,16 2,5 16,14" fill={fA} stroke={ink} strokeWidth="1" />
                  <polygon points="51,16 16,14 8,23" fill={fB} stroke={ink} strokeWidth="1" />
                </g>
              </g>
            )}

            {/* 6. 主 2.5D 折纸纸飞机 (带柔和投影) */}
            <g
              transform={`translate(${pv.main.x.toFixed(1)},${pv.main.y.toFixed(1)}) rotate(${pv.main.angle.toFixed(1)}) scale(${pv.main.scale.toFixed(3)})`}
              opacity={pv.main.opacity}
            >
              <g transform="translate(-20,-17)" filter="url(#pshadow)">
                {/* 龙骨折面 (cK) */}
                <polygon
                  points="51,16 18,31 16,14"
                  fill={cK}
                  stroke={ink}
                  strokeWidth="1.1"
                  strokeLinejoin="round"
                />
                {/* 远翼阳面 (fA 最亮) */}
                <polygon
                  points="51,16 2,5 16,14"
                  fill={fA}
                  stroke={ink}
                  strokeWidth="1.1"
                  strokeLinejoin="round"
                />
                {/* 近翼背阴面 (fB 适度阴影) */}
                <polygon
                  points="51,16 16,14 8,23"
                  fill={fB}
                  stroke={ink}
                  strokeWidth="1.1"
                  strokeLinejoin="round"
                />
                {/* 龙骨折痕脊线 */}
                <line
                  x1="51"
                  y1="16"
                  x2="16"
                  y2="14"
                  stroke={fold}
                  strokeWidth="0.9"
                  opacity="0.8"
                />
              </g>
            </g>
          </g>
        );
      })}

      {/* 7. 双层命中波纹 (Landing Ripples) */}
      {ripples.map((rip) => (
        <circle
          key={rip.id}
          cx={rip.cx}
          cy={rip.cy}
          r={rip.r}
          fill="none"
          stroke={rip.color}
          strokeWidth="1.5"
          opacity={Math.max(0, rip.opacity)}
        />
      ))}
    </svg>
  );
};
