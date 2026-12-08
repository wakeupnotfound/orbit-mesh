import type {
  A2uiSurfaceState,
  ChatMessage,
  SeatView,
  SessionMeta,
  SessionTelemetry,
  TaskView,
} from "@orbit/protocol";

export interface ByokHarnessConfig {
  model: string;
  baseUrl: string;
  apiKey: string;
  disabled?: boolean;
}

export interface PersistedSessionData {
  meta: SessionMeta;
  messages: ChatMessage[];
  subThreads: Record<string, ChatMessage[]>;
  a2uiSurfaces: Record<string, A2uiSurfaceState>;
  tasks: Record<string, TaskView>;
  sessionMetrics: SessionTelemetry;
  lastSeq: number;
}

export interface StandalonePersistedState {
  version: number;
  activeSessionId: string;
  seats: SeatView[];
  disabledHarnesses: string[];
  sessions: Record<string, PersistedSessionData>;
}

const STATE_STORAGE_KEY = "orbit.standalone.v1.state";
const BYOK_STORAGE_KEY = "orbit.standalone.v1.byok";

function getBrowserStorage(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore storage access errors (private mode / sandboxed iframe / SSR)
  }
  return null;
}

export function loadStandaloneState(): StandalonePersistedState | null {
  const storage = getBrowserStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(STATE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StandalonePersistedState;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      parsed.version !== 1 ||
      !parsed.sessions ||
      !Array.isArray(parsed.seats)
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function saveStandaloneState(state: StandalonePersistedState): void {
  const storage = getBrowserStorage();
  if (!storage) return;
  try {
    storage.setItem(STATE_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore quota exceeded or restricted storage
  }
}

export function clearStandaloneState(): void {
  const storage = getBrowserStorage();
  if (!storage) return;
  try {
    storage.removeItem(STATE_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

export function loadByokConfigs(): Record<string, ByokHarnessConfig> {
  const storage = getBrowserStorage();
  if (!storage) return {};
  try {
    const raw = storage.getItem(BYOK_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    return parsed as Record<string, ByokHarnessConfig>;
  } catch {
    return {};
  }
}

export function saveByokConfigs(configs: Record<string, ByokHarnessConfig>): void {
  const storage = getBrowserStorage();
  if (!storage) return;
  try {
    storage.setItem(BYOK_STORAGE_KEY, JSON.stringify(configs));
  } catch {
    // Ignore
  }
}

export function hasAnyByokApiKey(
  configs: Record<string, ByokHarnessConfig>,
): boolean {
  return Object.values(configs).some(
    (c) => !c.disabled && typeof c.apiKey === "string" && c.apiKey.trim().length > 0,
  );
}
