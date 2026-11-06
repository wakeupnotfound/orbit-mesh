import React from "react";
import { GitFork } from "lucide-react";
import { Icon } from "./Icon.js";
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
    text: "#43484f",
    bg: "#f2f3f4",
    border: "#d8dbdf",
  },
  running: {
    label: "RUNNING",
    text: "#b45309",
    bg: "#fef3c7",
    border: "#fde68a",
  },
  done: {
    label: "DONE",
    text: "#15803d",
    bg: "#dcfce7",
    border: "#bbf7d0",
  },
  failed: {
    label: "FAILED",
    text: "#b91c1c",
    bg: "#fee2e2",
    border: "#fecaca",
  },
  cancelled: {
    label: "CANCELLED",
    text: "#c2410c",
    bg: "#ffedd5",
    border: "#fed7aa",
  },
  timeout: {
    label: "TIMEOUT",
    text: "#be185d",
    bg: "#fdf2f8",
    border: "#fbcfe8",
  },
};

export const TaskGraph: React.FC<TaskGraphProps> = ({
  tasks,
  onSelectTask,
}) => {
  const taskList = Object.values(tasks);

  return (
    <aside className="w-full lg:w-[320px] shrink-0 border-l border-[#d8dbdf] bg-[#f2f3f4] flex flex-col h-full overflow-y-auto select-none">
      <div className="p-4 border-b border-[#d8dbdf] flex items-center justify-between bg-[#f2f3f4]">
        <div className="flex items-center gap-2">
          <Icon icon={GitFork} size={12} className="text-[#17191c]" />
          <h2 className="text-xs font-semibold uppercase tracking-wider text-[#17191c] font-mono">
            03 TASKS
          </h2>
        </div>
        <span className="text-[11px] font-mono text-[#6b7280] tabular-nums">
          {taskList.length} tasks
        </span>
      </div>

      <div className="p-3 space-y-3 flex-1">
        {taskList.length === 0 ? (
          <div className="p-4 text-xs text-[#6b7280] text-center font-mono">
            暂无派发任务
          </div>
        ) : (
          taskList.map((task) => {
            const isSubtask = Boolean(task.parentTaskId);
            const stateCfg = STATE_CONFIG[task.state] ?? STATE_CONFIG["queued"]!;

            return (
              <div key={task.taskId} className="relative">
                {isSubtask && (
                  <div className="absolute -left-2 top-[-14px] w-6 h-[38px] pointer-events-none">
                    <svg className="w-full h-full" viewBox="0 0 24 38" fill="none">
                      <path
                        d="M 6 0 L 6 22 Q 6 30 16 30 L 24 30"
                        stroke="#0e7569"
                        strokeWidth="1.5"
                        strokeDasharray="2 2"
                        strokeLinecap="round"
                      />
                      <circle cx="22" cy="30" r="2.5" fill="#0e7569" />
                    </svg>
                  </div>
                )}
                <div
                  id={`task-${task.taskId}`}
                  onClick={() => onSelectTask?.(task.taskId)}
                  className={`rounded-[6px] p-3.5 bg-white border transition-all cursor-pointer ${
                    isSubtask ? "ml-5 border-l-2 border-l-[#0e7569]" : "border-[#d8dbdf]"
                  } hover:border-[#17191c] hover:shadow-sm`}
                >
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <span className="text-[10px] font-mono text-[#6b7280]">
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

                  <div
                    className="text-xs font-medium text-[#17191c] mb-2 leading-snug line-clamp-3 break-words"
                    title={task.goal}
                  >
                    {task.goal}
                  </div>

                  <div className="flex items-center gap-2 text-[10px] font-mono text-[#6b7280]">
                    <span className="truncate max-w-[100px]" title={task.from}>
                      {task.from.split("/").pop()}
                    </span>
                    <span>→</span>
                    <span
                      className="truncate max-w-[100px] text-[#0e7569] font-semibold"
                      title={task.to}
                    >
                      {task.to.split("/").pop()}
                    </span>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
};
