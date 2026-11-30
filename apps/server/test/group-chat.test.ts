import { describe, it, expect } from "vitest";
import WebSocket from "ws";
import { FakeAdapter } from "@orbit/adapter-sdk";
import type { ServerFrame, TaskEnvelope } from "@orbit/protocol";
import { bootServer } from "../src/boot.js";
import { formatAvailableWorkers } from "../src/group-chat.js";

describe("Group Chat Routing, Parallel @Mentions & Incremental Context Sync", () => {
  it("routes @worker directly without Lead, supports parallel @mentions, and syncs incremental group context", async () => {
    const capturedGoals: Array<{ to: string; goal: string; context: Record<string, unknown> }> = [];

    const leadAdapter = new FakeAdapter("claude-code", {
      delayMs: 15,
      onExecute: (task: TaskEnvelope, emit) => {
        capturedGoals.push({ to: task.to, goal: task.goal, context: task.context });
        emit({
          type: "text.delta",
          channel: "assistant",
          text: `Lead received: ${task.goal}`,
        } as any);
      },
    });
    const codexAdapter = new FakeAdapter("codex", {
      delayMs: 25,
      onExecute: (task: TaskEnvelope, emit) => {
        capturedGoals.push({ to: task.to, goal: task.goal, context: task.context });
        emit({
          type: "text.delta",
          channel: "assistant",
          text: "Codex checked 12 tests",
        } as any);
      },
    });
    const dshAdapter = new FakeAdapter("dsh", {
      delayMs: 20,
      onExecute: (task: TaskEnvelope, emit) => {
        capturedGoals.push({ to: task.to, goal: task.goal, context: task.context });
        emit({
          type: "text.delta",
          channel: "assistant",
          text: "DSH audited 4 modules",
        } as any);
      },
    });

    const instance = await bootServer({
      config: {
        server: { host: "127.0.0.1", port: 59990, token: "group-chat-token" },
        harnesses: {},
        seats: [
          {
            seatId: "agent://claude-code/lead",
            harness: "claude-code",
            cwd: process.cwd(),
            role: "lead",
            label: "claude-lead",
          },
          {
            seatId: "agent://codex/worker-1",
            harness: "codex",
            cwd: process.cwd(),
            role: "worker",
            label: "codex-worker",
          },
          {
            seatId: "agent://dsh/worker-1",
            harness: "dsh",
            cwd: process.cwd(),
            role: "worker",
            label: "dsh-worker",
          },
        ],
        dispatcher: {},
      },
      adaptersOverride: new Map([
        ["claude-code", leadAdapter],
        ["codex", codexAdapter],
        ["dsh", dshAdapter],
      ]),
      logger: false,
    });

    await instance.server.listen({ host: "127.0.0.1", port: 59990 });

    const ws = new WebSocket("ws://127.0.0.1:59990/ws?t=group-chat-token");
    const frames: ServerFrame[] = [];
    ws.on("message", (d) => frames.push(JSON.parse(d.toString())));

    await new Promise<void>((resolve) => ws.on("open", () => resolve()));
    await new Promise((r) => setTimeout(r, 40));

    // 1. Direct @codex-worker & @dsh-worker in parallel (no Lead involved)
    ws.send(
      JSON.stringify({
        v: 1,
        type: "send",
        payload: {
          text: "@codex-worker @dsh-worker 请并行检查项目",
          clientMsgId: "c_parallel_1",
        },
      })
    );
    await new Promise((r) => setTimeout(r, 150));

    expect(capturedGoals.map((g) => g.to).sort()).toEqual([
      "agent://codex/worker-1",
      "agent://dsh/worker-1",
    ]);
    // Lead was NOT invoked
    expect(capturedGoals.some((g) => g.to === "agent://claude-code/lead")).toBe(false);

    const projAfterParallel = instance.getProjection();
    expect(
      projAfterParallel.messages.some(
        (m) => m.senderSeatId === "agent://codex/worker-1" && m.text?.includes("Codex checked 12 tests"),
      ),
    ).toBe(true);
    expect(
      projAfterParallel.messages.some(
        (m) => m.senderSeatId === "agent://dsh/worker-1" && m.text?.includes("DSH audited 4 modules"),
      ),
    ).toBe(true);

    // Verify strictly monotonic seq across all live frames
    const liveSeqs = frames.filter((f) => f.type !== "hello" && f.type !== "snapshot").map((f) => f.seq);
    for (let i = 1; i < liveSeqs.length; i++) {
      expect(liveSeqs[i]!).toBeGreaterThan(liveSeqs[i - 1]!);
    }

    // 2. Now user talks to Lead (no @mention) -> Lead should receive incremental group chat context
    // containing Codex and DSH's messages, plus groupMembers roster!
    ws.send(
      JSON.stringify({
        v: 1,
        type: "send",
        payload: {
          text: "总结一下刚才两位成员的结论",
          clientMsgId: "c_lead_summary",
        },
      })
    );
    await new Promise((r) => setTimeout(r, 120));

    const leadCall1 = capturedGoals.find((g) => g.to === "agent://claude-code/lead");
    expect(leadCall1).toBeDefined();
    expect(leadCall1!.goal).toContain("Codex checked 12 tests");
    expect(leadCall1!.goal).toContain("DSH audited 4 modules");
    expect(String(leadCall1!.context.groupMembers)).toContain("agent://codex/worker-1");
    expect(String(leadCall1!.context.groupMembers)).toContain("agent://dsh/worker-1");
    expect(String(leadCall1!.context.availableWorkers)).toContain("agent://codex/worker-1");
    expect(String(leadCall1!.context.availableWorkers)).toContain("agent://dsh/worker-1");

    // 3. User sends another message to Lead -> old Codex/DSH messages must NOT be duplicated
    ws.send(
      JSON.stringify({
        v: 1,
        type: "send",
        payload: {
          text: "再补充下一步建议",
          clientMsgId: "c_lead_next",
        },
      })
    );
    await new Promise((r) => setTimeout(r, 120));

    const leadCalls = capturedGoals.filter((g) => g.to === "agent://claude-code/lead");
    expect(leadCalls).toHaveLength(2);
    expect(leadCalls[1]!.goal).not.toContain("Codex checked 12 tests");

    ws.close();
    await instance.shutdown();
  });

  it("handles @all broadcast skipping disabled seats and supports per-seat cancel", async () => {
    const hangingAdapter = new FakeAdapter("codex", { hang: true });
    const fastAdapter = new FakeAdapter("dsh", { delayMs: 20, resultText: "DSH fast ok" });
    const leadAdapter = new FakeAdapter("claude-code", { delayMs: 20, resultText: "Lead fast ok" });

    const instance = await bootServer({
      config: {
        server: { host: "127.0.0.1", port: 59991, token: "group-cancel-token" },
        harnesses: {},
        seats: [
          {
            seatId: "agent://claude-code/lead",
            harness: "claude-code",
            cwd: process.cwd(),
            role: "lead",
            label: "claude-lead",
          },
          {
            seatId: "agent://codex/worker-1",
            harness: "codex",
            cwd: process.cwd(),
            role: "worker",
            label: "codex-worker",
          },
          {
            seatId: "agent://dsh/worker-1",
            harness: "dsh",
            cwd: process.cwd(),
            role: "worker",
            label: "dsh-worker",
            disabled: true,
          },
        ],
        dispatcher: {},
      },
      adaptersOverride: new Map([
        ["claude-code", leadAdapter],
        ["codex", hangingAdapter],
        ["dsh", fastAdapter],
      ]),
      logger: false,
    });

    await instance.server.listen({ host: "127.0.0.1", port: 59991 });

    const ws = new WebSocket("ws://127.0.0.1:59991/ws?t=group-cancel-token");
    await new Promise<void>((resolve) => ws.on("open", () => resolve()));
    await new Promise((r) => setTimeout(r, 40));

    // @all should trigger claude-lead and codex-worker, skipping disabled dsh-worker
    ws.send(
      JSON.stringify({
        v: 1,
        type: "send",
        payload: { text: "@all 各自汇报进度", clientMsgId: "c_all_1" },
      })
    );
    await new Promise((r) => setTimeout(r, 120));

    const tasksAfterAll = instance.dispatcher.listTasks();
    expect(tasksAfterAll.some((t) => t.envelope.to === "agent://claude-code/lead" && t.state === "done")).toBe(true);
    expect(tasksAfterAll.some((t) => t.envelope.to === "agent://codex/worker-1" && t.state === "running")).toBe(true);
    expect(tasksAfterAll.some((t) => t.envelope.to === "agent://dsh/worker-1")).toBe(false);

    // Cancel ONLY codex-worker
    ws.send(
      JSON.stringify({
        v: 1,
        type: "cancel",
        payload: { seatId: "agent://codex/worker-1", reason: "单成员暂停" },
      })
    );
    await new Promise((r) => setTimeout(r, 120));

    const codexTask = instance.dispatcher
      .listTasks()
      .find((t) => t.envelope.to === "agent://codex/worker-1");
    expect(codexTask?.state).toBe("cancelled");
    expect(
      instance.getProjection().messages.some((m) => m.text?.includes("已暂停 codex-worker")),
    ).toBe(true);

    ws.close();
    await instance.shutdown();
  });

  it("formatAvailableWorkers instructs Leader to execute directly when no active workers exist", () => {
    const onlyLeadAndUnavailable = [
      {
        seatId: "agent://claude-code/lead",
        harness: "claude-code" as const,
        cwd: "/tmp",
        role: "lead" as const,
        status: "idle" as const,
      },
      {
        seatId: "agent://codex/worker-1",
        harness: "codex" as const,
        cwd: "/tmp",
        role: "worker" as const,
        status: "offline" as const,
      },
      {
        seatId: "agent://dsh/worker-1",
        harness: "dsh" as const,
        cwd: "/tmp",
        role: "worker" as const,
        status: "idle" as const,
        disabled: true,
      },
    ];
    expect(formatAvailableWorkers(onlyLeadAndUnavailable)).toBe(
      "当前无可用 Worker，请由 Leader 直接完成任务",
    );
  });
});
