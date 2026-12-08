#!/usr/bin/env node
import { spawn } from "node:child_process";
import path from "node:path";
import fs from "node:fs";

const repoRoot = path.resolve(import.meta.dirname, "../../..");
const localCargoBin = path.join(repoRoot, ".cargo", "bin");
const localRustup = path.join(repoRoot, ".rustup");
const localCargo = path.join(repoRoot, ".cargo");

const env = { ...process.env };
if (fs.existsSync(localCargoBin)) {
  env.PATH = `${localCargoBin}${path.delimiter}${env.PATH || ""}`;
}
if (fs.existsSync(localRustup) && !env.RUSTUP_HOME) {
  env.RUSTUP_HOME = localRustup;
}
if (fs.existsSync(localCargo) && !env.CARGO_HOME) {
  env.CARGO_HOME = localCargo;
}

const args = process.argv.slice(2);
const tauriJs = path.resolve(repoRoot, "node_modules", "@tauri-apps", "cli", "tauri.js");
const tauriBin = path.resolve(
  repoRoot,
  "node_modules",
  ".bin",
  process.platform === "win32" ? "tauri.cmd" : "tauri"
);

const child = fs.existsSync(tauriJs)
  ? spawn(process.execPath, [tauriJs, ...args], {
      stdio: "inherit",
      env,
      cwd: path.resolve(import.meta.dirname, ".."),
    })
  : spawn(tauriBin, args, {
      stdio: "inherit",
      env,
      shell: process.platform === "win32",
      cwd: path.resolve(import.meta.dirname, ".."),
    });

child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  process.exit(code ?? 0);
});
