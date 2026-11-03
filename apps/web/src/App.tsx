import React, { useEffect, useReducer, useRef, useState } from "react";
import { HarnessRail } from "./components/HarnessRail.js";
import { ChatPanel } from "./components/ChatPanel.js";
import { TaskGraph } from "./components/TaskGraph.js";
import { ApprovalInbox } from "./components/ApprovalInbox.js";
import { PacketLayer } from "./components/PacketLayer.js";
import { SettingsDrawer } from "./components/SettingsDrawer.js";
import {
  initialStoreState,
  reduceAction,
  type ChatMessage,
} from "./state/reduce.js";
import { FakeTransport, type SceneName } from "./transport/fake.js";
import { WsTransport } from "./transport/ws.js";
import type { ServerFrame, Transport } from "./transport/types.js";

export const App: React.FC = () => {
  // Query parameters
  const queryParams = new URLSearchParams(
    typeof window !== "undefined" ? window.location.search : ""
  );
  const urlToken = queryParams.get("t");
  const isDemoParam = queryParams.get("demo") === "1";
  const typingParam = queryParams.get("typing");

  // S1-4 & S1-5: Live is the single primary mode; Demo is only enabled if ?demo=1
  const [isDemoMode, setIsDemoMode] = useState<boolean>(isDemoParam);
  const [activeScene, setActiveScene] = useState<SceneName>("single-hop");
  const [isPlaying, setIsPlaying] = useState(true);

  // S1-1: Smooth typing defaults to true, debugging bypass via ?typing=off
  const [smoothTyping] = useState<boolean>(typingParam !== "off");

  const [authExpired, setAuthExpired] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [currentToken, setCurrentToken] = useState<string>(urlToken || "");

  const [state, dispatch] = useReducer(reduceAction, initialStoreState);
  const transportRef = useRef<Transport | null>(null);
  const [thinkingSeconds, setThinkingSeconds] = useState(0);

  // P0-3: Thinking timer ticker
  useEffect(() => {
    let timer: NodeJS.Timeout | undefined;
    if (state.isSubmitting && state.activeRunStartedAt) {
      setThinkingSeconds((Date.now() - state.activeRunStartedAt) / 1000);
      timer = setInterval(() => {
        setThinkingSeconds(
          (Date.now() - (state.activeRunStartedAt || Date.now())) / 1000
        );
      }, 100);
    } else {
      setThinkingSeconds(0);
    }
    return () => {
      if (timer) clearInterval(timer);
    };
  }, [state.isSubmitting, state.activeRunStartedAt]);

  // S1-5: Bootstrap token if not present in URL
  useEffect(() => {
    if (!urlToken && !isDemoMode) {
      const origin =
        typeof window !== "undefined" && window.location.origin
          ? window.location.origin
          : "http://127.0.0.1:53292";

      fetch("/api/bootstrap", { headers: { Origin: origin } })
        .then((res) => {
          if (res.ok) return res.json();
          throw new Error("Bootstrap failed");
        })
        .then((data) => {
          if (data.token) {
            setCurrentToken(data.token);
          }
        })
        .catch(() => {});
    }
  }, [urlToken, isDemoMode]);

  useEffect(() => {
    let transport: Transport;

    if (!isDemoMode) {
      const loc = window.location;
      const wsProtocol = loc.protocol === "https:" ? "wss:" : "ws:";
      const wsHost = loc.host || "127.0.0.1:53292";
      const token = currentToken || urlToken || "auto";
      const wsUrl = `${wsProtocol}//${wsHost}/ws?t=${token}`;
      const wsTransport = new WsTransport(wsUrl);
      wsTransport.onAuthFailed = () => {
        setAuthExpired(true);
      };
      transport = wsTransport;
    } else {
      transport = new FakeTransport(activeScene);
    }

    transportRef.current = transport;

    // P0-1: Clean immutable frame dispatch into reduceAction
    const unsub = transport.onFrame((frame: ServerFrame) => {
      dispatch({ kind: "frame", frame });
    });

    transport.connect();

    return () => {
      unsub();
      transport.disconnect();
    };
  }, [isDemoMode, activeScene, currentToken]);

  const handleSceneChange = (scene: SceneName) => {
    setActiveScene(scene);
    setIsPlaying(true);
    if (transportRef.current instanceof FakeTransport) {
      transportRef.current.reset(scene);
    }
  };

  const handleTogglePlay = () => {
    if (transportRef.current instanceof FakeTransport) {
      if (isPlaying) {
        transportRef.current.pause();
        setIsPlaying(false);
      } else {
        transportRef.current.play();
        setIsPlaying(true);
      }
    }
  };

  const handleStep = () => {
    if (transportRef.current instanceof FakeTransport) {
      setIsPlaying(false);
      transportRef.current.step();
    }
  };

  const handleReset = () => {
    if (transportRef.current instanceof FakeTransport) {
      transportRef.current.reset(activeScene);
      setIsPlaying(true);
    }
  };

  const handleApprovalRespond = (
    approvalId: string,
    optionId: "allow" | "reject"
  ) => {
    transportRef.current?.send({
      v: 1,
      type: "approval",
      payload: { approvalId, optionId },
    });
  };

  const [availableHarnesses, setAvailableHarnesses] = useState<string[]>([
    "claude-code",
    "codex",
    "dsh",
  ]);

  useEffect(() => {
    const origin =
      typeof window !== "undefined" && window.location.origin
        ? window.location.origin
        : "http://127.0.0.1:53292";
    fetch("/api/bootstrap", { headers: { Origin: origin } })
      .then((res) => res.json())
      .then((data) => {
        if (data.harnesses && Array.isArray(data.harnesses) && data.harnesses.length > 0) {
          setAvailableHarnesses(data.harnesses);
        }
      })
      .catch(() => {});
  }, []);

  const handleAddSeat = async (seat: {
    seatId: string;
    harness: string;
    cwd: string;
    role: "lead" | "worker";
    label?: string;
  }) => {
    const token = currentToken || urlToken || "auto";
    const res = await fetch(`/api/seats?t=${token}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(seat),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: "添加座位失败" }));
      throw new Error(err.error || "添加座位失败");
    }
  };

  const handleSetRole = async (seatId: string, role: "lead" | "worker") => {
    const token = currentToken || urlToken || "auto";
    const res = await fetch(`/api/seats/${encodeURIComponent(seatId)}?t=${token}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: "切换角色失败" }));
      throw new Error(err.error || "切换角色失败");
    }
  };

  const handleRemoveSeat = async (seatId: string) => {
    const token = currentToken || urlToken || "auto";
    const res = await fetch(`/api/seats/${encodeURIComponent(seatId)}?t=${token}`, {
      method: "DELETE",
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: "移除席位失败" }));
      throw new Error(err.error || "移除席位失败");
    }
  };

  const handleSendMessage = (text: string) => {
    // P0-2: Immediate local user bubble echo (< 50ms) with S7 clientMsgId
    const clientMsgId = `cmsg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const userMsg: ChatMessage = {
      id: `usr_local_${Date.now()}`,
      clientMsgId,
      sender: "You",
      channel: "user",
      text,
      timestamp: new Date().toISOString().slice(11, 19),
    };
    dispatch({ kind: "local", message: userMsg });

    transportRef.current?.send({
      v: 1,
      type: "send",
      payload: { text, clientMsgId },
    });
  };

  return (
    <div className="flex flex-col h-screen w-screen overflow-hidden bg-[#fafafa] text-[#17191c]">
      {/* Top Console Bar (S1-4: Cleaned to Brand, Seq, and Settings Gear) */}
      <header className="h-14 border-b border-[#d8dbdf] bg-[#ffffff] px-6 flex items-center justify-between shrink-0 select-none z-30">
        {/* Brand */}
        <div className="flex items-center gap-5">
          <div className="flex items-center gap-2.5">
            <span className="w-2.5 h-2.5 bg-[#17191c] inline-block" />
            <span className="font-bold tracking-wider text-xs font-mono text-[#17191c]">
              SWARMDECK · MESH
            </span>
            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#f2f3f4] text-[#6b7280] border border-[#d8dbdf]">
              v0.1-proto
            </span>
          </div>

          {/* S1-6: Hidden Demo Controls (only visible when ?demo=1) */}
          {isDemoMode && (
            <>
              <div className="h-4 w-[1px] bg-[#d8dbdf]" />
              <div className="flex items-center gap-1 bg-[#f2f3f4] p-1 rounded-[4px] border border-[#d8dbdf]">
                {(
                  [
                    ["single-hop", "单跳派活"],
                    ["three-hop", "三跳重试"],
                    ["failure", "审批安全中断"],
                  ] as const
                ).map(([sceneKey, label]) => (
                  <button
                    key={sceneKey}
                    onClick={() => handleSceneChange(sceneKey)}
                    className={`px-2.5 py-1 rounded-[3px] text-xs font-medium transition-all cursor-pointer font-mono ${
                      activeScene === sceneKey
                        ? "bg-white text-[#17191c] shadow-sm font-semibold border border-[#d8dbdf]"
                        : "text-[#43484f] hover:text-[#17191c]"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>

        {/* Right side: Demo playback (if ?demo=1) + Seq Counter + Settings Gear */}
        <div className="flex items-center gap-4">
          {isDemoMode && (
            <div className="flex items-center gap-1.5">
              <button
                onClick={handleTogglePlay}
                className="px-2.5 py-1 rounded-[3px] bg-white hover:bg-[#f2f3f4] border border-[#17191c] text-xs font-mono font-medium text-[#17191c] transition-colors cursor-pointer"
              >
                {isPlaying ? "⏸ 暂停" : "▶ 播放"}
              </button>
              <button
                onClick={handleStep}
                className="px-2.5 py-1 rounded-[3px] bg-white hover:bg-[#f2f3f4] border border-[#d8dbdf] text-xs font-mono font-medium text-[#43484f] hover:text-[#17191c] transition-colors cursor-pointer"
              >
                ⏭ 单步
              </button>
              <button
                onClick={handleReset}
                className="px-2.5 py-1 rounded-[3px] bg-white hover:bg-[#f2f3f4] border border-[#d8dbdf] text-xs font-mono font-medium text-[#43484f] hover:text-[#17191c] transition-colors cursor-pointer"
              >
                ↺ 重置
              </button>
            </div>
          )}

          <div className="flex items-center gap-2 font-mono text-xs">
            <span className="text-[#6b7280]">seq:</span>
            <span className="px-2 py-0.5 rounded-[3px] bg-[#f2f3f4] text-[#15803d] border border-[#d8dbdf] tabular-nums font-bold">
              {state.lastSeq}
            </span>
          </div>

          <div className="h-4 w-[1px] bg-[#d8dbdf]" />

          {/* S1-4: Settings Gear Button */}
          <button
            onClick={() => setIsSettingsOpen(true)}
            className="p-1.5 rounded-[4px] hover:bg-[#f2f3f4] text-[#43484f] hover:text-[#17191c] border border-transparent hover:border-[#d8dbdf] transition-all cursor-pointer text-sm"
            title="Harness 设置与版本同步"
          >
            ⚙
          </button>
        </div>
      </header>

      {/* F2-5: Auth Expired Notice Banner */}
      {authExpired && (
        <div className="bg-[#EF4444]/20 border-b border-[#EF4444]/40 px-6 py-2 text-xs font-mono text-[#FCA5A5] flex items-center justify-between z-50">
          <span className="flex items-center gap-2">
            <span>⚠️</span> 连接已失效（Token 过期或未授权），请刷新页面重新获取连接
          </span>
          <button
            onClick={() => window.location.reload()}
            className="px-2.5 py-1 rounded bg-[#EF4444] text-white text-[11px] font-semibold hover:bg-[#DC2626] cursor-pointer"
          >
            刷新页面
          </button>
        </div>
      )}

      {/* Main 3-Column Layout */}
      <main className="flex-1 flex flex-col md:flex-row overflow-hidden relative">
        <HarnessRail
          seats={state.seats}
          availableHarnesses={availableHarnesses}
          onAddSeat={handleAddSeat}
          onSetRole={handleSetRole}
          onRemoveSeat={handleRemoveSeat}
        />
        <ChatPanel
          messages={state.messages}
          subThreads={state.subThreads}
          smoothTyping={smoothTyping}
          isSubmitting={state.isSubmitting}
          thinkingSeconds={thinkingSeconds}
          onSendMessage={handleSendMessage}
        />
        <TaskGraph tasks={state.tasks} />

        {/* Dynamic Motion Layer */}
        <PacketLayer packets={state.packets} />

        {/* Approval Modal */}
        <ApprovalInbox
          approval={state.activeApproval}
          onRespond={handleApprovalRespond}
          onClose={() =>
            state.activeApproval &&
            handleApprovalRespond(state.activeApproval.approvalId, "reject")
          }
        />

        {/* S1-4: Settings Drawer */}
        <SettingsDrawer
          isOpen={isSettingsOpen}
          onClose={() => setIsSettingsOpen(false)}
          token={currentToken || urlToken || undefined}
        />
      </main>
    </div>
  );
};
