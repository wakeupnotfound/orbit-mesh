#!/usr/bin/env node
import { bootServer } from "./boot.js";

async function main() {
  const args = process.argv.slice(2);
  let configPath: string | undefined;
  let portOverride: number | undefined;
  let hostOverride: string | undefined;
  let webDistDir: string | undefined;
  let homeDir: string | undefined;
  let readyJson = false;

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
    }
  }

  const instance = await bootServer({
    configPath,
    logger: !readyJson,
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
  // When Tauri (the parent) dies or is killed (even SIGKILL), OS kernel closes stdin pipe (EOF).
  // Resuming stdin and listening to 'end'/'close' guarantees sidecar self-termination.
  if (readyJson || !process.stdin.isTTY) {
    process.stdin.resume();
    const handleStdinEof = async () => {
      await handleSignal("stdin EOF (parent process terminated)");
    };
    process.stdin.on("end", handleStdinEof);
    process.stdin.on("close", handleStdinEof);
  }
}

main().catch((err) => {
  console.error("Fatal startup error:", err.message || err);
  process.exit(1);
});
