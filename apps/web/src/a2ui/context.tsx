import React, { createContext, useContext } from "react";
import type { A2uiSurfaceState, SessionMeta } from "@orbit/protocol";
import type { ActionPayload } from "@a2ui/web_core/v1_0";
import type { StoreState, ChatMessage } from "../state/reduce.js";
import type { HarnessVisualInfo, SeatView } from "../transport/types.js";
import type { ConfirmOptions, ToastItem } from "../components/FeedbackOverlay.js";
import type { StandaloneEngine } from "../standalone/engine.js";
import type { DevWorkbenchTab, GitStatusResult } from "../components/devWorkbenchTypes.js";
import type {
  PanelLayoutState,
  ResizablePanelId,
  WorkspacePanelId,
} from "../components/panelLayout.js";

export type OrbitThemeMode = "dark" | "light";
export type OrbitRuntimeMode = "detecting" | "server" | "standalone";

export interface OrbitWorkspaceContextValue {
  state: StoreState;
  sessions: SessionMeta[];
  currentSessionId: string;
  currentWorkspace: string;
  currentToken: string;
  availableHarnesses: string[];
  harnessesInfo?: HarnessVisualInfo[];
  runtimeMode?: OrbitRuntimeMode;
  hasByokConfigured?: boolean;
  standaloneEngine?: StandaloneEngine | null;
  onResetStandaloneDemo?: () => Promise<void>;
  theme: OrbitThemeMode;
  onToggleTheme: () => void;
  showLeftPanel: boolean;
  setShowLeftPanel: (open: boolean) => void;
  showRightPanel: boolean;
  setShowRightPanel: (open: boolean) => void;
  showDevPanel?: boolean;
  setShowDevPanel?: (open: boolean) => void;
  devPanelTab?: DevWorkbenchTab;
  setDevPanelTab?: (tab: DevWorkbenchTab) => void;
  devPanelExpanded?: boolean;
  setDevPanelExpanded?: (expanded: boolean) => void;
  panelLayout?: PanelLayoutState;
  draggingPanelId?: WorkspacePanelId | null;
  setDraggingPanelId?: (id: WorkspacePanelId | null) => void;
  onResizePanel?: (panel: ResizablePanelId, deltaPx: number) => void;
  onResetPanelSize?: (panel: ResizablePanelId) => void;
  onResizeInnerPanel?: (kind: "diffFilesHeight" | "fileTreeWidth", deltaPx: number) => void;
  onResetInnerPanelSize?: (kind: "diffFilesHeight" | "fileTreeWidth") => void;
  onReorderPanels?: (source: WorkspacePanelId, target: WorkspacePanelId) => void;
  onResetPanelLayout?: () => void;
  gitStatus?: GitStatusResult | null;
  onRefreshGitStatus?: () => Promise<void>;
  onInsertDraft?: (text: string, append?: boolean) => void;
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
