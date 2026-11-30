import { describe, it, expect } from "vitest";
import {
  parseVersionFromOutput,
  probeCliVersion,
  HarnessVersionService,
  KNOWN_HARNESSES,
} from "../src/version.js";
import { SeatRegistry } from "@orbit/orchestrator";

describe("S1-2 probeHarnessVersion & Parser Invariants", () => {
  it("Rule 1: takes the last non-empty line of output when noisy warning prefixes are present", () => {
    const codexNoisyOutput = `WARNING: proceeding, even though we could not create PATH aliases: Operation not permitted (os error 1)
WARNING: proceeding, even though we could not update PATH: Operation not permitted (os error 1)
codex-cli 0.153.4`;

    const version = parseVersionFromOutput(codexNoisyOutput);
    expect(version).toBe("0.153.4");
  });

  it("Rule 2: parses semver with prerelease tags (e.g. 0.2.1-rc.5, 2.0.0-beta.2)", () => {
    const dshPrereleaseOutput = "0.2.1-rc.5";
    expect(parseVersionFromOutput(dshPrereleaseOutput)).toBe("0.2.1-rc.5");

    const claudeOutput = "2.1.309 (Claude Code)";
    expect(parseVersionFromOutput(claudeOutput)).toBe("2.1.309");

    const betaOutput = "OpenCode CLI v1.0.0-alpha.12 (darwin-arm64)";
    expect(parseVersionFromOutput(betaOutput)).toBe("1.0.0-alpha.12");
  });

  it("Rule 3: returns status: missing without crashing when binary does not exist (ENOENT)", async () => {
    const probe = await probeCliVersion(["non_existent_binary_xyz_123", "--version"]);
    expect(probe.status).toBe("missing");
    expect(probe.error).toContain("Command not found");
  });

  it("Rule 4: returns status: error with timeout message when version command hangs", async () => {
    // Hang using sleep 10 with 150ms timeout
    const probe = await probeCliVersion(["sleep", "10"], 150);
    expect(probe.status).toBe("error");
    expect(probe.error).toContain("timed out");
  });

  it("S1-2 & S1-3: HarnessVersionService caches results for 10 minutes and refreshes on forceRefresh", async () => {
    const service = new HarnessVersionService();
    const config = {
      server: { host: "127.0.0.1", port: 53292, token: "test" },
      harnesses: {
        codex: {
          command: "codex",
          args: [],
          versionCommand: ["echo", "codex-cli 0.153.4"],
        },
      },
      seats: [],
      dispatcher: { globalConcurrency: 4, maxQueuePerSeat: 8 },
    };
    const registry = new SeatRegistry();

    // First probe: populates cache
    const views1 = await service.getHarnessViews(config as any, registry);
    expect(views1.length).toBe(KNOWN_HARNESSES.length);
    const codexView1 = views1.find((v) => v.id === "codex");
    expect(codexView1?.status).toBe("ok");
    expect(codexView1?.cliVersion).toBe("0.153.4");

    // Second call: returns cached directly
    const views2 = await service.getHarnessViews(config as any, registry);
    expect(views2).toBe(views1); // Reference equality from cache

    // Force refresh: produces new results
    const views3 = await service.getHarnessViews(config as any, registry, true);
    expect(views3).not.toBe(views1);
    expect(views3.length).toBe(KNOWN_HARNESSES.length);
  });
});
