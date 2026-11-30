import {
  A2UI_PROTOCOL_VERSION,
  ORBIT_CATALOG_ID,
  ORBIT_CONSOLE_SURFACE_ID,
} from "@orbit/a2ui";
import type { A2uiWireMessage } from "@orbit/a2ui";

export interface ConsoleSurfaceOptions {
  theme: "dark" | "light";
  isTauri: boolean;
  connectionState: string;
  activeSessionId: string;
  busy?: boolean;
  showNewSession?: boolean;
  showSettings?: boolean;
  hasApproval?: boolean;
}

/**
 * Generates the initial declarative A2UI v1.0 messages that assemble the
 * Orbit Mesh group chat workspace surface (`orbit-console`) against `orbitCatalog`.
 */
export function buildOrbitConsoleInitMessages(
  opts: ConsoleSurfaceOptions,
): A2uiWireMessage[] {
  return [
    {
      version: A2UI_PROTOCOL_VERSION,
      createSurface: {
        surfaceId: ORBIT_CONSOLE_SURFACE_ID,
        catalogId: ORBIT_CATALOG_ID,
        components: [
          {
            id: "root",
            component: "OrbitShell",
            title: "Orbit Mesh Group Chat",
            theme: { "@path": "/ui/theme" },
            appBar: "app_bar",
            sessionRail: "session_rail",
            chatStream: "chat_stream",
            composer: "composer_bar",
            memberRail: "member_rail",
            approvalModal: "approval_modal",
            newSessionModal: "new_session_modal",
            settingsDrawer: "settings_drawer",
          },
          {
            id: "app_bar",
            component: "OrbitAppBar",
            title: "ORBIT MESH",
            subtitle: { "@path": "/session/workspace" },
            connectionState: { "@path": "/ui/connectionState" },
            theme: { "@path": "/ui/theme" },
            isTauri: opts.isTauri,
          },
          {
            id: "session_rail",
            component: "OrbitSessionRail",
            activeSessionId: { "@path": "/session/id" },
          },
          {
            id: "chat_stream",
            component: "OrbitChatStream",
            activeSessionId: { "@path": "/session/id" },
          },
          {
            id: "composer_bar",
            component: "OrbitComposer",
            busy: { "@path": "/ui/busy" },
          },
          {
            id: "member_rail",
            component: "OrbitMemberRail",
            selectedSeatId: { "@path": "/ui/selectedSeatId" },
          },
          {
            id: "approval_modal",
            component: "OrbitApprovalModal",
            visible: { "@path": "/ui/hasApproval" },
          },
          {
            id: "new_session_modal",
            component: "OrbitNewSessionModal",
            visible: { "@path": "/ui/showNewSession" },
          },
          {
            id: "settings_drawer",
            component: "OrbitSettingsDrawer",
            visible: { "@path": "/ui/showSettings" },
          },
        ],
        dataModel: {
          ui: {
            theme: opts.theme,
            connectionState: opts.connectionState,
            busy: Boolean(opts.busy),
            selectedSeatId: "",
            showNewSession: Boolean(opts.showNewSession),
            showSettings: Boolean(opts.showSettings),
            hasApproval: Boolean(opts.hasApproval),
          },
          session: {
            id: opts.activeSessionId,
            workspace: "",
          },
        },
      },
    },
  ];
}

/**
 * Emits incremental A2UI `updateDataModel` delta when console UI state changes.
 */
export function buildOrbitConsoleDataUpdateMessage(patch: {
  theme: "dark" | "light";
  connectionState: string;
  activeSessionId: string;
  workspace: string;
  busy: boolean;
  showNewSession: boolean;
  showSettings: boolean;
  hasApproval: boolean;
}): A2uiWireMessage {
  return {
    version: A2UI_PROTOCOL_VERSION,
    updateDataModel: {
      surfaceId: ORBIT_CONSOLE_SURFACE_ID,
      path: "/",
      value: {
        ui: {
          theme: patch.theme,
          connectionState: patch.connectionState,
          busy: patch.busy,
          selectedSeatId: "",
          showNewSession: patch.showNewSession,
          showSettings: patch.showSettings,
          hasApproval: patch.hasApproval,
        },
        session: {
          id: patch.activeSessionId,
          workspace: patch.workspace,
        },
      },
    },
  };
}
