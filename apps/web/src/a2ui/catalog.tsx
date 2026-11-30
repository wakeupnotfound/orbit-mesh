import React from "react";
import { createComponentImplementation, type ReactCatalogComponent } from "@a2ui/react";
import { Catalog } from "@a2ui/web_core/v1_0";
import {
  ORBIT_CATALOG_ID,
  OrbitAppBarApi,
  OrbitApprovalModalApi,
  OrbitChatStreamApi,
  OrbitComposerApi,
  OrbitMemberRailApi,
  OrbitNewSessionModalApi,
  OrbitSessionRailApi,
  OrbitSettingsDrawerApi,
  OrbitShellApi,
} from "@orbit/a2ui";
import {
  ChevronDown,
  CircleAlert,
  Folder,
  MessageSquareText,
  Moon,
  PanelLeft,
  PanelRight,
  Settings,
  Sun,
  Users,
} from "lucide-react";
import { maskHomePath } from "@orbit/protocol";
import { useOrbitWorkspace } from "./context.js";
import { Icon } from "../components/Icon.js";
import { SeatFleetSection, SessionRailSection } from "../components/HarnessRail.js";
import { ChatPanel, ComposerBar } from "../components/ChatPanel.js";
import { ApprovalInbox } from "../components/ApprovalInbox.js";
import { NewSessionModal } from "../components/NewSessionModal.js";
import { SettingsDrawer } from "../components/SettingsDrawer.js";
import { ConfirmDialog, ToastStack } from "../components/FeedbackOverlay.js";

const OrbitShellImpl = createComponentImplementation(
  OrbitShellApi,
  ({ props, buildChild }) => {
    const ws = useOrbitWorkspace();
    const resolvedTheme =
      props.theme === "light" || props.theme === "dark" ? props.theme : ws.theme;

    return (
      <div
        data-theme={resolvedTheme}
        className={`h-screen w-screen flex flex-col overflow-hidden select-text relative ${
          resolvedTheme === "light" ? "a2ui-light" : "a2ui-dark"
        }`}
        style={{
          background: "var(--a2-bg)",
          color: "var(--a2-text)",
        }}
      >
        <div className="relative z-30">{buildChild(props.appBar)}</div>

        {ws.authExpired && (
          <div
            className="border-b px-6 py-2 text-xs font-mono flex items-center justify-between z-50 shrink-0 relative"
            style={{
              background: "var(--a2-danger-soft)",
              borderColor: "var(--a2-danger)",
              color: "var(--a2-danger)",
            }}
          >
            <span className="flex items-center gap-2">
              <Icon icon={CircleAlert} size={13} />
              连接已失效（Token 过期或未授权），请刷新页面重新获取连接
            </span>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-3 py-1 rounded-full text-[11px] font-semibold cursor-pointer"
              style={{
                background: "var(--a2-danger)",
                color: "var(--a2-bg)",
              }}
            >
              刷新页面
            </button>
          </div>
        )}

        <main className="flex-1 min-h-0 flex flex-col md:flex-row overflow-y-auto md:overflow-hidden relative z-10">
          {ws.showLeftPanel && (
            <aside
              data-testid="left-panel"
              className="w-full md:w-[248px] shrink-0 border-b md:border-b-0 md:border-r flex flex-col max-h-[220px] md:max-h-none md:h-full overflow-hidden select-none"
              style={{
                borderColor: "var(--a2-border)",
                background: "var(--a2-bg-alt)",
              }}
            >
              {buildChild(props.sessionRail)}
            </aside>
          )}

          <div
            data-testid="chat-stage"
            className="flex-1 min-w-0 min-h-[420px] md:min-h-0 flex flex-col overflow-hidden relative"
            style={{ background: "var(--a2-bg)" }}
          >
            {buildChild(props.chatStream)}
            {buildChild(props.composer)}
          </div>

          {ws.showRightPanel && (
            <aside
              data-testid="right-panel"
              className="w-full md:w-[276px] lg:w-[292px] shrink-0 border-t md:border-t-0 md:border-l flex flex-col max-h-[260px] md:max-h-none md:h-full overflow-hidden select-none"
              style={{
                borderColor: "var(--a2-border)",
                background: "var(--a2-bg-alt)",
              }}
            >
              {buildChild(props.memberRail)}
            </aside>
          )}

          {props.approvalModal ? buildChild(props.approvalModal) : null}
          {props.newSessionModal ? buildChild(props.newSessionModal) : null}
          {props.settingsDrawer ? buildChild(props.settingsDrawer) : null}
        </main>

        <ToastStack toasts={ws.toasts} onDismiss={ws.dismissToast} />
        <ConfirmDialog options={ws.confirmDialog} onResolve={ws.resolveConfirm} />
      </div>
    );
  },
);

