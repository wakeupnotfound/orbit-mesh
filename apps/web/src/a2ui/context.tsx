import React, { createContext, useContext } from "react";
import type { A2uiSurfaceState, SessionMeta } from "@orbit/protocol";
import type { ActionPayload } from "@a2ui/web_core/v1_0";
import type { StoreState, ChatMessage } from "../state/reduce.js";
import type { HarnessVisualInfo, SeatView } from "../transport/types.js";
import type { ConfirmOptions, ToastItem } from "../components/FeedbackOverlay.js";

export type OrbitThemeMode = "dark" | "light";

export interface OrbitWorkspaceContextValue {
  state: StoreState;
  sessions: SessionMeta[];
  currentSessionId: string;
  currentWorkspace: string;
  currentToken: string;
  availableHarnesses: string[];
  harnessesInfo?: HarnessVisualInfo[];
  theme: OrbitThemeMode;
  onToggleTheme: () => void;
  showLeftPanel: boolean;
  setShowLeftPanel: (open: boolean) => void;
  showRightPanel: boolean;
  setShowRightPanel: (open: boolean) => void;
  isCompacting: boolean;
  onCompactContext: () => Promise<void>;
  isTauri: boolean;
  smoothTyping: boolean;
  authExpired: boolean;
  thinkingSeconds: number;
  showNewSessionModal: boolean;
  setShowNewSessionModal: (open: boolean) => void;
  showSettings: boolean;
  settingsInitialHarness: string | null;
  openSettings: (harnessId?: string | null) => void;
  closeSettings: () => void;
  onSelectSession: (sessionId: string) => void;
  onSessionCreated: (session: SessionMeta) => void;
  onRenameSession: (sessionId: string, newTitle: string) => Promise<void>;
  onArchiveSession: (sessionId: string) => Promise<void>;
  onAddSeat: (seat: {
    seatId: string;
    harness: string;
    cwd: string;
    role: "lead" | "worker";
    label?: string;
  }) => Promise<void>;
  onSetRole: (seatId: string, role: "lead" | "worker") => Promise<void>;
  onRemoveSeat: (seatId: string) => Promise<void>;
  onResetSeatMemory: (seatId: string) => Promise<void>;
  onToggleSeatDisabled?: (seatId: string, disabled: boolean) => Promise<void>;
  onToggleHarnessDisabled?: (harnessId: string, disabled: boolean) => Promise<void>;
  onRefreshHarnesses?: () => Promise<void>;
  onSendMessage: (text: string, attachments?: string[], mentions?: string[]) => void;
  onMentionSeat: (seat: SeatView) => void;
  onCancel: (reason?: string) => void;
  onCancelSeat: (seatId: string, reason?: string) => void;
  composerDraft?: { text: string; seq: number; append?: boolean } | null;
  onRecallMessage?: (msg: ChatMessage) => void;
  onEditMessage?: (msg: ChatMessage, nextText: string) => void;
  onRestoreDraft?: (text: string) => void;
  onApprovalRespond: (approvalId: string, optionId: "allow" | "reject") => void;
  onAgentSurfaceAction: (
    action: ActionPayload,
    surfaceState: A2uiSurfaceState,
  ) => void;
  toasts: ToastItem[];
  dismissToast: (id: string) => void;
  notify: (toast: Omit<ToastItem, "id">) => void;
  confirmDialog: ConfirmOptions | null;
  resolveConfirm: (confirmed: boolean) => void;
  requestConfirm: (opts: ConfirmOptions) => Promise<boolean>;
}

const OrbitWorkspaceContext = createContext<OrbitWorkspaceContextValue | null>(
  null,
);

export const OrbitWorkspaceProvider: React.FC<{
  value: OrbitWorkspaceContextValue;
  children: React.ReactNode;
}> = ({ value, children }) => {
  return (
    <OrbitWorkspaceContext.Provider value={value}>
      {children}
    </OrbitWorkspaceContext.Provider>
  );
};

export function useOrbitWorkspace(): OrbitWorkspaceContextValue {
  const ctx = useContext(OrbitWorkspaceContext);
  if (!ctx) {
    throw new Error(
      "useOrbitWorkspace must be used inside OrbitWorkspaceProvider",
    );
  }
  return ctx;
}
