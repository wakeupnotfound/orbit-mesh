import { describe, expect, it } from "vitest";
import {
  basicCatalog,
  MessageProcessor,
  type ProcessableMessage,
} from "@a2ui/web_core/v1_0";
import type { ServerFrame } from "@orbit/protocol";
import { initialStoreState, reduceAction, type StoreState } from "../src/state/reduce.js";
import { StandaloneEngine } from "../src/standalone/engine.js";
import {
  buildActionFollowupCard,
  buildCodeReviewCard,
  buildExamSprintCard,
  buildRagEvaluationCard,
} from "../src/standalone/a2uiCards.js";
import { STUDYHACK_STARTER_SCENARIOS } from "../src/standalone/scenarios.js";

function validateA2uiWireMessages(
  messages: Record<string, unknown>[],
  surfaceId: string,
): string[] {
  const errors: string[] = [];
  const proc = new MessageProcessor(
    [basicCatalog],
    async () => {},
    {
      version: "1.0",
      reportErrorsOnly: true,
      errorHandler: (err) => {
        errors.push(err.error?.message || "A2UI validation error");
      },
    },
  );
  proc.processMessages(messages as unknown as ProcessableMessage[]);
  const surface = proc.model.getSurface(surfaceId);
  if (!surface) {
    errors.push(`Missing surface ${surfaceId}`);
  }
  proc.dispose();
  return errors;
}

