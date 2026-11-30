#!/usr/bin/env node
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

let triple = "";
const arch = os.arch();
const platform = os.platform();

if (platform === "darwin") {
  triple = arch === "arm64" ? "aarch64-apple-darwin" : "x86_64-apple-darwin";
} else if (platform === "linux") {
  triple = arch === "arm64" ? "aarch64-unknown-linux-gnu" : "x86_64-unknown-linux-gnu";
} else if (platform === "win32") {
  triple = arch === "arm64" ? "aarch64-pc-windows-msvc" : "x86_64-pc-windows-msvc";
}

console.log(`[build-sidecar] Target triple: ${triple}`);

// Project root
const projectRoot = path.resolve(import.meta.dirname, "../../..");
const outDir = path.resolve(import.meta.dirname, "../src-tauri/binaries");
if (!fs.existsSync(outDir)) {
  fs.mkdirSync(outDir, { recursive: true });
}

const outName = `orbit-server-${triple}${platform === "win32" ? ".exe" : ""}`;
const outPath = path.join(outDir, outName);

console.log(`[build-sidecar] Compiling server binary via bun to ${outPath}...`);
execSync(`bun build --compile apps/server/src/index.ts --outfile "${outPath}"`, {
  cwd: projectRoot,
  stdio: "inherit",
});

const stat = fs.statSync(outPath);
console.log(`[build-sidecar] Successfully built: ${outName} (${(stat.size / 1024 / 1024).toFixed(1)} MB)`);

const debugTargetDir = path.resolve(import.meta.dirname, "../src-tauri/target/debug");
if (fs.existsSync(debugTargetDir)) {
  const debugBinName = `orbit-server${platform === "win32" ? ".exe" : ""}`;
  const debugBinPath = path.join(debugTargetDir, debugBinName);
  fs.copyFileSync(outPath, debugBinPath);
  fs.chmodSync(debugBinPath, 0o755);
  console.log(`[build-sidecar] Synced debug sidecar to ${debugBinPath}`);

  const webDistDir = path.resolve(projectRoot, "apps/web/dist");
  const debugWebDir = path.join(debugTargetDir, "web");
  if (fs.existsSync(webDistDir)) {
    fs.rmSync(debugWebDir, { recursive: true, force: true });
    fs.cpSync(webDistDir, debugWebDir, { recursive: true });
    console.log(`[build-sidecar] Synced web dist to ${debugWebDir}`);
  }
}
