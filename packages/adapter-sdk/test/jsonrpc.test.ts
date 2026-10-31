import { describe, it, expect } from "vitest";
import {
  isRequest,
  isResponse,
  isNotification,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type JsonRpcNotification,
} from "../src/acp/jsonrpc.js";

describe("JSON-RPC Type Guards", () => {
  it("test #5: guards are strictly mutually exclusive and responses are never classified as requests", () => {
    const responseSuccess: JsonRpcResponse = {
      jsonrpc: "2.0",
      id: 1,
      result: { protocolVersion: 1 },
    };

    const responseError: JsonRpcResponse = {
      jsonrpc: "2.0",
      id: "abc-123",
      error: { code: -32601, message: "Method not found" },
    };

    const request: JsonRpcRequest = {
      jsonrpc: "2.0",
      id: 1,
      method: "session/prompt",
      params: { text: "hello" },
    };

    const notification: JsonRpcNotification = {
      jsonrpc: "2.0",
      method: "session/update",
      params: { chunk: "test" },
    };

    // Response tests
    expect(isResponse(responseSuccess)).toBe(true);
    expect(isRequest(responseSuccess)).toBe(false);
    expect(isNotification(responseSuccess)).toBe(false);

    expect(isResponse(responseError)).toBe(true);
    expect(isRequest(responseError)).toBe(false);
    expect(isNotification(responseError)).toBe(false);

    // Request tests
    expect(isRequest(request)).toBe(true);
    expect(isResponse(request)).toBe(false);
    expect(isNotification(request)).toBe(false);

    // Notification tests
    expect(isNotification(notification)).toBe(true);
    expect(isRequest(notification)).toBe(false);
    expect(isResponse(notification)).toBe(false);

    // Non-JSON-RPC and malformed objects
    expect(isResponse(null)).toBe(false);
    expect(isRequest(null)).toBe(false);
    expect(isNotification(null)).toBe(false);

    expect(isResponse("plain string")).toBe(false);
    expect(isRequest({ jsonrpc: "1.0", method: "test", id: 1 })).toBe(false);
    expect(isResponse({ jsonrpc: "2.0", id: 1 })).toBe(false); // missing result/error
    expect(isRequest({ jsonrpc: "2.0", method: "test" })).toBe(false); // missing id
  });
});
