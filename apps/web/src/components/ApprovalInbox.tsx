import React, { useEffect } from "react";
import { TriangleAlert } from "lucide-react";
import { Icon } from "./Icon.js";

interface ApprovalInboxProps {
  approval: {
    approvalId: string;
    runId: string;
    title: string;
    detail: string;
  } | null;
  onRespond: (approvalId: string, optionId: "allow" | "reject") => void;
  onClose?: () => void;
}

export const ApprovalInbox: React.FC<ApprovalInboxProps> = ({
  approval,
  onRespond,
  onClose,
}) => {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose?.();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  if (!approval) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4 animate-fadeIn">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="approval-title"
        className="w-full max-w-md bg-white border border-[#17191c] rounded-[6px] p-6 shadow-2xl flex flex-col gap-4 animate-scaleUp text-[#17191c]"
      >
        <div className="flex items-center justify-between border-b border-[#d8dbdf] pb-3">
          <div className="flex items-center gap-2">
            <span className="text-[#b45309]"><Icon icon={TriangleAlert} size={20} /></span>
            <span className="text-xs font-mono font-bold uppercase tracking-wider text-[#b45309]">
              Human In The Loop 授权审批
            </span>
          </div>
          <span className="text-[10px] font-mono text-[#6b7280]">
            {approval.approvalId}
          </span>
        </div>

        <div>
          <div className="flex items-center gap-2 text-[10px] font-mono text-[#43484f] bg-[#f6f7f8] px-3 py-1.5 rounded-[3px] border border-[#d8dbdf] mb-3">
            <span className="text-[#6b7280]">申请座位：</span>
            <span className="text-[#b45309] font-medium font-mono">agent://hermes/worker-1 (Hermes)</span>
          </div>
          <h3 id="approval-title" className="text-sm font-semibold text-[#17191c] mb-2">
            {approval.title}
          </h3>
          <p className="text-xs text-[#43484f] leading-relaxed bg-[#f6f7f8] p-3 rounded-[4px] border border-[#d8dbdf] font-mono whitespace-pre-wrap">
            {approval.detail}
          </p>
        </div>

        <div className="flex items-center justify-end gap-3 pt-2">
          <button
            autoFocus
            onClick={() => onRespond(approval.approvalId, "reject")}
            className="px-4 py-2 rounded-[3px] border border-[#d8dbdf] bg-white hover:bg-[#fee2e2] text-[#b91c1c] text-xs font-mono font-medium transition-colors cursor-pointer"
          >
            拒绝授权 (Reject)
          </button>
          <button
            onClick={() => onRespond(approval.approvalId, "allow")}
            className="px-4 py-2 rounded-[3px] bg-[#17191c] hover:bg-[#2a2e33] text-white text-xs font-mono font-medium transition-colors cursor-pointer shadow-sm"
          >
            批准执行 (Allow)
          </button>
        </div>
      </div>
    </div>
  );
};
