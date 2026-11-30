import React, { useEffect } from "react";
import {
  CheckCircle2,
  CircleAlert,
  Info,
  TriangleAlert,
  X,
} from "lucide-react";
import { Icon } from "./Icon.js";

export type ToastTone = "success" | "error" | "warning" | "info";

export interface ToastItem {
  id: string;
  type: ToastTone;
  message: string;
}

export interface ConfirmOptions {
  title: string;
  description: string;
  confirmText?: string;
  cancelText?: string;
  tone?: "danger" | "default";
}

export const ToastStack: React.FC<{
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}> = ({ toasts, onDismiss }) => {
  if (toasts.length === 0) return null;

  return (
    <div
      data-testid="toast-stack"
      className="fixed top-14 right-4 z-[60] flex flex-col gap-2 w-80 max-w-[calc(100vw-2rem)] pointer-events-none select-none"
    >
      {toasts.map((t) => {
        const isError = t.type === "error";
        const isWarning = t.type === "warning";
        const isSuccess = t.type === "success";

        const color = isError
          ? "var(--a2-danger)"
          : isWarning
            ? "var(--a2-amber)"
            : isSuccess
              ? "var(--a2-emerald)"
              : "var(--a2-accent)";

        const bg = isError
          ? "var(--a2-danger-soft)"
          : isWarning
            ? "var(--a2-amber-soft)"
            : isSuccess
              ? "var(--a2-emerald-soft)"
              : "var(--a2-surface-raised)";

        const ToneIcon = isError
          ? CircleAlert
          : isWarning
            ? TriangleAlert
            : isSuccess
              ? CheckCircle2
              : Info;

        return (
          <div
            key={t.id}
            data-testid="toast-item"
            data-toast-type={t.type}
            role={isError || isWarning ? "alert" : "status"}
            className="pointer-events-auto rounded-xl border px-3.5 py-2.5 text-xs flex items-start gap-2.5 backdrop-blur-md"
            style={{
              background: "var(--a2-surface-raised)",
              borderColor: color,
              boxShadow: "var(--a2-shadow-md)",
              color: "var(--a2-text)",
            }}
          >
            <span
              className="mt-0.5 w-5 h-5 rounded-full inline-flex items-center justify-center shrink-0"
              style={{ background: bg, color }}
            >
              <Icon icon={ToneIcon} size={13} />
            </span>
            <span className="flex-1 leading-relaxed break-words">{t.message}</span>
            <button
              type="button"
              onClick={() => onDismiss(t.id)}
              className="p-0.5 rounded transition-opacity opacity-70 hover:opacity-100 cursor-pointer shrink-0"
              style={{ color: "var(--a2-text-muted)" }}
              aria-label="关闭提示"
            >
              <Icon icon={X} size={12} />
            </button>
          </div>
        );
      })}
    </div>
  );
};

export const ConfirmDialog: React.FC<{
  options: ConfirmOptions | null;
  onResolve: (confirmed: boolean) => void;
}> = ({ options, onResolve }) => {
  useEffect(() => {
    if (!options) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onResolve(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [options, onResolve]);

  if (!options) return null;

  const isDanger = options.tone === "danger";

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/55 backdrop-blur-[2px] p-4 select-none"
      onClick={() => onResolve(false)}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="orbit-confirm-title"
        data-testid="confirm-dialog"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-sm rounded-2xl border p-5 space-y-4"
        style={{
          background: "var(--a2-surface)",
          borderColor: "var(--a2-border-strong)",
          boxShadow: "var(--a2-shadow-lg)",
          color: "var(--a2-text)",
        }}
      >
        <div className="flex items-start gap-3">
          <span
            className="w-8 h-8 rounded-xl inline-flex items-center justify-center shrink-0 border"
            style={{
              background: isDanger ? "var(--a2-danger-soft)" : "var(--a2-accent-soft)",
              borderColor: isDanger ? "var(--a2-danger)" : "var(--a2-accent)",
              color: isDanger ? "var(--a2-danger)" : "var(--a2-accent)",
            }}
          >
            <Icon icon={isDanger ? TriangleAlert : Info} size={16} />
          </span>
          <div className="min-w-0 flex-1">
            <h3
              id="orbit-confirm-title"
              className="text-sm font-semibold leading-snug"
              style={{ color: "var(--a2-text)" }}
            >
              {options.title}
            </h3>
            <p
              className="mt-1.5 text-xs leading-relaxed"
              style={{ color: "var(--a2-text-secondary)" }}
            >
              {options.description}
            </p>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            data-testid="confirm-dialog-cancel"
            onClick={() => onResolve(false)}
            className="px-3.5 py-1.5 rounded-full border text-xs font-mono cursor-pointer transition-colors"
            style={{
              background: "var(--a2-surface-raised)",
              borderColor: "var(--a2-border-strong)",
              color: "var(--a2-text-secondary)",
            }}
          >
            {options.cancelText || "取消"}
          </button>
          <button
            type="button"
            autoFocus
            data-testid="confirm-dialog-confirm"
            onClick={() => onResolve(true)}
            className="px-4 py-1.5 rounded-full text-xs font-mono font-semibold cursor-pointer transition-opacity hover:opacity-90"
            style={
              isDanger
                ? {
                    background: "var(--a2-danger)",
                    color: "#ffffff",
                  }
                : {
                    background: "var(--a2-accent)",
                    color: "var(--a2ui-color-on-primary)",
                  }
            }
          >
            {options.confirmText || "确认"}
          </button>
        </div>
      </div>
    </div>
  );
};
