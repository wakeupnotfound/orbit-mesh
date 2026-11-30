export * from "./catalog.js";

export type A2uiWireMessage = Record<string, unknown>;

export interface A2uiSurfaceRecord {
  surfaceId: string;
  catalogId?: string;
  title?: string;
  messages: A2uiWireMessage[];
  sourceSeatId?: string;
  taskId?: string;
  runId?: string;
  updatedAt: number;
}

export interface CompiledA2uiSurface {
  surfaceId: string;
  messages: A2uiWireMessage[];
  format: "express" | "json";
}

export interface CompiledAgentUiResult {
  plainText: string;
  surfaces: CompiledA2uiSurface[];
  errors: string[];
}

const A2UI_TAG_PATTERN = /<a2ui\b[^>]*>[\s\S]*?<\/a2ui>/i;

/** Returns true when agent text contains a complete `<a2ui>...</a2ui>` Express block. */
export function hasA2uiExpressTags(text: string): boolean {
  return A2UI_TAG_PATTERN.test(text);
}

/** Extracts `surfaceId` from an A2UI v1.0 wire message if present. */
export function extractSurfaceId(message: A2uiWireMessage): string | undefined {
  for (const key of [
    "createSurface",
    "updateComponents",
    "updateDataModel",
    "deleteSurface",
  ] as const) {
    const body = message[key];
    if (body && typeof body === "object" && "surfaceId" in body) {
      const sid = (body as { surfaceId?: unknown }).surfaceId;
      if (typeof sid === "string" && sid.trim().length > 0) {
        return sid;
      }
    }
  }
  return undefined;
}

/** Groups an array of A2UI wire messages by `surfaceId`, preserving order. */
export function groupA2uiMessagesBySurface(
  messages: readonly A2uiWireMessage[],
  fallbackSurfaceId = "agent-surface",
): Array<{ surfaceId: string; messages: A2uiWireMessage[] }> {
  const buckets = new Map<string, A2uiWireMessage[]>();
  for (const msg of messages) {
    const sid = extractSurfaceId(msg) ?? fallbackSurfaceId;
    const list = buckets.get(sid);
    if (list) {
      list.push(msg);
    } else {
      buckets.set(sid, [msg]);
    }
  }
  return [...buckets.entries()].map(([surfaceId, grouped]) => ({
    surfaceId,
    messages: grouped,
  }));
}

/**
 * Normalizes outbound A2UI messages onto v1.0 ("1.0") envelope conventions and
 * assigns a deterministic `surfaceId` fallback if omitted.
 */
export function normalizeA2uiMessages(
  messages: readonly A2uiWireMessage[],
  options: {
    defaultSurfaceId?: string;
    defaultCatalogId?: string;
  } = {},
): A2uiWireMessage[] {
  const fallbackSurfaceId = options.defaultSurfaceId ?? "agent-surface";
  const fallbackCatalogId =
    options.defaultCatalogId ??
    "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json";

  return messages.map((raw) => {
    const msg: A2uiWireMessage = { ...raw };
    if (msg.version === undefined || msg.version === "v1.0") {
      msg.version = "1.0";
    }
    if (msg.createSurface && typeof msg.createSurface === "object") {
      const cs = { ...(msg.createSurface as Record<string, unknown>) };
      if (!cs.surfaceId) cs.surfaceId = fallbackSurfaceId;
      if (!cs.catalogId) cs.catalogId = fallbackCatalogId;
      msg.createSurface = cs;
    } else if (
      msg.updateComponents &&
      typeof msg.updateComponents === "object"
    ) {
      const uc = { ...(msg.updateComponents as Record<string, unknown>) };
      if (!uc.surfaceId) uc.surfaceId = fallbackSurfaceId;
      msg.updateComponents = uc;
    } else if (
      msg.updateDataModel &&
      typeof msg.updateDataModel === "object"
    ) {
      const udm = { ...(msg.updateDataModel as Record<string, unknown>) };
      if (!udm.surfaceId) udm.surfaceId = fallbackSurfaceId;
      msg.updateDataModel = udm;
    } else if (msg.deleteSurface && typeof msg.deleteSurface === "object") {
      const ds = { ...(msg.deleteSurface as Record<string, unknown>) };
      if (!ds.surfaceId) ds.surfaceId = fallbackSurfaceId;
      msg.deleteSurface = ds;
    }
    return msg;
  });
}
