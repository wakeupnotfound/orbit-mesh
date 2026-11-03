#!/usr/bin/env node
import fs from "node:fs";
import { bootServer } from "./boot.js";

async function main() {
  const args = process.argv.slice(2);
  let configPath: string | undefined;
  let portOverride: number | undefined;
  let hostOverride: string | undefined;
  let webDistDir: string | undefined;
  let homeDir: string | undefined;
  let readyJson = false;
  let isSidecar = false;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--config" && args[i + 1]) {
      configPath = args[i + 1];
      i++;
    } else if (args[i] === "--port" && args[i + 1] !== undefined) {
      portOverride = parseInt(args[i + 1]!, 10);
      i++;
    } else if (args[i] === "--host" && args[i + 1]) {
      hostOverride = args[i + 1];
      i++;
    } else if (args[i] === "--web-dist" && args[i + 1]) {
      webDistDir = args[i + 1];
      i++;
    } else if (args[i] === "--home" && args[i + 1]) {
      homeDir = args[i + 1];
      i++;
    } else if (args[i] === "--ready-json") {
      readyJson = true;
    } else if (args[i] === "--sidecar") {
      isSidecar = true;
    }
  }

  const instance = await bootServer({
    configPath,
    // F6-review-P1: ready-json silences only the human-readable fastify banner (pino writes
    // to stdout and would pollute the ready JSON channel). Diagnostics — the zero-harness
    // warning, probe failures, orphan reclamation — go to stderr via console.warn/log and
    // MUST stay on in sidecar mode.
    logger: !readyJson,
    diagnostics: true,
    autoListen: true,
    portOverride,
    hostOverride,
    webDistDir,
    homeDir,
  });

  if (readyJson) {
    // T1-1 & §5: Exactly ONE clean JSON line for Rust sidecar to parse port and token
    console.log(
      JSON.stringify({
        orbitReady: true,
        port: instance.port,
        token: instance.token,
        url: instance.url,
      })
    );
  } else {
    console.log("==================================================");
    console.log("  ORBIT MESH SERVER STARTED");
    console.log(`  Console URL: ${instance.url}`);
    console.log("==================================================");
  }

  let isStopping = false;
  const handleSignal = async (sig: string) => {
    if (isStopping) return;
    isStopping = true;
    if (!readyJson) {
      console.log(`\nReceived ${sig}, shutting down gracefully (max 10s)...`);
    }
    await instance.shutdown();
    process.exit(0);
  };

  process.once("SIGINT", () => handleSignal("SIGINT"));
  process.once("SIGTERM", () => handleSignal("SIGTERM"));

  // A: Stdin EOF watchdog for sidecar mode.
  // Explicit opt-in via --sidecar.
  // When Tauri (the parent) dies or is killed (even SIGKILL), OS kernel closes stdin pipe (EOF).
  // We explicitly require --sidecar (and verify stdin is an active pipe/FIFO) so non-TTY runs
  // (Docker, systemd, nohup, < /dev/null, CI background) are never prematurely killed.
  if (isSidecar) {
    let shouldWatch = true;
    try {
      const stat = fs.fstatSync(0);
      if (!stat.isFIFO() && !stat.isSocket()) {
        shouldWatch = false;
      }
    } catch {
      // Ignore if fstatSync is unavailable
    }

    if (shouldWatch) {
      process.stdin.resume();
      const handleStdinEof = async () => {
        await handleSignal("stdin EOF (parent process terminated)");
      };
      process.stdin.on("end", handleStdinEof);
      process.stdin.on("close", handleStdinEof);
    }
  }
}

main().catch((err) => {
  console.error("Fatal startup error:", err.message || err);
  process.exit(1);
});
