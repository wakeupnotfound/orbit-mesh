import React, { useEffect, useReducer, useRef, useState } from "react";
import { HarnessRail } from "./components/HarnessRail.js";
import { ChatPanel } from "./components/ChatPanel.js";
import { TaskGraph } from "./components/TaskGraph.js";
import { ApprovalInbox } from "./components/ApprovalInbox.js";
import { PacketLayer } from "./components/PacketLayer.js";
import { initialStoreState, reduceEvent } from "./state/reduce.js";
import { FakeTransport, type SceneName } from "./transport/fake.js";
import type { ServerFrame } from "./transport/types.js";

export const App: React.FC = () => {
  const [activeScene, setActiveScene] = useState<SceneName>("single-hop");
  const [isPlaying, setIsPlaying] = useState(true);
  const [state, dispatch] = useReducer(reduceEvent, initialStoreState);
  const transportRef = useRef<FakeTransport | null>(null);

  useEffect(() => {
    const transport = new FakeTransport(activeScene);
    transportRef.current = transport;

    const unsub = transport.onFrame((frame: ServerFrame) => {
      if (frame.type === "event") {
        dispatch({ ...frame.payload, seq: frame.seq });
      } else if (frame.type === "snapshot") {
        // Hydrate initial snapshot
        const seatsMap = Object.fromEntries(
          frame.payload.seats.map((s) => [s.seatId, s])
        );
        const tasksMap = Object.fromEntries(
          frame.payload.tasks.map((t) => [t.taskId, t])
        );
        // Dispatch synthetic snapshot event or initialize
        dispatch({
          type: "seat.ready",
          seatId: frame.payload.seats[0]?.seatId ?? "agent://codex/lead",
          seq: frame.seq,
        } as any);

        // Update seats and tasks in state directly
        state.seats = seatsMap;
        state.tasks = tasksMap;
        state.messages = [];
        state.packets = [];
      }
    });

    transport.connect();

    return () => {
      unsub();
      transport.disconnect();
    };
  }, [activeScene]);

  const handleSceneChange = (scene: SceneName) => {
    setActiveScene(scene);
    setIsPlaying(true);
    transportRef.current?.reset(scene);
  };

  const handleTogglePlay = () => {
    if (isPlaying) {
      transportRef.current?.pause();
      setIsPlaying(false);
    } else {
      transportRef.current?.play();
      setIsPlaying(true);
    }
  };

  const handleStep = () => {
    setIsPlaying(false);
    transportRef.current?.step();
  };

  const handleReset = () => {
    transportRef.current?.reset(activeScene);
    setIsPlaying(true);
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

  const handleSendMessage = (text: string) => {
    transportRef.current?.send({
      v: 1,
      type: "send",
      payload: { text },
    });
  };

  return (
    <div className="flex flex-col h-screen w-screen overflow-hidden bg-[#0B0E14] text-[#E1E4EA]">
      {/* Top Console Bar */}
      <header className="h-14 border-b border-[#1E2430] bg-[#12161F] px-6 flex items-center justify-between shrink-0 select-none z-30">
        {/* Brand & Status */}
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-2.5">
            <div className="w-3.5 h-3.5 rounded bg-gradient-to-tr from-[#3B82F6] to-[#10B981] shadow-[0_0_12px_rgba(59,130,246,0.5)]" />
            <span className="font-bold tracking-wider text-sm font-mono bg-gradient-to-r from-white to-[#8D96A5] bg-clip-text text-transparent">
              ORBIT MESH
            </span>
            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#181E29] text-[#555F71] border border-[#1E2430]">
              v0.1-proto
            </span>
          </div>

          <div className="h-4 w-[1px] bg-[#1E2430]" />

          {/* Scene Selector */}
          <div className="flex items-center gap-1.5 bg-[#0B0E14] p-1 rounded-lg border border-[#1E2430]">
            {(
              [
                ["single-hop", "单跳派活 (12s)"],
                ["three-hop", "三跳重构 (重试)"],
                ["failure", "审批拒绝 (离线)"],
              ] as const
            ).map(([sceneKey, label]) => (
              <button
                key={sceneKey}
                onClick={() => handleSceneChange(sceneKey)}
                className={`px-3 py-1 rounded text-xs font-medium transition-all cursor-pointer ${
                  activeScene === sceneKey
                    ? "bg-[#252D3D] text-[#E1E4EA] shadow-sm font-semibold"
                    : "text-[#8D96A5] hover:text-[#E1E4EA]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Playback Controls & Stats */}
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-2">
            <button
              onClick={handleTogglePlay}
              className="px-3 py-1 rounded bg-[#181E29] hover:bg-[#252D3D] border border-[#1E2430] text-xs font-medium text-[#E1E4EA] transition-colors cursor-pointer"
            >
              {isPlaying ? "⏸ 暂停" : "▶ 播放"}
            </button>
            <button
              onClick={handleStep}
              className="px-3 py-1 rounded bg-[#181E29] hover:bg-[#252D3D] border border-[#1E2430] text-xs font-medium text-[#8D96A5] hover:text-[#E1E4EA] transition-colors cursor-pointer"
            >
              ⏭ 单步
            </button>
            <button
              onClick={handleReset}
              className="px-3 py-1 rounded bg-[#181E29] hover:bg-[#252D3D] border border-[#1E2430] text-xs font-medium text-[#8D96A5] hover:text-[#E1E4EA] transition-colors cursor-pointer"
            >
              ↺ 重置
            </button>
          </div>

          <div className="h-4 w-[1px] bg-[#1E2430]" />

          <div className="flex items-center gap-2 font-mono text-xs">
            <span className="text-[#555F71]">seq:</span>
            <span className="px-2 py-0.5 rounded bg-[#181E29] text-[#10B981] border border-[#1E2430] tabular-nums font-bold">
              {state.lastSeq}
            </span>
          </div>
        </div>
      </header>

      {/* Main 3-Column Layout */}
      <main className="flex-1 flex flex-col md:flex-row overflow-hidden relative">
        <HarnessRail seats={state.seats} />
        <ChatPanel
          messages={state.messages}
          onSendMessage={handleSendMessage}
        />
        <TaskGraph tasks={state.tasks} />

        {/* Dynamic Motion Layer */}
        <PacketLayer packets={state.packets} />

        {/* Approval Modal */}
        <ApprovalInbox
          approval={state.activeApproval}
          onRespond={handleApprovalRespond}
          onClose={() => state.activeApproval && handleApprovalRespond(state.activeApproval.approvalId, "reject")}
        />
      </main>
    </div>
  );
};
