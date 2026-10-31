export interface InitializeInfo {
  protocolVersion: number;
  agentInfo?: { name: string; version: string };
  agentCapabilities?: Record<string, unknown>;
}

export interface McpServerHttp {
  type: "http";
  name: string;
  url: string;
  headers?: Array<{ name: string; value: string }> | Record<string, string>;
}

export interface McpServerSse {
  type: "sse";
  name: string;
  url: string;
  headers?: Array<{ name: string; value: string }> | Record<string, string>;
}

export interface McpServerStdio {
  type?: "stdio";
  name: string;
  command: string;
  args?: string[];
  env?: Record<string, string> | Array<{ name: string; value: string }>;
}

export type McpServerSpec = McpServerHttp | McpServerSse | McpServerStdio;

export type StopReason =
  | "end_turn"
  | "max_tokens"
  | "max_turn_requests"
  | "refusal"
  | "cancelled";

export interface PromptResult {
  stopReason: StopReason;
  updateCount: number;
  durationMs: number;
}

export interface ContentBlockText {
  type: "text";
  text: string;
}

export type ContentBlock =
  | ContentBlockText
  | { type: "image"; data: string; mimeType: string }
  | { type: "audio"; data: string; mimeType: string }
  | { type: "resource_link"; uri: string; name?: string }
  | { type: "resource"; resource: unknown }
  | Record<string, unknown>;

export interface AcpUpdate {
  sessionUpdate: string;
  [key: string]: unknown;
}

export interface PermissionOption {
  optionId: string;
  kind: "allow_once" | "allow_always" | "reject_once" | "reject_always" | string;
  text?: string;
  [key: string]: unknown;
}

export interface PermissionRequest {
  sessionId: string;
  tool?: string;
  command?: string;
  options?: PermissionOption[];
  [key: string]: unknown;
}

export type PermissionOutcome =
  | { outcome: "selected"; optionId: string }
  | { outcome: "cancelled" };
