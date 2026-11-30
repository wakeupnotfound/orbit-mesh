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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="approval-title"
        className="w-full max-w-md rounded-2xl p-6 border flex flex-col gap-4"
        style={{
          background: "var(--a2-surface)",
          borderColor: "var(--a2-border-strong)",
          boxShadow: "var(--a2-shadow-lg)",
          color: "var(--a2-text)",
        }}
      >
        <div
          className="flex items-center justify-between border-b pb-3"
          style={{ borderColor: "var(--a2-border)" }}
        >
          <div className="flex items-center gap-2">
            <span style={{ color: "var(--a2-amber)" }}>
              <Icon icon={TriangleAlert} size={18} />
            </span>
            <span
              className="text-xs font-mono font-bold uppercase tracking-wider"
              style={{ color: "var(--a2-amber)" }}
            >
              Human In The Loop 授权审批
            </span>
          </div>
          <span
            className="text-[10px] font-mono"
            style={{ color: "var(--a2-text-muted)" }}
          >
            {approval.approvalId}
          </span>
        </div>

        <div>
          <div
            className="flex items-center gap-2 text-[10px] font-mono px-3 py-1.5 rounded-lg border mb-3"
            style={{
              background: "var(--a2-surface-subtle)",
              borderColor: "var(--a2-border)",
              color: "var(--a2-text-secondary)",
            }}
          >
            <span style={{ color: "var(--a2-text-muted)" }}>Run:</span>
            <span className="font-medium" style={{ color: "var(--a2-amber)" }}>
              {approval.runId}
            </span>
          </div>
          <h3 id="approval-title" className="text-sm font-semibold mb-2">
            {approval.title}
          </h3>
          <p
            className="text-xs leading-relaxed p-3 rounded-xl border font-mono whitespace-pre-wrap"
            style={{
              background: "var(--a2-code-bg)",
              borderColor: "var(--a2-border)",
              color: "var(--a2-text-secondary)",
            }}
          >
            {approval.detail}
          </p>
        </div>

        <div className="flex items-center justify-end gap-3 pt-2">
          <button
            type="button"
            autoFocus
            onClick={() => onRespond(approval.approvalId, "reject")}
            className="px-4 py-2 rounded-full border text-xs font-mono font-medium transition-colors cursor-pointer"
            style={{
              borderColor: "var(--a2-danger)",
              background: "var(--a2-danger-soft)",
              color: "var(--a2-danger)",
            }}
          >
            拒绝授权 (Reject)
          </button>
          <button
            type="button"
            onClick={() => onRespond(approval.approvalId, "allow")}
            className="px-4 py-2 rounded-full text-xs font-mono font-semibold transition-opacity hover:opacity-90 cursor-pointer"
            style={{
              background: "var(--a2-accent)",
              color: "var(--a2ui-color-on-primary)",
            }}
          >
            批准执行 (Allow)
          </button>
        </div>
      </div>
    </div>
  );
};
