import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { AgentEventSchema, type AgentEvent } from "@orbit/protocol";
import {
  AcpEventTranslator,
  type RunBinding,
} from "../src/acp/translate.js";
import { bindSession } from "../src/acp/bind.js";
import { AcpClient } from "../src/acp/client.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const FAKE_AGENT_PATH = join(__dirname, "fixtures", "fake-agent.mjs");
const TRACES_DIR = join(__dirname, "fixtures", "acp-traces");

const sampleBinding: RunBinding = {
  runId: "run_test_01",
  taskId: "tsk_test_01",
  seatId: "agent://codex/worker-1",
};

describe("AcpEventTranslator", () => {
  it("A4-2 (I1, I2, I6): lifecycle invariants run.started once, run.finished once across all 4 termination paths", () => {
    // Path 1: Normal prompt result
    const events1: AgentEvent[] = [];
    const t1 = new AcpEventTranslator(sampleBinding, (e) => events1.push(e));
    t1.start();
    t1.start(); // Duplicate start should be ignored (I1)
    t1.onPromptResult({ stopReason: "end_turn", updateCount: 0, durationMs: 10 });
    t1.onPromptResult({ stopReason: "end_turn", updateCount: 0, durationMs: 10 }); // Duplicate finished ignored (I2)
    t1.onUpdate({ sessionUpdate: "agent_message_chunk", text: "late" }); // Late update ignored (I6)

    expect(events1.map((e) => e.type)).toEqual(["run.started", "run.finished"]);
    expect(events1.every((e) => AgentEventSchema.safeParse(e).success)).toBe(true);

    // Path 2: onError
    const events2: AgentEvent[] = [];
    const t2 = new AcpEventTranslator(sampleBinding, (e) => events2.push(e));
    t2.start();
    t2.onError(new Error("Process crashed"));
    expect(events2.map((e) => e.type)).toEqual(["run.started", "run.finished"]);
    expect(events2[1]).toMatchObject({ type: "run.finished", status: "failed", error: "Process crashed" });
    expect(events2.every((e) => AgentEventSchema.safeParse(e).success)).toBe(true);

    // Path 3: onCancelled fallback
    const events3: AgentEvent[] = [];
    const t3 = new AcpEventTranslator(sampleBinding, (e) => events3.push(e));
    t3.start();
    t3.onCancelled("fallback timeout");
    expect(events3.map((e) => e.type)).toEqual(["run.started", "run.finished"]);
    expect(events3[1]).toMatchObject({ type: "run.finished", status: "cancelled" });
    expect(events3.every((e) => AgentEventSchema.safeParse(e).success)).toBe(true);

    // Path 4: onError after finished is ignored
    t1.onError(new Error("late error"));
    expect(events1.length).toBe(2);
  });

  it("A4-3: text mapping (assistant vs thought, drops empty strings, preserves unicode)", () => {
    const events: AgentEvent[] = [];
    const t = new AcpEventTranslator(sampleBinding, (e) => events.push(e));
    t.start();

    // User message chunk is dropped
    t.onUpdate({ sessionUpdate: "user_message_chunk", text: "user prompt echo" });

    // Empty text is dropped
    t.onUpdate({ sessionUpdate: "agent_message_chunk", text: "" });

    // Assistant message with unicode
    t.onUpdate({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "你好世界 «Ω»\n第二行" },
    });

    // Thought message
    t.onUpdate({
      sessionUpdate: "agent_thought_chunk",
      content: { type: "text", text: "思考中... [Δ]" },
    });

    t.onPromptResult({ stopReason: "end_turn", updateCount: 2, durationMs: 50 });

    expect(events[1]).toMatchObject({
      type: "text.delta",
      channel: "assistant",
      text: "你好世界 «Ω»\n第二行",
    });
    expect(events[2]).toMatchObject({
      type: "text.delta",
      channel: "thought",
      text: "思考中... [Δ]",
    });
    expect(events.length).toBe(4); // run.started, text.delta(assistant), text.delta(thought), run.finished
    expect(events.every((e) => AgentEventSchema.safeParse(e).success)).toBe(true);
  });

  it("A4-4 (I5): tool call and result mapping with terminal status deduplication", () => {
    const events: AgentEvent[] = [];
    const t = new AcpEventTranslator(sampleBinding, (e) => events.push(e));
    t.start();

    // Tool call
    t.onUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call_01",
      title: "bash",
      rawInput: { command: "npm test" },
    });

    // Intermediate status (in_progress) does NOT emit tool.result
    t.onUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: "call_01",
      status: "in_progress",
    });
    expect(events.filter((e) => e.type === "tool.result").length).toBe(0);

    // Terminal status (completed) emits tool.result
    t.onUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: "call_01",
      status: "completed",
      output: "3 tests passed",
    });
    expect(events.filter((e) => e.type === "tool.result").length).toBe(1);

    // Duplicate terminal status (failed or completed) is dropped (I5)
    t.onUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: "call_01",
      status: "failed",
      output: "duplicate",
    });
    expect(events.filter((e) => e.type === "tool.result").length).toBe(1);

    const resultEvent = events.find((e) => e.type === "tool.result");
    expect(resultEvent).toMatchObject({
      type: "tool.result",
      toolCallId: "call_01",
      name: "bash",
      ok: true,
      output: "3 tests passed",
    });
    expect(events.every((e) => AgentEventSchema.safeParse(e).success)).toBe(true);
  });

  it("A4-5: usage aggregation and stopReason to run.finished status and truncated mapping", () => {
    const checkStopReason = (stopReason: any, expectedStatus: string, expectedTruncated: boolean) => {
      const events: AgentEvent[] = [];
      const t = new AcpEventTranslator(sampleBinding, (e) => events.push(e));
      t.start();
      t.onUpdate({
        sessionUpdate: "usage_update",
        usage: { inputTokens: 10, outputTokens: 20, costUsd: 0.05 },
      });
      t.onPromptResult({ stopReason, updateCount: 1, durationMs: 100 });

      const finished = events.find((e) => e.type === "run.finished") as any;
      expect(finished.status).toBe(expectedStatus);
      expect(finished.truncated).toBe(expectedTruncated);
      expect(finished.usage).toEqual({
        inputTokens: 10,
        outputTokens: 20,
        costUsd: 0.05,
        durationMs: 100,
      });
      expect(AgentEventSchema.safeParse(finished).success).toBe(true);
    };

    checkStopReason("end_turn", "ok", false);
    checkStopReason("cancelled", "cancelled", false);
    checkStopReason("refusal", "failed", false);
    checkStopReason("max_tokens", "ok", true);
    checkStopReason("max_turn_requests", "ok", true);
  });

  it("A4-6 (I4): unknown ACP update kinds emit adapter.warn once per unknown kind without crashing", () => {
    const events: AgentEvent[] = [];
    const t = new AcpEventTranslator(sampleBinding, (e) => events.push(e));
    t.start();

    // Unknown kind 1 (emitted 3 times)
    t.onUpdate({ sessionUpdate: "future_unknown_1", foo: "bar" });
    t.onUpdate({ sessionUpdate: "future_unknown_1", foo: "baz" });
    t.onUpdate({ sessionUpdate: "future_unknown_1", foo: "qux" });

    // Unknown kind 2
    t.onUpdate({ sessionUpdate: "future_unknown_2", extra: 1 });

    const warns = events.filter((e) => e.type === "adapter.warn");
    expect(warns.length).toBe(2);
    expect(warns[0]).toMatchObject({
      type: "adapter.warn",
      code: "acp.unknown_update",
      message: "Unknown ACP session update kind: future_unknown_1",
    });
    expect(warns[1]).toMatchObject({
      type: "adapter.warn",
      code: "acp.unknown_update",
      message: "Unknown ACP session update kind: future_unknown_2",
    });

    expect(events.every((e) => AgentEventSchema.safeParse(e).success)).toBe(true);
  });

  it("Q1 probe: parses real ACP usage_update { used, size, cost } into usage fields", () => {
    const events: AgentEvent[] = [];
    const t = new AcpEventTranslator(sampleBinding, (e) => events.push(e));
    t.start();

    t.onUpdate({
      sessionUpdate: "usage_update",
      used: 1200,
      size: 200000,
      cost: { amount: 0.0035, currency: "USD" },
    });
    t.onPromptResult({ stopReason: "end_turn", updateCount: 1, durationMs: 20 });

    const finished = events.find((e) => e.type === "run.finished") as any;
    expect(finished.usage).toEqual({
      contextUsed: 1200,
      contextSize: 200000,
      costUsd: 0.0035,
    });
    expect(AgentEventSchema.safeParse(finished).success).toBe(true);
  });

  it("extracts token and cache usage metrics and duration fallback", () => {
    const events: AgentEvent[] = [];
    const t = new AcpEventTranslator(sampleBinding, (e) => events.push(e));
    t.start();

    t.onUpdate({
      sessionUpdate: "usage_update",
      input_tokens: 150,
      output_tokens: 300,
      cache_read_input_tokens: 850,
      cache_creation_input_tokens: 100,
    });
    t.onPromptResult({ stopReason: "end_turn", updateCount: 1, durationMs: 2000 });

    const finished = events.find((e) => e.type === "run.finished") as any;
    expect(finished.usage).toEqual({
      inputTokens: 150,
      outputTokens: 300,
      cacheReadTokens: 850,
      cacheCreationTokens: 100,
      durationMs: 2000,
    });
    expect(AgentEventSchema.safeParse(finished).success).toBe(true);
  });

  it("Q2 probe: extracts tool output from tool_call_update.content (ToolCallContent[])", () => {
    const events: AgentEvent[] = [];
    const t = new AcpEventTranslator(sampleBinding, (e) => events.push(e));
    t.start();

    t.onUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "c1",
      title: "bash",
      rawInput: { command: "echo ok" },
    });

    t.onUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: "c1",
      status: "completed",
      content: [{ type: "text", text: "extracted content output" }],
    });

    const result = events.find((e) => e.type === "tool.result") as any;
    expect(result).toBeDefined();
    expect(result.output).toBe("extracted content output");
    expect(AgentEventSchema.safeParse(result).success).toBe(true);
  });

  it("P2-2: filters known non-fatal harness warning prefixes into adapter.warn instead of polluting text.delta", () => {
    const events: AgentEvent[] = [];
    const t = new AcpEventTranslator(sampleBinding, (e) => events.push(e));
    t.start();

    // 1. Send metadata warning chunk
    t.onUpdate({
      sessionUpdate: "agent_message_chunk",
      content: {
        type: "text",
        text: "Model metadata for gemini-3.8-flash not found. Defaulting to fallback metadata; this can degrade performance and cause issues.",
      },
    });

    // 2. Send actual answer chunk
    t.onUpdate({
      sessionUpdate: "agent_message_chunk",
      content: {
        type: "text",
        text: "Real answer: 47 files",
      },
    });

    const warns = events.filter((e) => e.type === "adapter.warn");
    const deltas = events.filter((e) => e.type === "text.delta");

    // Emits harness.model_detected to update seat.actualModel, and harness.warning to log non-fatal warning
    expect(warns.length).toBe(2);
    expect(warns.some((w: any) => w.code === "harness.model_detected" && w.message === "gemini-3.8-flash")).toBe(true);
    expect(warns.some((w: any) => w.code === "harness.warning")).toBe(true);

    expect(deltas.length).toBe(1);
    expect((deltas[0] as any).text).toBe("Real answer: 47 files");
  });

  it("Q3 probe: automates start() so run.started is never skipped even if caller forgets start()", () => {
    const events: AgentEvent[] = [];
    const t = new AcpEventTranslator(sampleBinding, (e) => events.push(e));

    // Caller does NOT call t.start()
    t.onUpdate({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "direct text" },
    });
    t.onPromptResult({ stopReason: "end_turn", updateCount: 1, durationMs: 10 });

    expect(events.length).toBe(3);
    expect(events[0]!.type).toBe("run.started");
    expect(events[1]!.type).toBe("text.delta");
    expect(events[2]!.type).toBe("run.finished");
  });

  it("Q4 probe: deduplicates duplicate terminal status even when toolCallId is missing", () => {
    const events: AgentEvent[] = [];
    const t = new AcpEventTranslator(sampleBinding, (e) => events.push(e));
    t.start();

    // Tool call without id
    t.onUpdate({
      sessionUpdate: "tool_call",
      title: "read_file",
      rawInput: { path: "a.txt" },
    });

    // Duplicate terminal updates
    t.onUpdate({
      sessionUpdate: "tool_call_update",
      title: "read_file",
      status: "completed",
      output: "content 1",
    });
    t.onUpdate({
      sessionUpdate: "tool_call_update",
      title: "read_file",
      status: "completed",
      output: "content duplicate",
    });

    const results = events.filter((e) => e.type === "tool.result");
    expect(results.length).toBe(1);
    expect((results[0] as any).output).toBe("content 1");
  });

});

