import {
  ChildSchema,
  DynamicBooleanSchema,
  DynamicStringSchema,
  type ComponentApi,
} from "@a2ui/web_core/v1_0";
import { z } from "zod";

export const A2UI_PROTOCOL_VERSION = "1.0" as const;

export const BASIC_CATALOG_ID =
  "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json" as const;

export const ORBIT_CATALOG_ID =
  "https://orbit-mesh.local/catalogs/mesh/v1/catalog.json" as const;

export const ORBIT_CONSOLE_SURFACE_ID = "orbit-console" as const;

export const OrbitShellApi = {
  name: "OrbitShell",
  schema: z.object({
    title: DynamicStringSchema,
    theme: DynamicStringSchema.optional(),
    appBar: ChildSchema,
    sessionRail: ChildSchema,
    chatStream: ChildSchema,
    composer: ChildSchema,
    memberRail: ChildSchema,
    approvalModal: ChildSchema.optional(),
    newSessionModal: ChildSchema.optional(),
    settingsDrawer: ChildSchema.optional(),
  }),
};

export const OrbitAppBarApi = {
  name: "OrbitAppBar",
  schema: z.object({
    title: DynamicStringSchema,
    subtitle: DynamicStringSchema.optional(),
    connectionState: DynamicStringSchema.optional(),
    theme: DynamicStringSchema.optional(),
    isTauri: DynamicBooleanSchema.optional(),
  }),
};

export const OrbitSessionRailApi = {
  name: "OrbitSessionRail",
  schema: z.object({
    activeSessionId: DynamicStringSchema.optional(),
  }),
};

export const OrbitMemberRailApi = {
  name: "OrbitMemberRail",
  schema: z.object({
    selectedSeatId: DynamicStringSchema.optional(),
  }),
};

export const OrbitChatStreamApi = {
  name: "OrbitChatStream",
  schema: z.object({
    activeSessionId: DynamicStringSchema.optional(),
  }),
};

export const OrbitComposerApi = {
  name: "OrbitComposer",
  schema: z.object({
    targetSeatId: DynamicStringSchema.optional(),
    busy: DynamicBooleanSchema.optional(),
  }),
};

export const OrbitApprovalModalApi = {
  name: "OrbitApprovalModal",
  schema: z.object({
    visible: DynamicBooleanSchema.optional(),
  }),
};

export const OrbitNewSessionModalApi = {
  name: "OrbitNewSessionModal",
  schema: z.object({
    visible: DynamicBooleanSchema.optional(),
  }),
};

export const OrbitSettingsDrawerApi = {
  name: "OrbitSettingsDrawer",
  schema: z.object({
    visible: DynamicBooleanSchema.optional(),
  }),
};

export const ORBIT_COMPONENT_APIS: readonly ComponentApi[] = [
  OrbitShellApi,
  OrbitAppBarApi,
  OrbitSessionRailApi,
  OrbitMemberRailApi,
  OrbitChatStreamApi,
  OrbitComposerApi,
  OrbitApprovalModalApi,
  OrbitNewSessionModalApi,
  OrbitSettingsDrawerApi,
];
