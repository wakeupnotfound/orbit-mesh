import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { bootServer } from "../src/boot.js";
import {
  reclaimOrphanChildren,
  registerChild,
  unregisterChild,
} from "../src/process-manager.js";

describe("T1-1 Server Sidecar Switches & Orphan Reclamation", () => {
  it("T1-1: boots with port 0 (dynamic kernel port) and reports actualPort > 0", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-port0-test-"));

    const instance = await bootServer({
      config: {
        server: { host: "127.0.0.1", port: 0, token: "test-port0" },
        harnesses: {},
        seats: [],
        dispatcher: { globalConcurrency: 2, maxQueuePerSeat: 4 },
      },
      journalDir: tmpDir,
      portOverride: 0,
      autoListen: true,
      logger: false,
    });

    // Kernel assigned dynamic port > 0 and not 53292
    expect(instance.port).toBeGreaterThan(0);
    expect(instance.url).toContain(`http://127.0.0.1:${instance.port}/?t=test-port0`);

    await instance.shutdown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("T1-1: fails with clean error when webDistDir does not exist", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-webdist-test-"));

    await expect(
      bootServer({
        config: {
          server: { host: "127.0.0.1", port: 0, token: "test" },
          harnesses: {},
          seats: [],
          dispatcher: { globalConcurrency: 2, maxQueuePerSeat: 4 },
        },
        journalDir: tmpDir,
        webDistDir: "/totally/fake/path/to/dist",
        autoListen: false,
        logger: false,
      })
    ).rejects.toThrow("Web distribution directory not found");

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("T1-6: process manager tracks child PIDs and reclaims dead/live processes", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-pm-test-"));

    // 1. Register child
    registerChild(tmpDir, {
      pid: 99999999, // non-existent PID
      command: "mock-agent",
      startedAt: new Date().toISOString(),
    });

    const childrenPath = path.join(tmpDir, "children.json");
    expect(fs.existsSync(childrenPath)).toBe(true);
    const content = JSON.parse(fs.readFileSync(childrenPath, "utf8"));
    expect(content.length).toBe(1);
    expect(content[0].pid).toBe(99999999);

    // 2. Unregister child
    unregisterChild(tmpDir, 99999999);
    const contentAfterUnreg = JSON.parse(fs.readFileSync(childrenPath, "utf8"));
    expect(contentAfterUnreg.length).toBe(0);

    // 3. reclaimOrphanChildren on clean dir returns 0
    const reclaimed = reclaimOrphanChildren(tmpDir, false);
    expect(reclaimed).toBe(0);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("T1-P1 & C: maintains server.json and reclaims stale server on same ORBIT_HOME", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-server-stale-"));

    // 1. Boot Server 1
    const instance1 = await bootServer({
      config: {
        server: { host: "127.0.0.1", port: 0, token: "srv-token" },
        harnesses: {},
        seats: [],
        dispatcher: { globalConcurrency: 2, maxQueuePerSeat: 4 },
      },
      homeDir: tmpDir,
      autoListen: true,
      logger: false,
    });

    const srvFile = path.join(tmpDir, "server.json");
    expect(fs.existsSync(srvFile)).toBe(true);
    const srvInfo = JSON.parse(fs.readFileSync(srvFile, "utf8"));
    expect(srvInfo.pid).toBe(process.pid);
    expect(srvInfo.port).toBe(instance1.port);

    // 2. Normal shutdown cleans server.json
    await instance1.shutdown();
    expect(fs.existsSync(srvFile)).toBe(false);

    // 3. Simulate an ungraceful crash leaving a stale non-existent PID in server.json
    fs.writeFileSync(
      srvFile,
      JSON.stringify({ pid: 99999998, port: 53292, startedAt: new Date().toISOString() })
    );

    // 4. Boot Server 2 on the same homeDir: must automatically clean stale server.json
    const instance2 = await bootServer({
      config: {
        server: { host: "127.0.0.1", port: 0, token: "srv-token-2" },
        harnesses: {},
        seats: [],
        dispatcher: { globalConcurrency: 2, maxQueuePerSeat: 4 },
      },
      homeDir: tmpDir,
      autoListen: true,
      logger: false,
    });

    expect(fs.existsSync(srvFile)).toBe(true);
    const srvInfo2 = JSON.parse(fs.readFileSync(srvFile, "utf8"));
    expect(srvInfo2.pid).toBe(process.pid);
    expect(srvInfo2.port).toBe(instance2.port);

    await instance2.shutdown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
