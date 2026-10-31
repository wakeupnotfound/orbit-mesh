#!/usr/bin/env node
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const modeArg = args.find((a) => a.startsWith("--mode="));
const mode = modeArg ? modeArg.split("=")[1] : "echo";

const delayArg = args.find((a) => a.startsWith("--delay-ms="));
const defaultDelayMs = delayArg ? parseInt(delayArg.split("=")[1], 10) : 0;

const protoArg = args.find((a) => a.startsWith("--protocol-version="));
const protocolVersion = protoArg ? parseInt(protoArg.split("=")[1], 10) : 1;

const disableLoad = args.includes("--disable-load");

process.stderr.write(`[fake-agent] started with mode=${mode}\n`);

// Slow-reader backpressure simulation
if (mode === "slow-reader") {
  process.stdin.pause();
  setTimeout(() => {
    process.stdin.resume();
  }, 100);
}

const rl = createInterface({
  input: process.stdin,
  output: process.stdout,
  terminal: false,
});

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

let requestCount = 0;
let deferredFirstRequest = null;
let sessionSeq = 0;
const activePrompts = new Map(); // sessionId -> { cancelPending: boolean, timer?: NodeJS.Timeout }
const pendingAgentRequests = new Map();

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;

  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch (err) {
    process.stderr.write(`[fake-agent] JSON parse error: ${err.message}\n`);
    return;
  }

  // Handle client responses to requests that fake-agent initiated
  if ("result" in msg || "error" in msg) {
    if (pendingAgentRequests.has(msg.id)) {
      const cb = pendingAgentRequests.get(msg.id);
      pendingAgentRequests.delete(msg.id);
      cb(msg);
    }
    return;
  }

  // Handle client notifications
  if (!("id" in msg)) {
    if (msg.method === "session/cancel") {
      const sid = msg.params?.sessionId;
      const promptState = activePrompts.get(sid);
      if (promptState) {
        promptState.cancelPending = true;
        if (promptState.timer) {
          clearTimeout(promptState.timer);
          promptState.timer = undefined;
        }
        if (promptState.onCancel) {
          promptState.onCancel();
        }
      }
    }
    if (msg.method === "test/notify") {
      process.stderr.write(`[fake-agent] notification received: ${JSON.stringify(msg.params)}\n`);
    }
    return;
  }

  // Handle client requests
  requestCount++;

  if (mode === "exit") {
    process.exit(1);
  }

  if (mode === "reverse") {
    if (requestCount === 1) {
      deferredFirstRequest = msg;
      return;
    }
    if (requestCount === 2) {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: { order: 2, params: msg.params },
      });
      setTimeout(() => {
        if (deferredFirstRequest) {
          send({
            jsonrpc: "2.0",
            id: deferredFirstRequest.id,
            result: { order: 1, params: deferredFirstRequest.params },
          });
          deferredFirstRequest = null;
        }
      }, 20);
      return;
    }
  }

  if (msg.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion,
        agentInfo: { name: "fake-agent", version: "1.0.0" },
        agentCapabilities: { streaming: true },
      },
    });
    return;
  }

  // Specific session methods
  if (msg.method === "session/new") {
    const sessionId = `sess-${++sessionSeq}`;
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        sessionId,
        receivedCwd: msg.params?.cwd,
        receivedMcpServers: msg.params?.mcpServers,
      },
    });
    return;
  }

  if (msg.method === "session/load") {
    if (disableLoad) {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        error: {
          code: -32601,
          message: "Method not found: session/load",
        },
      });
      return;
    }
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        sessionId: msg.params?.sessionId,
        modes: ["default"],
      },
    });
    return;
  }

  if (msg.method === "session/prompt") {
    const sid = msg.params?.sessionId;
    const promptBlocks = msg.params?.prompt || [];
    const textContent = promptBlocks
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join(" ");

    const promptState = { cancelPending: false };
    activePrompts.set(sid, promptState);

    // Stop reasons mapping test cases
    if (textContent.includes("EXIT")) {
      process.exit(1);
    }
    if (textContent.includes("MAX_TOKENS")) {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: { stopReason: "max_tokens" },
      });
      return;
    }
    if (textContent.includes("MAX_TURNS")) {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: { stopReason: "max_turn_requests" },
      });
      return;
    }
    if (textContent.includes("REFUSAL")) {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: { stopReason: "refusal" },
      });
      return;
    }
    if (textContent.includes("CANCELLED")) {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: { stopReason: "cancelled" },
      });
      return;
    }

    if (textContent.includes("NEVER_CANCEL")) {
      // Simulate an uncooperative agent that never answers when cancelled
      promptState.onCancel = () => {
        // Do nothing, wait for client 5s fallback
      };
      return;
    }

    if (textContent.includes("SLOW")) {
      // Emit multiple chunks with delay to test cancellation
      let chunkIdx = 0;
      const totalChunks = 20;

      const emitChunk = () => {
        if (promptState.cancelPending) {
          send({
            jsonrpc: "2.0",
            id: msg.id,
            result: { stopReason: "cancelled" },
          });
          return;
        }

        if (chunkIdx < totalChunks) {
          chunkIdx++;
          send({
            jsonrpc: "2.0",
            method: "session/update",
            params: {
              sessionId: sid,
              update: {
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text: `chunk-${chunkIdx} ` },
              },
            },
          });
          promptState.timer = setTimeout(emitChunk, 40);
        } else {
          send({
            jsonrpc: "2.0",
            id: msg.id,
            result: { stopReason: "end_turn" },
          });
        }
      };

      promptState.onCancel = () => {
        if (promptState.timer) clearTimeout(promptState.timer);
        send({
          jsonrpc: "2.0",
          id: msg.id,
          result: { stopReason: "cancelled" },
        });
      };

      promptState.timer = setTimeout(emitChunk, 20);
      return;
    }

    if (textContent.includes("PERM")) {
      const permReqId = `perm-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      pendingAgentRequests.set(permReqId, (clientResponse) => {
        // Return stopReason based on permission outcome
        const outcome = clientResponse.result?.outcome || clientResponse.error;
        send({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            stopReason: "end_turn",
            permissionOutcome: outcome,
          },
        });
      });

      send({
        jsonrpc: "2.0",
        id: permReqId,
        method: "session/request_permission",
        params: {
          sessionId: sid,
          tool: "bash",
          command: "rm -rf /tmp/test",
          options: [
            { optionId: "allow_once", kind: "allow_once", text: "Allow once" },
            { optionId: "reject_once", kind: "reject_once", text: "Reject once" },
          ],
        },
      });
      return;
    }

    // Default prompt execution:
    // Emit 3 synchronous session/update notifications
    for (let i = 1; i <= 3; i++) {
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: sid,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: `chunk-${i} ` },
          },
        },
      });
    }

    // Then send the final response
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: { stopReason: "end_turn" },
    });
    return;
  }

  if (msg.method === "hang") {
    return;
  }

  if (msg.method === "trigger_exit") {
    process.exit(1);
    return;
  }

  if (msg.method === "trigger_unknown_id") {
    send({
      jsonrpc: "2.0",
      id: "unknown-id-88888",
      result: { unsolicited: true },
    });
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: { ok: true },
    });
    return;
  }

  if (msg.method === "trigger_agent_request") {
    const agentReqId = `perm-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    pendingAgentRequests.set(agentReqId, (clientResponse) => {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          clientResponse,
          receivedId: clientResponse.id,
        },
      });
    });

    send({
      jsonrpc: "2.0",
      id: agentReqId,
      method: msg.params?.method || "session/request_permission",
      params: msg.params?.params || { tool: "bash" },
    });
    return;
  }

  if (msg.method === "echo_large") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        payloadLength: (msg.params?.payload || "").length,
        payloadByteLength: Buffer.byteLength(msg.params?.payload || "", "utf8"),
      },
    });
    return;
  }

  // Default echo
  send({
    jsonrpc: "2.0",
    id: msg.id,
    result: { echo: msg.params, method: msg.method },
  });
});

if (mode === "ignore-stdin-close") {
  process.stdin.on("end", () => {
    process.stderr.write("[fake-agent] stdin closed, ignoring EOF\n");
  });
} else {
  process.stdin.on("end", () => {
    process.exit(0);
  });
}
