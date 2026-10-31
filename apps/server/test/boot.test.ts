import { describe, it, expect } from "vitest";
import { FakeAdapter } from "@orbit/adapter-sdk";
import { bootServer } from "../src/boot.js";
import { loadConfig } from "../src/config.js";

describe("Server Boot & Config (C1-2, C1-8)", () => {
  it("loads default config cleanly when no file exists", () => {
    const config = loadConfig("/non/existent/orbit.config.json");
    expect(config.server.host).toBe("127.0.0.1");
    expect(config.server.port).toBe(53292);
    expect(config.dispatcher.globalConcurrency).toBe(4);
  });

  it("boots with missing harness without crashing (fault tolerance)", async () => {
    const instance = await bootServer({
      config: {
        server: { host: "127.0.0.1", port: 59991, token: "test-token" },
        harnesses: {
          codex: { command: "__non_existent_codex_bin__", args: [] },
        },
        seats: [
          {
            seatId: "agent://codex/main",
            harness: "codex",
            cwd: process.cwd(),
            role: "lead",
          },
        ],
        dispatcher: { globalConcurrency: 2, maxQueuePerSeat: 4 },
      },
      logger: false,
    });

    expect(instance).toBeDefined();
    expect(instance.token).toBe("test-token");
    // Missing harness seat is registered with offline status, server survives
    expect(instance.registry.list().length).toBe(1);
    expect(instance.registry.get("agent://codex/main")?.status).toBe("offline");

    await instance.shutdown();
  });

  it("boots cleanly with FakeAdapter and shuts down within 10s watchdog", async () => {
    const fakeAdapter = new FakeAdapter("codex");
    const adaptersOverride = new Map([["codex", fakeAdapter]]);

    const instance = await bootServer({
      config: {
        server: { host: "127.0.0.1", port: 59992, token: "auto" },
        harnesses: {},
        seats: [
          {
            seatId: "agent://codex/main",
            harness: "codex",
            cwd: process.cwd(),
            role: "lead",
          },
        ],
        dispatcher: { globalConcurrency: 4, maxQueuePerSeat: 8 },
      },
      adaptersOverride,
      logger: false,
    });

    expect(instance.token.length).toBeGreaterThanOrEqual(16);
    expect(instance.registry.list().length).toBe(1);

    const startTime = Date.now();
    await instance.shutdown();
    const shutdownDuration = Date.now() - startTime;

    expect(shutdownDuration).toBeLessThan(10000);
  });
});