const OrbitAppBarImpl = createComponentImplementation(
  OrbitAppBarApi,
  ({ props }) => {
    const ws = useOrbitWorkspace();
    const isTauri = props.isTauri ?? ws.isTauri;
    const theme = props.theme === "light" || props.theme === "dark" ? props.theme : ws.theme;
    const workspaceDisplay = maskHomePath(
      (typeof props.subtitle === "string" && props.subtitle) || ws.currentWorkspace || "",
    );

    const allSeats = Object.values(ws.state.seats);
    const onlineCount = allSeats.filter((s) => !s.disabled && s.status !== "offline").length;
    const workingCount = allSeats.filter(
      (s) => s.status === "working" || s.status === "waiting",
    ).length;

    return (
      <header
        data-tauri-drag-region
        className={`border-b px-5 flex justify-between shrink-0 select-none z-30 ${
          isTauri ? "h-[38px] pt-[5px] items-start" : "h-12 items-center"
        }`}
        style={{
          ...(isTauri ? { paddingLeft: 96 } : undefined),
          borderColor: "var(--a2-border)",
          background: "var(--a2-bg-alt)",
        }}
      >
        <div
          className={`flex items-center gap-3 min-w-0 ${isTauri ? "h-[20px]" : ""}`}
          data-tauri-drag-region
        >
          <div className="flex items-center gap-2 shrink-0">
            <span
              className="w-6 h-6 rounded-lg inline-flex items-center justify-center border"
              style={{
                background: "var(--a2-accent-soft)",
                borderColor: "var(--a2-accent)",
                color: "var(--a2-accent)",
              }}
            >
              <Icon icon={MessageSquareText} size={13} />
            </span>
            <span
              className="font-bold tracking-wider text-xs font-mono whitespace-nowrap"
              style={{ color: "var(--a2-text)" }}
            >
              {props.title || "ORBIT MESH"}
            </span>
          </div>

          <div
            className="h-4 w-[1px] shrink-0"
            style={{ background: "var(--a2-border-strong)" }}
          />

          <button
            type="button"
            onClick={() => ws.setShowNewSessionModal(true)}
            className={`flex items-center gap-1.5 px-3 ${
              isTauri ? "py-0.5" : "py-1"
            } rounded-full border text-xs font-mono cursor-pointer transition-colors max-w-[220px] min-w-0 shrink`}
            style={{
              background: "var(--a2-surface)",
              borderColor: "var(--a2-border-strong)",
              color: "var(--a2-text-secondary)",
            }}
            title={`当前工作区: ${workspaceDisplay || "未配置"}\n点击新建群聊或更换工作区`}
          >
            <Icon icon={Folder} size={12} className="text-[var(--a2-accent)]" />
            <span className="truncate">
              {workspaceDisplay
                ? workspaceDisplay.split("/").pop() || workspaceDisplay
                : "workspace"}
            </span>
            <Icon icon={ChevronDown} size={10} />
          </button>
        </div>

        {/* Draggable gap in desktop titlebar */}
        <div data-tauri-drag-region className="flex-1 h-full min-w-4" />

        <div className={`flex items-center gap-2 shrink-0 ${isTauri ? "h-[20px]" : ""}`}>
          <div
            className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border text-[11px] font-mono tabular-nums"
            style={{
              background: workingCount > 0 ? "var(--a2-amber-soft)" : "var(--a2-surface)",
              borderColor: workingCount > 0 ? "var(--a2-amber)" : "var(--a2-border)",
              color: workingCount > 0 ? "var(--a2-amber)" : "var(--a2-text-secondary)",
            }}
            title={`在线成员 ${onlineCount}/${allSeats.length}，工作中 ${workingCount}`}
          >
            <Icon icon={Users} size={11} />
            <span>
              {workingCount > 0
                ? `${workingCount} 工作中 · ${onlineCount} 在线`
                : `${onlineCount}/${allSeats.length} 在线`}
            </span>
          </div>

          <button
            type="button"
            data-testid="toggle-left-panel"
            onClick={() => ws.setShowLeftPanel(!ws.showLeftPanel)}
            className={`${
              isTauri ? "p-1" : "p-1.5"
            } rounded-full border transition-colors cursor-pointer inline-flex items-center justify-center`}
            style={{
              background: ws.showLeftPanel ? "var(--a2-accent-soft)" : "var(--a2-surface)",
              borderColor: ws.showLeftPanel ? "var(--a2-accent)" : "var(--a2-border-strong)",
              color: ws.showLeftPanel ? "var(--a2-accent)" : "var(--a2-text-muted)",
            }}
            title={ws.showLeftPanel ? "隐藏左侧群聊会话栏" : "显示左侧群聊会话栏"}
          >
            <Icon icon={PanelLeft} size={14} />
          </button>

          <button
            type="button"
            data-testid="toggle-right-panel"
            onClick={() => ws.setShowRightPanel(!ws.showRightPanel)}
            className={`${
              isTauri ? "p-1" : "p-1.5"
            } rounded-full border transition-colors cursor-pointer inline-flex items-center justify-center`}
            style={{
              background: ws.showRightPanel ? "var(--a2-accent-soft)" : "var(--a2-surface)",
              borderColor: ws.showRightPanel ? "var(--a2-accent)" : "var(--a2-border-strong)",
              color: ws.showRightPanel ? "var(--a2-accent)" : "var(--a2-text-muted)",
            }}
            title={ws.showRightPanel ? "隐藏右侧群成员栏" : "显示右侧群成员栏"}
          >
            <Icon icon={PanelRight} size={14} />
          </button>

          <button
            type="button"
            onClick={ws.onToggleTheme}
            className={`${
              isTauri ? "p-1" : "p-1.5"
            } rounded-full border transition-colors cursor-pointer inline-flex items-center justify-center`}
            style={{
              background: "var(--a2-surface)",
              borderColor: "var(--a2-border-strong)",
              color: "var(--a2-text)",
            }}
            title={theme === "dark" ? "切换至浅色模式 (Light)" : "切换至深色模式 (Dark)"}
            aria-label="Toggle Dark / Light Theme"
          >
            <Icon icon={theme === "dark" ? Sun : Moon} size={14} />
          </button>

          <button
            type="button"
            onClick={() => ws.openSettings(null)}
            className={`${
              isTauri ? "p-1" : "p-1.5"
            } rounded-full border transition-colors cursor-pointer inline-flex items-center justify-center`}
            style={{
              background: "var(--a2-surface)",
              borderColor: "var(--a2-border-strong)",
              color: "var(--a2-text-secondary)",
            }}
            title="Harness 设置与版本同步"
          >
            <Icon icon={Settings} size={15} />
          </button>
        </div>
      </header>
    );
  },
);

