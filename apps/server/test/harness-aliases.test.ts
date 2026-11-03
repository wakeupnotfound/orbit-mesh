import { describe, it, expect } from "vitest";
import { agentNameMatchesHarness, HARNESS_ALIASES } from "@orbit/protocol";

describe("F6-P3-1 shared harness aliases", () => {
  it("matches known aliases without false positives", () => {
    expect(agentNameMatchesHarness("DeepSeek Harness", "dsh")).toBe(true);
    expect(agentNameMatchesHarness("DeepSeek Harness", "claude-code")).toBe(false);
    expect(agentNameMatchesHarness("Claude Code", "claude-code")).toBe(true);
    expect(agentNameMatchesHarness("codex-cli", "codex")).toBe(true);
    expect(agentNameMatchesHarness("unknown-agent", "dsh")).toBe(false);
  });
  it("exports the full shared table", () => {
    expect(Object.keys(HARNESS_ALIASES).sort()).toEqual(
      ["claude-code", "codex", "dsh", "hermes", "openclaw", "opencode"].sort()
    );
  });
});
