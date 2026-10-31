export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: string | number;
  method: string;
  params?: unknown;
}

export interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: JsonRpcError;
}

export interface JsonRpcNotification {
  jsonrpc: "2.0";
  method: string;
  params?: unknown;
}

function isJsonObject(m: unknown): m is Record<string, unknown> {
  return typeof m === "object" && m !== null && !Array.isArray(m);
}

/**
 * Type guard for JSON-RPC 2.0 Response.
 * Response has id (string | number | null), result or error, and NO method.
 */
export function isResponse(m: unknown): m is JsonRpcResponse {
  if (!isJsonObject(m) || m["jsonrpc"] !== "2.0") return false;
  if ("method" in m && m["method"] !== undefined) return false;
  const id = m["id"];
  const hasValidId = typeof id === "string" || typeof id === "number" || id === null;
  if (!hasValidId) return false;
  return "result" in m || "error" in m;
}

/**
 * Type guard for JSON-RPC 2.0 Request.
 * Request has method (string) and id (string | number).
 */
export function isRequest(m: unknown): m is JsonRpcRequest {
  if (!isJsonObject(m) || m["jsonrpc"] !== "2.0") return false;
  if (typeof m["method"] !== "string") return false;
  const id = m["id"];
  return typeof id === "string" || typeof id === "number";
}

/**
 * Type guard for JSON-RPC 2.0 Notification.
 * Notification has method (string) and NO id.
 */
export function isNotification(m: unknown): m is JsonRpcNotification {
  if (!isJsonObject(m) || m["jsonrpc"] !== "2.0") return false;
  if (typeof m["method"] !== "string") return false;
  return !("id" in m) || m["id"] === undefined;
}
