#!/usr/bin/env node
import { bootServer } from "./boot.js";

async function main() {
  const args = process.argv.slice(2);
  let configPath: string | undefined;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--config" && args[i + 1]) {
      configPath = args[i + 1];
      i++;
    }
  }

  const instance = await bootServer({ configPath, logger: true });

  const host = instance.config.server.host;
  const port = instance.config.server.port;

  await instance.server.listen({ host, port });

  console.log("==================================================");
  console.log("  ORBIT MESH SERVER STARTED");
  console.log(`  Console URL: ${instance.url}`);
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
