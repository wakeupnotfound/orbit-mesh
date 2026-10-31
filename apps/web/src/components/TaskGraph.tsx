import React from "react";
import type { TaskView } from "../transport/types.js";

interface TaskGraphProps {
  tasks: Record<string, TaskView>;
  onSelectTask?: (taskId: string) => void;
}

const STATE_CONFIG: Record<
  string,
  { label: string; text: string; bg: string; border: string }
> = {
  queued: {
    label: "QUEUED",
    text: "#8D96A5",
    bg: "rgba(141, 150, 165, 0.12)",
    border: "rgba(141, 150, 165, 0.25)",
  },
  running: {
    label: "RUNNING",
    text: "#10B981",
    bg: "rgba(16, 185, 129, 0.12)",
    border: "rgba(16, 185, 129, 0.35)",
  },
  done: {
    label: "DONE",
    text: "#3B82F6",
    bg: "rgba(59, 130, 246, 0.12)",
    border: "rgba(59, 130, 246, 0.35)",
  },
  failed: {
    label: "FAILED",
    text: "#EF4444",
    bg: "rgba(239, 68, 68, 0.12)",
    border: "rgba(239, 68, 68, 0.35)",
  },
  cancelled: {
    label: "CANCELLED",
    text: "#F59E0B",
    bg: "rgba(245, 158, 11, 0.12)",
    border: "rgba(245, 158, 11, 0.35)",
  },
  timeout: {
    label: "TIMEOUT",
    text: "#EC4899",
    bg: "rgba(236, 72, 153, 0.12)",
    border: "rgba(236, 72, 153, 0.35)",
  },
};

export const TaskGraph: React.FC<TaskGraphProps> = ({
  tasks,
  onSelectTask,
}) => {
  const taskList = Object.values(tasks);

  return (
    <aside className="w-full lg:w-[320px] shrink-0 border-l border-[#1E2430] bg-[#12161F] flex flex-col h-full overflow-y-auto">
      <div className="p-4 border-b border-[#1E2430] flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="w-2.5 h-2.5 rounded-sm bg-[#A855F7] shadow-[0_0_8px_rgba(168,85,247,0.6)]" />
          <h2 className="text-xs font-semibold uppercase tracking-wider text-[#8D96A5]">
            Task Delegation Graph
          </h2>
        </div>
        <span className="text-[11px] font-mono text-[#555F71] tabular-nums">
          {taskList.length} tasks
        </span>
      </div>

      <div className="p-3 space-y-3 flex-1">
        {taskList.length === 0 ? (
          <div className="p-4 text-xs text-[#555F71] text-center font-mono">
            No dispatched tasks
          </div>
        ) : (
          taskList.map((task) => {
            const isSubtask = Boolean(task.parentTaskId);
            const stateCfg = STATE_CONFIG[task.state] ?? STATE_CONFIG["queued"]!;

            return (
              <div
                key={task.taskId}
                id={`task-${task.taskId}`}
                onClick={() => onSelectTask?.(task.taskId)}
                className={`rounded-lg p-3.5 bg-[#181E29] border transition-all cursor-pointer ${
                  isSubtask ? "ml-4 border-l-2 border-l-[#A855F7]" : "border-[#1E2430]"
                } hover:border-[#2E384D]`}
              >
                <div className="flex items-center justify-between gap-2 mb-2">
                  <span className="text-[10px] font-mono text-[#8D96A5]">
                    {task.taskId}
                  </span>
                  <span
                    className="text-[9px] font-mono font-bold uppercase px-1.5 py-0.5 rounded border"
                    style={{
                      color: stateCfg.text,
                      backgroundColor: stateCfg.bg,
                      borderColor: stateCfg.border,
                    }}
                  >
                    {stateCfg.label}
                  </span>
                </div>

                <div className="text-xs font-medium text-[#E1E4EA] mb-2 leading-snug">
                  {task.goal}
                </div>

                <div className="flex items-center gap-2 text-[10px] font-mono text-[#555F71]">
                  <span className="truncate max-w-[100px]" title={task.from}>
                    {task.from.split("/").pop()}
                  </span>
                  <span>→</span>
                  <span
                    className="truncate max-w-[100px] text-[#93C5FD]"
                    title={task.to}
                  >
                    {task.to.split("/").pop()}
                  </span>
                </div>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
};
