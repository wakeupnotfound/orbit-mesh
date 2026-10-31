#!/usr/bin/env node
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
const traceArg = args.find((a) => a.startsWith("--trace="));
const hang = args.includes("--hang");

if (traceArg) {
  const traceFile = traceArg.split("=")[1];
  const content = readFileSync(traceFile, "utf8");
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (trimmed && !trimmed.startsWith("#")) {
      console.log(trimmed);
    }
  }
}

if (hang) {
  console.log(JSON.stringify({ type: "session", sessionId: "sess-hang", cwd: "/tmp" }));
  console.log(JSON.stringify({ type: "status", phase: "turn_start", turn: 1 }));
  setInterval(() => {}, 1000);
} else {
  process.exit(0);
}
