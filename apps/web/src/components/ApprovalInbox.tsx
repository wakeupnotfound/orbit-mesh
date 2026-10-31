import React, { useEffect } from "react";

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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4 animate-fadeIn">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="approval-title"
        className="w-full max-w-md bg-[#12161F] border border-[#F59E0B]/50 rounded-2xl p-6 shadow-[0_0_32px_rgba(245,158,11,0.15)] flex flex-col gap-4 animate-scaleUp"
      >
        <div className="flex items-center justify-between border-b border-[#1E2430] pb-3">
          <div className="flex items-center gap-2">
            <span className="text-xl">⚠️</span>
            <span className="text-xs font-mono font-bold uppercase tracking-wider text-[#F59E0B]">
              Human In The Loop 授权审批
            </span>
          </div>
          <span className="text-[10px] font-mono text-[#555F71]">
            {approval.approvalId}
          </span>
        </div>

        <div>
          <div className="flex items-center gap-2 text-[10px] font-mono text-[#8D96A5] bg-[#0B0E14] px-3 py-1.5 rounded border border-[#1E2430] mb-3">
            <span className="text-[#555F71]">申请座位：</span>
            <span className="text-[#F59E0B] font-medium">agent://hermes/worker-1 (Hermes)</span>
          </div>
          <h3 id="approval-title" className="text-sm font-semibold text-[#E1E4EA] mb-2">
            {approval.title}
          </h3>
          <p className="text-xs text-[#8D96A5] leading-relaxed bg-[#181E29] p-3 rounded-lg border border-[#1E2430] font-mono whitespace-pre-wrap">
            {approval.detail}
          </p>
        </div>

        <div className="flex items-center justify-end gap-3 pt-2">
          <button
            autoFocus
            onClick={() => onRespond(approval.approvalId, "reject")}
            className="px-4 py-2 rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/10 hover:bg-[#EF4444]/20 text-[#EF4444] text-xs font-medium transition-colors cursor-pointer"
          >
            拒绝授权 (Reject)
          </button>
          <button
            onClick={() => onRespond(approval.approvalId, "allow")}
            className="px-4 py-2 rounded-lg bg-[#10B981] hover:bg-[#059669] text-white text-xs font-medium transition-colors cursor-pointer shadow-[0_0_12px_rgba(16,185,129,0.3)]"
          >
            批准执行 (Allow)
          </button>
        </div>
      </div>
    </div>
  );
};
