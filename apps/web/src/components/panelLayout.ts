export type WorkspacePanelId = "sessions" | "chat" | "dev" | "members";
export type ResizablePanelId = "sessions" | "dev" | "members";

export const DEFAULT_PANEL_ORDER: readonly WorkspacePanelId[] = [
  "sessions",
  "chat",
  "dev",
  "members",
];

export interface PanelLayoutState {
  order: WorkspacePanelId[];
  widths: Record<ResizablePanelId, number>;
  diffFilesHeight: number;
  fileTreeWidth: number;
}

export const DEFAULT_PANEL_LAYOUT: PanelLayoutState = {
  order: ["sessions", "chat", "dev", "members"],
  widths: {
    sessions: 248,
    dev: 560,
    members: 284,
  },
  diffFilesHeight: 148,
  fileTreeWidth: 210,
};

export const PANEL_LIMITS: Record<
  ResizablePanelId | "diffFilesHeight" | "fileTreeWidth",
  readonly [number, number]
> = {
  sessions: [180, 440],
  dev: [340, 1100],
  members: [210, 460],
  diffFilesHeight: [72, 420],
  fileTreeWidth: [140, 420],
};

const STORAGE_KEY = "orbit.panelLayout.v1";
const MIN_CHAT_STAGE_WIDTH = 280;

/**
 * Clamps a primary panel width within bounds while guaranteeing minimum width for the chat stage.
 */
export function clampPanelWidth(
  panel: ResizablePanelId,
  width: number,
  viewportWidth?: number,
  otherPanelsWidth = 0
): number {
  const [minW, maxW] = PANEL_LIMITS[panel];
  const rounded = Math.round(Number.isFinite(width) ? width : DEFAULT_PANEL_LAYOUT.widths[panel]);
  let effectiveMax = maxW;
  if (typeof viewportWidth === "number" && Number.isFinite(viewportWidth) && viewportWidth > 0) {
    const budget = viewportWidth - otherPanelsWidth - MIN_CHAT_STAGE_WIDTH;
    effectiveMax = Math.max(minW, Math.min(maxW, Math.floor(budget)));
  }
  return Math.max(minW, Math.min(effectiveMax, rounded));
}

/**
 * Clamps inner DevWorkbench split sizes (changed-files height and file-tree width).
 */
export function clampInnerSize(
  kind: "diffFilesHeight" | "fileTreeWidth",
  value: number
): number {
  const [minV, maxV] = PANEL_LIMITS[kind];
  const rounded = Math.round(Number.isFinite(value) ? value : DEFAULT_PANEL_LAYOUT[kind]);
  return Math.max(minV, Math.min(maxV, rounded));
}

/**
 * Moves `source` panel to `target` panel's slot immutably, preserving all 4 unique panel IDs.
 */
export function reorderPanels(
  order: readonly WorkspacePanelId[],
  source: WorkspacePanelId,
  target: WorkspacePanelId
): WorkspacePanelId[] {
  const normalized = normalizePanelOrder(order);
  if (source === target) return normalized;
  const fromIdx = normalized.indexOf(source);
  const toIdx = normalized.indexOf(target);
  if (fromIdx === -1 || toIdx === -1) return normalized;
  const next = [...normalized];
  const [moved] = next.splice(fromIdx, 1);
  next.splice(toIdx, 0, moved!);
  return next;
}

/**
 * Determines which border edge holds the resize handle relative to the central chat stage.
 */
export function getResizeSideForPanel(
  order: readonly WorkspacePanelId[],
  panel: ResizablePanelId
): "left" | "right" {
  const panelIdx = order.indexOf(panel);
  const chatIdx = order.indexOf("chat");
  if (panelIdx !== -1 && chatIdx !== -1 && panelIdx < chatIdx) {
    return "right";
  }
  return "left";
}

export function isDefaultPanelOrder(order: readonly WorkspacePanelId[]): boolean {
  if (order.length !== DEFAULT_PANEL_ORDER.length) return false;
  return DEFAULT_PANEL_ORDER.every((id, idx) => order[idx] === id);
}

function normalizePanelOrder(input: unknown): WorkspacePanelId[] {
  if (!Array.isArray(input)) return [...DEFAULT_PANEL_ORDER];
  const seen = new Set<WorkspacePanelId>();
  for (const item of input) {
    if (
      (item === "sessions" || item === "chat" || item === "dev" || item === "members") &&
      !seen.has(item)
    ) {
      seen.add(item);
    }
  }
  for (const id of DEFAULT_PANEL_ORDER) {
    if (!seen.has(id)) seen.add(id);
  }
  return Array.from(seen);
}

export function loadPanelLayout(): PanelLayoutState {
  if (typeof window === "undefined") {
    return {
      order: [...DEFAULT_PANEL_LAYOUT.order],
      widths: { ...DEFAULT_PANEL_LAYOUT.widths },
      diffFilesHeight: DEFAULT_PANEL_LAYOUT.diffFilesHeight,
      fileTreeWidth: DEFAULT_PANEL_LAYOUT.fileTreeWidth,
    };
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return {
        order: [...DEFAULT_PANEL_LAYOUT.order],
        widths: { ...DEFAULT_PANEL_LAYOUT.widths },
        diffFilesHeight: DEFAULT_PANEL_LAYOUT.diffFilesHeight,
        fileTreeWidth: DEFAULT_PANEL_LAYOUT.fileTreeWidth,
      };
    }
    const parsed = JSON.parse(raw) as Partial<PanelLayoutState>;
    return {
      order: normalizePanelOrder(parsed?.order),
      widths: {
        sessions: clampPanelWidth(
          "sessions",
          parsed?.widths?.sessions ?? DEFAULT_PANEL_LAYOUT.widths.sessions
        ),
        dev: clampPanelWidth("dev", parsed?.widths?.dev ?? DEFAULT_PANEL_LAYOUT.widths.dev),
        members: clampPanelWidth(
          "members",
          parsed?.widths?.members ?? DEFAULT_PANEL_LAYOUT.widths.members
        ),
      },
      diffFilesHeight: clampInnerSize(
        "diffFilesHeight",
        parsed?.diffFilesHeight ?? DEFAULT_PANEL_LAYOUT.diffFilesHeight
      ),
      fileTreeWidth: clampInnerSize(
        "fileTreeWidth",
        parsed?.fileTreeWidth ?? DEFAULT_PANEL_LAYOUT.fileTreeWidth
      ),
    };
  } catch {
    return {
      order: [...DEFAULT_PANEL_LAYOUT.order],
      widths: { ...DEFAULT_PANEL_LAYOUT.widths },
      diffFilesHeight: DEFAULT_PANEL_LAYOUT.diffFilesHeight,
      fileTreeWidth: DEFAULT_PANEL_LAYOUT.fileTreeWidth,
    };
  }
}

export function savePanelLayout(layout: PanelLayoutState): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(layout));
  } catch {}
}