describe("A4-7: Contract Replay", () => {
  function replayTrace(filePath: string): AgentEvent[] {
    const content = readFileSync(filePath, "utf8");
    const lines = content.split("\n").filter((l) => l.trim().length > 0 && !l.startsWith("#"));

    const events: AgentEvent[] = [];
    const translator = new AcpEventTranslator(sampleBinding, (e) => {
      // Validate every single event with AgentEventSchema.parse
      const validated = AgentEventSchema.parse(e);
      events.push(validated);
    });

    translator.start();

    for (const line of lines) {
      const msg = JSON.parse(line.trim());
      if (msg.method === "session/update" && msg.params?.update) {
        translator.onUpdate(msg.params.update);
      } else if ("result" in msg && msg.result?.stopReason) {
        translator.onPromptResult({
          stopReason: msg.result.stopReason,
          updateCount: 0,
          durationMs: 0,
        });
      }
    }

    return events;
  }

  const traces = [
    "codex-basic.jsonl",
    "codex-tool.jsonl",
    "codex-cancelled.jsonl",
    "synthetic-unknown.jsonl",
  ];

  for (const traceFile of traces) {
    it(`replays ${traceFile} deterministically with all events satisfying schema`, () => {
      const fullPath = join(TRACES_DIR, traceFile);

      // Run 1
      const events1 = replayTrace(fullPath);
      // Run 2
      const events2 = replayTrace(fullPath);

      // Verify determinism: byte-for-byte identical output
      expect(JSON.stringify(events1)).toBe(JSON.stringify(events2));

      // Invariants check
      expect(events1[0]!.type).toBe("run.started");
      expect(events1[events1.length - 1]!.type).toBe("run.finished");
    });
  }
});

describe("A4-8: bindSession end-to-end integration", () => {
  it("binds AcpSession to AcpEventTranslator and produces valid event stream with fake agent", async () => {
    const client = await AcpClient.spawn({
      command: process.execPath,
      args: [FAKE_AGENT_PATH, "--mode=session"],
      cwd: process.cwd(),
      requestTimeoutMs: 5000,
    });
    const session = await client.newSession({ cwd: process.cwd() });

    const emittedEvents: AgentEvent[] = [];
    const translator = bindSession(session, sampleBinding, (e) => {
      // Every event passes zod schema
      const validated = AgentEventSchema.parse(e);
      emittedEvents.push(validated);
    });

    translator.start();

    const promptResult = await session.prompt("Hello agent!");
    translator.onPromptResult(promptResult);

    expect(translator.finished).toBe(true);

    const eventTypes = emittedEvents.map((e) => e.type);
    expect(eventTypes[0]).toBe("run.started");
    expect(eventTypes[eventTypes.length - 1]).toBe("run.finished");

    // Check text deltas were delivered
    const textDeltas = emittedEvents.filter((e) => e.type === "text.delta");
    expect(textDeltas.length).toBe(3);

    await client.close();
  });
});