const OrbitSessionRailImpl = createComponentImplementation(
  OrbitSessionRailApi,
  ({ props }) => {
    const ws = useOrbitWorkspace();
    return (
      <SessionRailSection
        sessions={ws.sessions}
        currentSessionId={ws.currentSessionId || props.activeSessionId}
        onSelectSession={ws.onSelectSession}
        onNewSessionClick={() => ws.setShowNewSessionModal(true)}
        onRenameSession={ws.onRenameSession}
        onArchiveSession={ws.onArchiveSession}
        onRequestConfirm={ws.requestConfirm}
      />
    );
  },
);

const OrbitMemberRailImpl = createComponentImplementation(
  OrbitMemberRailApi,
  () => {
    const ws = useOrbitWorkspace();
    return (
      <SeatFleetSection
        seats={ws.state.seats}
        currentWorkspace={ws.currentWorkspace}
        availableHarnesses={ws.availableHarnesses}
        harnessesInfo={ws.harnessesInfo}
        onAddSeat={ws.onAddSeat}
        onSetRole={ws.onSetRole}
        onRemoveSeat={ws.onRemoveSeat}
        onToggleSeatDisabled={ws.onToggleSeatDisabled}
        onMentionSeat={ws.onMentionSeat}
        onCancelSeat={ws.onCancelSeat}
        onOpenSettings={(harness) => ws.openSettings(harness || null)}
        onNotify={ws.notify}
        onRequestConfirm={ws.requestConfirm}
      />
    );
  },
);

