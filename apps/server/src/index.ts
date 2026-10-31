#!/usr/bin/env node
import { bootServer } from "./boot.js";

async function main() {
  const args = process.argv.slice(2);
  let configPath: string | undefined;
  let portOverride: number | undefined;
  let hostOverride: string | undefined;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--config" && args[i + 1]) {
      configPath = args[i + 1];
      i++;
    } else if (args[i] === "--port" && args[i + 1]) {
      portOverride = parseInt(args[i + 1]!, 10);
      i++;
    } else if (args[i] === "--host" && args[i + 1]) {
      hostOverride = args[i + 1];
      i++;
    }
  }

  const instance = await bootServer({ configPath, logger: true });

  const host = hostOverride ?? instance.config.server.host;
  let port = portOverride ?? instance.config.server.port;

  try {
    await instance.server.listen({ host, port });
  } catch (err: any) {
    if (err.code === "EADDRINUSE") {
      console.warn(`[server] Port ${port} is in use, attempting fallback to ${port + 1}...`);
      port = port + 1;
      await instance.server.listen({ host, port });
    } else {
      throw err;
    }
  }

  const effectiveUrl = `http://${host}:${port}/?t=${instance.token}`;

  console.log("==================================================");
  console.log("  ORBIT MESH SERVER STARTED");
  console.log(`  Console URL: ${effectiveUrl}`);
  console.log("==================================================");

  let isStopping = false;
  const handleSignal = async (sig: string) => {
    if (isStopping) return;
    isStopping = true;
    console.log(`\nReceived ${sig}, shutting down gracefully (max 10s)...`);
    await instance.shutdown();
    process.exit(0);
  };

  process.once("SIGINT", () => handleSignal("SIGINT"));
  process.once("SIGTERM", () => handleSignal("SIGTERM"));
}

main().catch((err) => {
  console.error("Fatal startup error:", err);
  process.exit(1);
});
