#!/usr/bin/env node
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const modeArg = args.find((a) => a.startsWith("--mode="));
const mode = modeArg ? modeArg.split("=")[1] : "echo";

// Emit a stderr log line on startup to verify stderr separation
process.stderr.write(`[fake-agent] started with mode=${mode}\n`);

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
    // Notification received, do not reply
    return;
  }

  // Handle client requests
  requestCount++;

  if (mode === "exit") {
    process.exit(1);
  }

  if (mode === "reverse") {
    // Reverse response order: hold the 1st request, answer the 2nd first, then the 1st
    if (requestCount === 1) {
      deferredFirstRequest = msg;
      return;
    }
    if (requestCount === 2) {
      // Send 2nd response first
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: { order: 2, params: msg.params },
      });
      // Then send the 1st response after a short delay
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

  // Specific method handlers across modes
  if (msg.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: { protocolVersion: 1 },
    });
    return;
  }

  if (msg.method === "hang") {
    // Intentionally never respond, trigger timeout
    return;
  }

  if (msg.method === "trigger_exit") {
    process.exit(1);
    return;
  }

  if (msg.method === "trigger_unknown_id") {
    // Send an unsolicited response with an unknown id, then send proper response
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
    // Fake agent initiates a request to the client
    const agentReqId = `perm-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    pendingAgentRequests.set(agentReqId, (clientResponse) => {
      // Reply to client's trigger request with what client responded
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

const pendingAgentRequests = new Map();

if (mode === "ignore-stdin-close") {
  // Do not exit on stdin end; wait for SIGTERM / SIGKILL
  process.stdin.on("end", () => {
    process.stderr.write("[fake-agent] stdin closed, ignoring EOF\n");
  });
} else {
  process.stdin.on("end", () => {
    process.exit(0);
  });
}