const OrbitChatStreamImpl = createComponentImplementation(
  OrbitChatStreamApi,
  ({ props }) => {
    const ws = useOrbitWorkspace();
    const activeSessionTitle =
      ws.sessions.find((s) => s.id === (ws.currentSessionId || props.activeSessionId))
        ?.title || "Orbit 群聊室";

    return (
      <ChatPanel
        messages={ws.state.messages}
        subThreads={ws.state.subThreads}
        a2uiSurfaces={ws.state.a2uiSurfaces}
        seats={ws.state.seats}
        sessionMetrics={ws.state.sessionMetrics}
        sessionTitle={activeSessionTitle}
        smoothTyping={ws.smoothTyping}
        isSubmitting={ws.state.isSubmitting}
        thinkingSeconds={ws.thinkingSeconds}
        lastWarning={ws.state.lastWarning}
        currentSessionId={ws.currentSessionId || props.activeSessionId}
        isCompacting={ws.isCompacting}
        onCompactContext={ws.onCompactContext}
        onNewSessionClick={() => ws.setShowNewSessionModal(true)}
        showComposer={false}
        onSendMessage={ws.onSendMessage}
        onMentionSeat={ws.onMentionSeat}
        onCancel={ws.onCancel}
        onCancelSeat={ws.onCancelSeat}
        onRecallMessage={ws.onRecallMessage}
        onEditMessage={ws.onEditMessage}
        onRestoreDraft={ws.onRestoreDraft}
        onAgentSurfaceAction={ws.onAgentSurfaceAction}
        onNotify={ws.notify}
      />
    );
  },
);

const OrbitComposerImpl = createComponentImplementation(
  OrbitComposerApi,
  ({ props }) => {
    const ws = useOrbitWorkspace();
    return (
      <ComposerBar
        isSubmitting={typeof props.busy === "boolean" ? props.busy : ws.state.isSubmitting}
        currentSessionId={ws.currentSessionId}
        seats={ws.state.seats}
        sessionMetrics={ws.state.sessionMetrics}
        isCompacting={ws.isCompacting}
        onCompactContext={ws.onCompactContext}
        onNewSessionClick={() => ws.setShowNewSessionModal(true)}
        onSendMessage={ws.onSendMessage}
        onCancel={ws.onCancel}
        onNotify={ws.notify}
        draftSeed={ws.composerDraft}
      />
    );
  },
);

const OrbitApprovalModalImpl = createComponentImplementation(
  OrbitApprovalModalApi,
  ({ props }) => {
    const ws = useOrbitWorkspace();
    const visible =
      typeof props.visible === "boolean"
        ? props.visible
        : Boolean(ws.state.activeApproval);
    return (
      <ApprovalInbox
        approval={visible ? ws.state.activeApproval : null}
        onRespond={ws.onApprovalRespond}
        onClose={() =>
          ws.state.activeApproval &&
          ws.onApprovalRespond(ws.state.activeApproval.approvalId, "reject")
        }
      />
    );
  },
);

const OrbitNewSessionModalImpl = createComponentImplementation(
  OrbitNewSessionModalApi,
  ({ props }) => {
    const ws = useOrbitWorkspace();
    return (
      <NewSessionModal
        isOpen={typeof props.visible === "boolean" ? props.visible : ws.showNewSessionModal}
        onClose={() => ws.setShowNewSessionModal(false)}
        currentWorkspace={ws.currentWorkspace}
        onCreated={ws.onSessionCreated}
        token={ws.currentToken || undefined}
      />
    );
  },
);

const OrbitSettingsDrawerImpl = createComponentImplementation(
  OrbitSettingsDrawerApi,
  ({ props }) => {
    const ws = useOrbitWorkspace();
    return (
      <SettingsDrawer
        isOpen={typeof props.visible === "boolean" ? props.visible : ws.showSettings}
        onClose={ws.closeSettings}
        seats={ws.state.seats}
        onResetSeatMemory={ws.onResetSeatMemory}
        token={ws.currentToken || undefined}
        initialHarness={ws.settingsInitialHarness}
        harnessesInfo={ws.harnessesInfo}
        onToggleHarnessDisabled={ws.onToggleHarnessDisabled}
        onHarnessesUpdated={() => void ws.onRefreshHarnesses?.()}
        onNotify={ws.notify}
        onRequestConfirm={ws.requestConfirm}
      />
    );
  },
);

export const orbitCatalog = new Catalog<ReactCatalogComponent>(
  ORBIT_CATALOG_ID,
  "1.0",
  [
    OrbitShellImpl,
    OrbitAppBarImpl,
    OrbitSessionRailImpl,
    OrbitMemberRailImpl,
    OrbitChatStreamImpl,
    OrbitComposerImpl,
    OrbitApprovalModalImpl,
    OrbitNewSessionModalImpl,
    OrbitSettingsDrawerImpl,
  ],
);