describe("Orbit Mesh Standalone Browser Sandbox", () => {
  it("validates all StudyHack A2UI v1.0 card builders through MessageProcessor with zero errors", () => {
    expect(validateA2uiWireMessages(buildRagEvaluationCard("rag-1", "benchmarked"), "rag-1")).toEqual([]);
    expect(validateA2uiWireMessages(buildRagEvaluationCard("rag-2", "dry_run"), "rag-2")).toEqual([]);
    expect(validateA2uiWireMessages(buildCodeReviewCard("cr-1", false), "cr-1")).toEqual([]);
    expect(validateA2uiWireMessages(buildCodeReviewCard("cr-2", true), "cr-2")).toEqual([]);
    expect(validateA2uiWireMessages(buildExamSprintCard("exam-1", 0), "exam-1")).toEqual([]);
    expect(validateA2uiWireMessages(buildExamSprintCard("exam-2", 1), "exam-2")).toEqual([]);
    expect(
      validateA2uiWireMessages(
        buildActionFollowupCard(
          "act-1",
          "测试卡片",
          "副标题",
          "1. **步骤一**：核验输出。",
          [{ id: "b1", label: "继续", eventName: "next_step", variant: "primary" }],
        ),
        "act-1",
      ),
    ).toEqual([]);
  });

  it("boots StandaloneTransport with connected snapshot, 3 StudyHack seats, and welcome session", () => {
    const engine = new StandaloneEngine({ stepDelayMs: 0 });
    const session = engine.getActiveSession();
    expect(session.id).toBeTruthy();

    const transport = engine.createTransport(session.id);
    const frames: ServerFrame[] = [];
    transport.onFrame((f) => frames.push(f));
    transport.connect();

    expect(frames.length).toBeGreaterThanOrEqual(2);
    expect(frames[0]?.type).toBe("hello");
    const snap = frames[1];
    expect(snap?.type).toBe("snapshot");
    if (snap?.type === "snapshot") {
      expect(snap.seq).toBeGreaterThanOrEqual(1);
      expect(snap.payload.seats).toHaveLength(3);
      expect(snap.payload.seats.some((s) => s.role === "lead")).toBe(true);
    }
    transport.disconnect();
  });

  it("runs RAG scenario with delegation, approval flow, A2UI surface output, and follow-up action", async () => {
    const engine = new StandaloneEngine({ stepDelayMs: 0 });
    const session = engine.getActiveSession();
    const transport = engine.createTransport(session.id);

    let store: StoreState = { ...initialStoreState };
    const frames: ServerFrame[] = [];
    let approvalResponded = false;

    transport.onFrame((frame) => {
      frames.push(frame);
      store = reduceAction(store, { kind: "frame", frame });
      if (
        !approvalResponded &&
        frame.type === "event" &&
        frame.payload.type === "approval.requested"
      ) {
        approvalResponded = true;
        const approvalId = frame.payload.approvalId;
        queueMicrotask(() => {
          transport.send({
            v: 1,
            type: "approval",
            payload: { approvalId, optionId: "allow" },
          });
        });
      }
    });

    transport.connect();

    const ragScenario = STUDYHACK_STARTER_SCENARIOS[0]!;
    transport.send({
      v: 1,
      type: "send",
      payload: {
        text: ragScenario.prompt,
        clientMsgId: "cmsg_rag_1",
        sessionId: session.id,
      },
    });

    await new Promise((r) => setTimeout(r, 80));

    expect(approvalResponded).toBe(true);
    expect(store.isSubmitting).toBe(false);
    expect(Object.keys(store.a2uiSurfaces).length).toBe(1);
    expect(store.sessionMetrics.totalTokens).toBeGreaterThan(0);
    expect(store.sessionMetrics.outputDurationMs).toBeGreaterThan(0);
    expect(store.sessionMetrics.cacheReadTokens).toBeGreaterThan(0);
    expect(store.messages.some((m) => m.delegation?.status === "done")).toBe(true);

    // Lead intro and Lead final summary must be two separate messages (never glued together)
    const leadAssistantTexts = store.messages.filter(
      (m) => m.senderRole === "lead" && m.channel === "assistant" && !m.toolCall && !m.report && m.text,
    );
    expect(leadAssistantTexts.length).toBe(2);
    expect(leadAssistantTexts[0]!.text).toContain("收到科研调研需求");
    expect(leadAssistantTexts[1]!.text).toContain("已汇总");

    const surfaceId = Object.keys(store.a2uiSurfaces)[0]!;
    const surfaceState = store.a2uiSurfaces[surfaceId]!;
    expect(validateA2uiWireMessages(surfaceState.messages, surfaceId)).toEqual([]);

    // Trigger A2UI button action
    transport.send({
      v: 1,
      type: "a2ui.action",
      payload: {
        surfaceId,
        name: "generate_bib_checklist",
        sourceComponentId: "btn_bib",
        context: { topic: "rag-eval" },
        sessionId: session.id,
        targetSeatId: surfaceState.sourceSeatId,
        clientMsgId: "cmsg_act_1",
      },
    });

    await new Promise((r) => setTimeout(r, 50));

    expect(Object.keys(store.a2uiSurfaces).length).toBe(2);
    expect(
      frames.some(
        (f) => f.type === "event" && f.payload.type === "text.delta" && f.payload.text.includes("BibTeX"),
      ),
    ).toBe(true);

    transport.disconnect();
  });

  it("supports session CRUD, seat management, recall/edit, compact, and BYOK config persistence", async () => {
    const engine = new StandaloneEngine({ stepDelayMs: 0 });
    const created = await engine.createSession({
      title: "离散数学作业协作",
      workspace: "~/StudyHack/exam-sprint",
    });
    expect(created.title).toBe("离散数学作业协作");

    await engine.renameSession(created.id, "离散数学期中冲刺");
    expect(engine.listSessions().some((s) => s.title === "离散数学期中冲刺")).toBe(true);

    const addedSeat = await engine.addSeat({
      seatId: "agent://hermes/worker-1",
      harness: "hermes",
      cwd: created.workspace,
      role: "worker",
      label: "公式校验-Hermes",
    });
    expect(addedSeat.seatId).toBe("agent://hermes/worker-1");

    await engine.toggleSeatDisabled(addedSeat.seatId, true);
    expect(engine.getSeats().find((s) => s.seatId === addedSeat.seatId)?.disabled).toBe(true);

    await engine.setSeatRole(addedSeat.seatId, "lead");
    expect(engine.getSeats().find((s) => s.seatId === addedSeat.seatId)?.role).toBe("lead");

    await engine.removeSeat(addedSeat.seatId);
    expect(engine.getSeats().some((s) => s.seatId === addedSeat.seatId)).toBe(false);

    // Ensure at least one lead seat remains for tests
    await engine.setSeatRole("agent://claude-code/lead", "lead");

    await engine.saveHarnessConfig("claude-code", {
      model: "qwen-plus",
      baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      apiKey: "sk-test-123456",
    });
    expect(engine.hasByokConfigured()).toBe(true);
    const configs = engine.getHarnessConfigs();
    expect(configs.find((c) => c.id === "claude-code")?.hasApiKey).toBe(true);

    const transport = engine.createTransport(created.id);
    let store: StoreState = { ...initialStoreState };
    transport.onFrame((f) => {
      store = reduceAction(store, { kind: "frame", frame: f });
    });
    transport.connect();

    await engine.compactSession(created.id);
    expect(store.messages.some((m) => m.text?.includes("上下文压缩"))).toBe(true);

    await engine.archiveSession(created.id);
    expect(engine.listSessions(false).some((s) => s.id === created.id)).toBe(false);

    transport.disconnect();
  });

  it("routes Code Review starter prompt with @文献速读-DSH to code_review instead of rag_survey", async () => {
    const engine = new StandaloneEngine({ stepDelayMs: 0 });
    const session = await engine.createSession({
      title: "Code Review 回归验证",
      workspace: "~/StudyHack/ml-course-project",
    });
    const transport = engine.createTransport(session.id);

    let store: StoreState = { ...initialStoreState };
    transport.onFrame((frame) => {
      store = reduceAction(store, { kind: "frame", frame });
    });
    transport.connect();

    const codeReviewScenario = STUDYHACK_STARTER_SCENARIOS[1]!;
    transport.send({
      v: 1,
      type: "send",
      payload: {
        text: codeReviewScenario.prompt,
        clientMsgId: "cmsg_cr_1",
        sessionId: session.id,
        mentions: ["agent://codex/worker-1", "agent://dsh/worker-1"],
      },
    });

    await new Promise((r) => setTimeout(r, 80));

    const surfaceIds = Object.keys(store.a2uiSurfaces);
    expect(surfaceIds.some((id) => id.startsWith("code-review-"))).toBe(true);
    expect(surfaceIds.some((id) => id.startsWith("rag-eval-"))).toBe(false);
    expect(store.messages.some((m) => m.toolCall?.name === "code.static_audit")).toBe(true);

    transport.disconnect();
  });
});
