import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect, vi } from "vitest";
import { ORBIT_CATALOG_ID, ORBIT_CONSOLE_SURFACE_ID } from "@orbit/a2ui";

vi.mock("../src/a2ui/A2uiSurfaceCard.js", () => ({
  A2uiSurfaceCard: () => null,
}));

import {
  initialStoreState,
  reduceEvent,
  reduceAction,
  parseReportFromText,
  type StoreState,
} from "../src/state/reduce.js";
import type { HarnessVisualInfo, SeatView } from "../src/transport/types.js";
import { prepareChatTextForA2uiDisplay } from "../src/a2ui/streamUtils.js";
import {
  buildOrbitConsoleDataUpdateMessage,
  buildOrbitConsoleInitMessages,
} from "../src/a2ui/workspaceSurface.js";
import {
  CONTEXT_COMPACT_THRESHOLD,
  selectActiveContextSummary,
} from "../src/components/contextTelemetry.js";
import type { OrbitWorkspaceContextValue } from "../src/a2ui/context.js";
import { SeatFleetSection, HARNESS_CONFIG } from "../src/components/HarnessRail.js";
import { HarnessBadge } from "../src/components/Icon.js";
import { HARNESS_CATALOG } from "@orbit/protocol";
import { SettingsDrawer } from "../src/components/SettingsDrawer.js";
import { ChatPanel } from "../src/components/ChatPanel.js";
import { ConfirmDialog, ToastStack } from "../src/components/FeedbackOverlay.js";
import { DevWorkbenchPanel } from "../src/components/DevWorkbenchPanel.js";
import {
  filterLogEntries,
  formatLogsForAgent,
  LogsViewerPanel,
} from "../src/components/LogsViewerPanel.js";
import {
  InteractiveTerminalView,
  parseAnsiToLines,
  stripAnsiClient,
  tokenizeCommandLine,
} from "../src/components/InteractiveTerminalView.js";
import {
  clampInnerSize,
  clampPanelWidth,
  DEFAULT_PANEL_ORDER,
  getResizeSideForPanel,
  reorderPanels,
} from "../src/components/panelLayout.js";
import {
  buildSplitDiffRows,
  formatCommandFailureForAgent,
  formatFileReferenceForAgent,
  formatReviewCommentsForAgent,
  STANDALONE_DEMO_GIT_STATUS,
  STANDALONE_DEMO_LOGS,
} from "../src/components/devWorkbenchTypes.js";
import { A2UI_ICON_MAP, resolveA2uiLucideIcon } from "../src/a2ui/iconMap.js";

describe("Orbit Mesh Group Chat Web Contracts", () => {
  it("reduceEvent correctly tracks seat statuses from events without optimistic guessing", () => {
    let state: StoreState = {
      ...initialStoreState,
      seats: {
        "agent://codex/worker-1": {
          seatId: "agent://codex/worker-1",
          harness: "codex",
          role: "worker",
          status: "offline",
        },
      },
      tasks: {
        tsk_1: {
          taskId: "tsk_1",
          from: "agent://codex/lead",
          to: "agent://codex/worker-1",
          goal: "test goal",
          state: "queued",
        },
      },
    };

    state = reduceEvent(state, {
      type: "seat.ready",
      seatId: "agent://codex/worker-1",
    });
    expect(state.seats["agent://codex/worker-1"]!.status).toBe("idle");

    state = reduceEvent(state, {
      type: "run.started",
      runId: "r1",
      taskId: "tsk_1",
    });
    expect(state.seats["agent://codex/worker-1"]!.status).toBe("working");
    expect(state.tasks["tsk_1"]!.state).toBe("running");

    state = reduceEvent(state, {
      type: "approval.requested",
      runId: "r1",
      approvalId: "appr_1",
      title: "Dangerous command",
      detail: "rm -rf",
    });
    expect(state.seats["agent://codex/worker-1"]!.status).toBe("waiting");
    expect(state.activeApproval).toBeDefined();

    state = reduceEvent(state, {
      type: "run.finished",
      runId: "r1",
      status: "ok",
    });
    expect(state.seats["agent://codex/worker-1"]!.status).toBe("idle");
    expect(state.tasks["tsk_1"]!.state).toBe("done");
    expect(state.activeApproval).toBeNull();

    state = reduceEvent(state, {
      type: "adapter.warn",
      code: "acp.exit",
      message: "Process died",
    });
    expect(state.seats["agent://codex/worker-1"]!.status).toBe("offline");
  });

  it("A2UI theme CSS defines a2ui.org dark/light variables and reduced-motion rules", () => {
    const css = fs.readFileSync(path.join(__dirname, "../src/index.css"), "utf8");
    expect(css).toContain("prefers-reduced-motion");
    expect(css).toContain("--a2-bg: #131314");
    expect(css).toContain('[data-theme="light"]');
    expect(css).toContain("--a2-accent: #0b57d0");
    expect(css).toContain("--a2ui-color-primary");
    expect(css).not.toContain("orbit-glass-panel");
  });

  it("P0-1 & P0-2: reduceAction handles local user echo and authoritative frames immutably", () => {
    let state: StoreState = {
      ...initialStoreState,
      seats: {
        "agent://claude-code/lead": {
          seatId: "agent://claude-code/lead",
          harness: "claude-code",
          role: "lead",
          status: "idle",
        },
        "agent://dsh/worker-1": {
          seatId: "agent://dsh/worker-1",
          harness: "dsh",
          role: "worker",
          status: "idle",
        },
      },
    };

    state = reduceAction(state, {
      kind: "local",
      message: {
        id: "msg_u1",
        sender: "You",
        channel: "user",
        text: "count ts files",
        timestamp: "12:00:00",
      },
    });

    expect(state.messages.length).toBe(1);
    expect(state.messages[0]!.sender).toBe("You");
    expect(state.isSubmitting).toBe(true);
    expect(state.activeRunStartedAt).toBeDefined();
    expect(state.seats["agent://claude-code/lead"]!.status).toBe("working");

    state = reduceAction(state, {
      kind: "frame",
      frame: {
        v: 1,
        type: "task",
        seq: 10,
        payload: {
          taskId: "tsk_delegated",
          from: "agent://claude-code/lead",
          to: "agent://dsh/worker-1",
          goal: "run dsh count",
          state: "running",
        },
      },
    });

    expect(state.tasks["tsk_delegated"]!.state).toBe("running");
    expect(state.seats["agent://dsh/worker-1"]!.status).toBe("working");

    state = reduceAction(state, {
      kind: "frame",
      frame: {
        v: 1,
        type: "task",
        seq: 11,
        payload: {
          taskId: "tsk_delegated",
          from: "agent://claude-code/lead",
          to: "agent://dsh/worker-1",
          goal: "run dsh count",
          state: "done",
        },
      },
    });

    expect(state.tasks["tsk_delegated"]!.state).toBe("done");
    expect(state.seats["agent://dsh/worker-1"]!.status).toBe("idle");

    state = reduceAction(state, {
      kind: "frame",
      frame: {
        v: 1,
        type: "event",
        seq: 12,
        payload: {
          type: "text.delta",
          runId: "r_lead",
          text: "Found 62 ts files in repo.",
        },
      },
    });

    expect(state.isSubmitting).toBe(false);
    expect(state.activeRunStartedAt).toBeNull();
    const lastMsg = state.messages[state.messages.length - 1];
    expect(lastMsg!.text).toContain("Found 62 ts files");
  });

  it("P2-1: parseReportFromText extracts report blocks into structured cards", () => {
    const raw = `Here is my answer.

\`\`\`report
{"status":"done","summary":"All done","evidence":["checked files"]}
\`\`\``;
    const { cleanText, report } = parseReportFromText(raw);
    expect(cleanText).toBe("Here is my answer.");
    expect(report).toBeDefined();
    expect(report.status).toBe("done");
    expect(report.summary).toBe("All done");
  });

  it("group chat stream projects delegated worker and lead replies directly into main messages", () => {
    let state: StoreState = {
      ...initialStoreState,
      seats: {
        "agent://claude-code/lead": {
          seatId: "agent://claude-code/lead",
          harness: "claude-code",
          role: "lead",
          label: "claude-lead",
          status: "idle",
        },
        "agent://dsh/worker-1": {
          seatId: "agent://dsh/worker-1",
          harness: "dsh",
          role: "worker",
          label: "dsh-worker",
          status: "idle",
        },
      },
      tasks: {
        tsk_root: {
          taskId: "tsk_root",
          from: "agent://user/console",
          to: "agent://claude-code/lead",
          goal: "count ts files",
          state: "running",
        },
        tsk_worker_count: {
          taskId: "tsk_worker_count",
          from: "agent://claude-code/lead",
          to: "agent://dsh/worker-1",
          goal: "count ts files",
          state: "queued",
          parentTaskId: "tsk_root",
        },
      },
    };

    state = reduceAction(state, {
      kind: "frame",
      frame: {
        v: 1,
        type: "event",
        seq: 10,
        payload: {
          type: "run.started",
          runId: "run_worker",
          taskId: "tsk_worker_count",
          seatId: "agent://dsh/worker-1",
        },
      },
    });

    expect(state.messages).toHaveLength(1);
    expect(state.messages[0]!.delegation?.status).toBe("running");

    state = reduceAction(state, {
      kind: "frame",
      frame: {
        v: 1,
        type: "event",
        seq: 11,
        payload: {
          type: "text.delta",
          runId: "run_worker",
          text: "Found 69 ts files",
        },
      },
    });

    expect(state.messages).toHaveLength(2);
    expect(state.messages[1]!.sender).toBe("dsh-worker");
    expect(state.messages[1]!.senderSeatId).toBe("agent://dsh/worker-1");
    expect(state.messages[1]!.replyToTaskId).toBe("tsk_root");
    expect(state.messages[1]!.text).toContain("Found 69 ts files");

    state = reduceAction(state, {
      kind: "frame",
      frame: {
        v: 1,
        type: "event",
        seq: 12,
        payload: {
          type: "run.finished",
          runId: "run_worker",
          status: "ok",
        },
      },
    });

    expect(state.messages[0]!.delegation?.status).toBe("done");
    // Root lead task is still running so isSubmitting stays true
    expect(state.isSubmitting).toBe(true);
  });

  it("A2UI streamUtils strips complete and streaming <a2ui> Express tags cleanly", () => {
    const complete = prepareChatTextForA2uiDisplay(
      'Done:\n<a2ui>\nsurface("demo")\nroot = Text("Hi", "body")\n</a2ui>\nNext step ready.',
    );
    expect(complete.hasStreamingA2uiBlock).toBe(false);
    expect(complete.displayText).toBe("Done:\n\nNext step ready.");

    const partial = prepareChatTextForA2uiDisplay(
      'Rendering card...\n<a2ui>\nsurface("live")\nt = Text("Partial',
    );
    expect(partial.hasStreamingA2uiBlock).toBe(true);
    expect(partial.displayText).toBe("Rendering card...");
  });

  it("Orbit Console A2UI workspace surface builds valid v1.0 createSurface & updateDataModel envelopes", () => {
    const init = buildOrbitConsoleInitMessages({
      theme: "dark",
      isTauri: false,
      connectionState: "connected",
      activeSessionId: "sess_group",
      busy: false,
    });
    expect(init).toHaveLength(1);
    expect(init[0]!.version).toBe("1.0");
    expect((init[0] as any).createSurface?.surfaceId).toBe(ORBIT_CONSOLE_SURFACE_ID);
    expect((init[0] as any).createSurface?.catalogId).toBe(ORBIT_CATALOG_ID);

    const delta = buildOrbitConsoleDataUpdateMessage({
      theme: "light",
      connectionState: "connected",
      activeSessionId: "sess_2",
      workspace: "/tmp/repo",
      busy: true,
      showNewSession: false,
      showSettings: true,
      hasApproval: false,
    });
    expect((delta as any).updateDataModel?.surfaceId).toBe(ORBIT_CONSOLE_SURFACE_ID);
    expect((delta as any).updateDataModel?.value.ui.theme).toBe("light");

    const serializedComponents = JSON.stringify((init[0] as any).createSurface?.components ?? []);
    expect(serializedComponents).not.toContain('"path":');
    expect(serializedComponents).toContain('"@path":"/ui/showSettings"');
    expect(serializedComponents).toContain('"@path":"/ui/showNewSession"');
    expect(serializedComponents).toContain('"@path":"/ui/busy"');
    expect(serializedComponents).toContain("OrbitMemberRail");
  });

  it("contains zero literal Unicode emojis across apps/ and packages/ source files", () => {
    const repoRoot = path.resolve(import.meta.dirname, "../../..");
    const skipDirs = new Set([
      "node_modules",
      ".npm-cache",
      "dist",
      "target",
      ".git",
      ".dsh-home",
      ".claude-home",
      ".codex-home",
      "build",
      "playwright-report",
    ]);
    const emojiRe = /[\p{Extended_Pictographic}\u2600-\u27BF\uFE0F]/u;
    const hits: string[] = [];

    const walk = (dir: string) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        if (skipDirs.has(ent.name)) continue;
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          walk(full);
        } else if (/\.(ts|tsx|js|jsx|rs|html|css)$/.test(ent.name)) {
          const content = fs.readFileSync(full, "utf8");
          if (emojiRe.test(content)) {
            hits.push(path.relative(repoRoot, full));
          }
        }
      }
    };

    walk(path.join(repoRoot, "apps"));
    walk(path.join(repoRoot, "packages"));
    expect(hits).toEqual([]);
  });

  it("computes context threshold summary cleanly and triggers Compact prompt at >= 75%", () => {
    const under = selectActiveContextSummary({
      "agent://claude-code/lead": {
        seatId: "agent://claude-code/lead",
        harness: "claude-code",
        role: "lead",
        status: "idle",
        contextUsed: 100_000,
        contextSize: 200_000,
      },
    });
    expect(CONTEXT_COMPACT_THRESHOLD).toBe(0.75);
    expect(under.percent).toBe(50);
    expect(under.needsCompact).toBe(false);
    expect(under.nearCritical).toBe(false);

    const over = selectActiveContextSummary({
      "agent://claude-code/lead": {
        seatId: "agent://claude-code/lead",
        harness: "claude-code",
        role: "lead",
        status: "idle",
        contextUsed: 156_000,
        contextSize: 200_000,
      },
    });
    expect(over.percent).toBe(78);
    expect(over.needsCompact).toBe(true);
    expect(over.nearCritical).toBe(false);
  });

  it("projects disabled seat state immutably and renders GroupMemberPanel & SettingsDrawer", () => {
    type WorkspaceDisableFields = Pick<
      OrbitWorkspaceContextValue,
      | "harnessesInfo"
      | "onToggleSeatDisabled"
      | "onToggleHarnessDisabled"
      | "onRefreshHarnesses"
    >;

    const leadSeat: SeatView = {
      seatId: "agent://codex/lead",
      harness: "codex",
      role: "lead",
      label: "codex-lead",
      status: "idle",
      disabled: true,
    };
    const workerSeat: SeatView = {
      seatId: "agent://hermes/quaran",
      harness: "hermes",
      role: "worker",
      label: "hermes-worker",
      status: "idle",
      disabled: false,
    };

    let state = reduceAction(initialStoreState, {
      kind: "frame",
      frame: {
        v: 1,
        seq: 2,
        type: "snapshot",
        payload: {
          seats: [leadSeat, workerSeat],
          tasks: [],
          lastSeq: 2,
        },
      },
    });

    expect(state.seats["agent://codex/lead"]?.disabled).toBe(true);
    expect(state.seats["agent://hermes/quaran"]?.disabled).toBe(false);

    const harnesses: HarnessVisualInfo[] = [
      { id: "codex", name: "Codex", configured: true, status: "ok", disabled: false },
      { id: "hermes", name: "Hermes", configured: true, status: "ok", disabled: true },
    ];

    const workspaceFields: WorkspaceDisableFields = {
      harnessesInfo: harnesses,
      onToggleSeatDisabled: async () => {},
      onToggleHarnessDisabled: async () => {},
      onRefreshHarnesses: async () => {},
    };
    expect(workspaceFields.harnessesInfo).toHaveLength(2);

    const fleetHtml = renderToStaticMarkup(
      React.createElement(SeatFleetSection, {
        seats: state.seats,
        availableHarnesses: ["codex", "hermes"],
        harnessesInfo: harnesses,
        onToggleSeatDisabled: async () => {},
        onMentionSeat: () => {},
      }),
    );
    expect(fleetHtml).toContain('data-testid="lead-disabled-banner"');
    expect(fleetHtml).toContain("已禁止");
    expect(fleetHtml).toContain('data-testid="toggle-seat-disabled-agent://codex/lead"');
    expect(fleetHtml).toContain('data-testid="mention-seat-agent://hermes/quaran"');

    const drawerHtml = renderToStaticMarkup(
      React.createElement(SettingsDrawer, {
        isOpen: true,
        onClose: () => {},
        seats: state.seats,
        harnessesInfo: harnesses,
        onToggleHarnessDisabled: async () => {},
      }),
    );
    expect(drawerHtml).toContain('aria-label="关闭设置"');
    expect(drawerHtml).toContain("已禁用");
    expect(drawerHtml).toContain("启用 Harness");
    expect(drawerHtml).toContain("禁止使用");
  });

  it("renders group member avatars, @mention highlights, recall/edit actions, and unlocked composer while busy", () => {
    const seats: Record<string, SeatView> = {
      "agent://claude-code/lead": {
        seatId: "agent://claude-code/lead",
        harness: "claude-code",
        role: "lead",
        label: "claude-lead",
        status: "working",
        model: "claude-sonnet-5-5",
      },
      "agent://codex/worker-1": {
        seatId: "agent://codex/worker-1",
        harness: "codex",
        role: "worker",
        label: "codex-worker",
        status: "idle",
      },
    };
    const html = renderToStaticMarkup(
      React.createElement(ChatPanel, {
        messages: [
          {
            id: "u_msg_1",
            clientMsgId: "c_1",
            sender: "You",
            channel: "user",
            text: "@codex-worker 请帮我重构渲染层",
            edited: true,
            timestamp: "10:00:00",
          },
          {
            id: "a_msg_1",
            sender: "codex-worker",
            senderSeatId: "agent://codex/worker-1",
            senderRole: "worker",
            senderHarness: "codex",
            replyToTaskId: "tsk_root",
            channel: "assistant",
            text: "已完成重构建议。",
            timestamp: "10:00:10",
          },
          {
            id: "recalled_u_msg_2",
            sender: "System",
            channel: "system",
            text: "已撤回一条消息",
            recalled: { messageId: "u_msg_2", originalText: "需要重新编辑的内容" },
            timestamp: "10:01:00",
          },
        ],
        onSendMessage: () => {},
        onCancel: () => {},
        onRecallMessage: () => {},
        onEditMessage: () => {},
        onRestoreDraft: () => {},
        isSubmitting: true,
        seats,
        lastWarning: { code: "acp.stderr", message: "API Error: 429 rate limit", timestamp: "10:01:05" },
      }),
    );

    expect(html).toContain('data-testid="msg-edit-btn"');
    expect(html).toContain('data-testid="msg-recall-btn"');
    expect(html).toContain('data-testid="msg-edited-badge"');
    expect(html).toContain("已编辑");
    expect(html).toContain('data-testid="chat-bubble-recalled"');
    expect(html).toContain('data-testid="recalled-reedit-btn"');
    expect(html).toContain("已撤回一条消息");
    expect(html).toContain('data-testid="thinking-warning-banner"');
    expect(html).toContain("429 rate limit");
    expect(html).toContain("codex-worker");
    expect(html).toContain("受 Leader 委派");
    // Composer textarea is NOT disabled even while isSubmitting is true
    expect(html).toContain('id="composer-input"');
    expect(html).not.toMatch(/<textarea[^>]*id="composer-input"[^>]*disabled/);
  });

  it("removes seat on seat.removed frame, renders ToastStack/ConfirmDialog, and uses zero native alert/confirm", () => {
    let state: StoreState = {
      ...initialStoreState,
      seats: {
        "agent://codex/worker-1": {
          seatId: "agent://codex/worker-1",
          harness: "codex",
          role: "worker",
          label: "codex-worker",
          status: "idle",
        },
      },
    };

    state = reduceAction(state, {
      kind: "frame",
      frame: {
        v: 1,
        seq: 5,
        type: "seat.removed",
        payload: { seatId: "agent://codex/worker-1" },
      },
    });
    expect(state.seats["agent://codex/worker-1"]).toBeUndefined();

    const toastHtml = renderToStaticMarkup(
      React.createElement(ToastStack, {
        toasts: [
          { id: "t1", type: "success", message: "已将 codex-worker 移出群聊" },
          { id: "t2", type: "error", message: "成员正在执行任务" },
        ],
        onDismiss: () => {},
      }),
    );
    expect(toastHtml).toContain("已将 codex-worker 移出群聊");
    expect(toastHtml).toContain("成员正在执行任务");

    const confirmHtml = renderToStaticMarkup(
      React.createElement(ConfirmDialog, {
        options: {
          title: "移出群聊成员",
          description: "确认移出吗？",
          confirmText: "移出群聊",
          tone: "danger",
        },
        onResolve: () => {},
      }),
    );
    expect(confirmHtml).toContain('data-testid="confirm-dialog"');
    expect(confirmHtml).toContain('data-testid="confirm-dialog-confirm"');
    expect(confirmHtml).toContain("移出群聊成员");

    // Verify zero native alert( or confirm( across apps/web/src/
    const srcRoot = path.resolve(import.meta.dirname, "../src");
    const nativeCalls: string[] = [];
    const walk = (dir: string) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          walk(full);
        } else if (/\.(ts|tsx)$/.test(ent.name)) {
          const code = fs.readFileSync(full, "utf8");
          if (/(?:^|[^\w.])(?:alert|confirm)\s*\(/.test(code)) {
            nativeCalls.push(path.relative(srcRoot, full));
          }
        }
      }
    };
    walk(srcRoot);
    expect(nativeCalls).toEqual([]);
  });

  it("extracts report blocks from ```json or bare fences, keeps A2UI CSS unlayered, and maps Icon via Lucide", () => {
    const jsonFenceText = [
      "下面是一个使用 A2UI 卡片组件输出的示例：",
      "",
      "```json",
      '{"status":"done","summary":"已输出示例卡片","evidence":["surface:example-card"],"artifacts":[],"openQuestions":[],"nextSuggestions":[]}',
      "```",
    ].join("\n");
    const parsedJson = parseReportFromText(jsonFenceText);
    expect(parsedJson.cleanText).toBe("下面是一个使用 A2UI 卡片组件输出的示例：");
    expect(parsedJson.report?.status).toBe("done");
    expect(parsedJson.report?.summary).toBe("已输出示例卡片");

    const bareFenceText = [
      "完成：",
      "",
      "```",
      '{"status":"partial","summary":"部分完成","evidence":["log.txt"]}',
      "```",
    ].join("\n");
    const parsedBare = parseReportFromText(bareFenceText);
    expect(parsedBare.cleanText).toBe("完成：");
    expect(parsedBare.report?.status).toBe("partial");

    // Non-report JSON code blocks must remain intact
    const normalJsonText = '示例配置：\n```json\n{"name":"orbit","port":8787}\n```';
    const parsedNormal = parseReportFromText(normalJsonText);
    expect(parsedNormal.report).toBeUndefined();
    expect(parsedNormal.cleanText).toBe(normalJsonText);

    // A2UI token bridge and .a2ui-embedded-surface rules must live outside @layer base
    const css = fs.readFileSync(path.join(__dirname, "../src/index.css"), "utf8");
    const afterBaseIdx = css.indexOf("--a2ui-color-primary");
    const baseIdx = css.indexOf("@layer base");
    expect(afterBaseIdx).toBeGreaterThan(baseIdx);
    expect(css).toContain("--a2ui-card-margin: 0;");
    expect(css).toContain("--a2ui-button-margin: 0;");
    expect(css).toContain(".a2ui-embedded-surface");
    expect(css).toContain(".a2ui-embedded-surface .a2ui-text table");
    expect(css).toContain(".a2ui-embedded-surface .a2ui-text th");
    expect(css).toContain(".a2ui-embedded-surface a2ui-basic-row");

    // Custom Lucide-backed Icon component in orbitBasicCatalog & iconMap
    const catalogSrc = fs.readFileSync(path.join(__dirname, "../src/a2ui/orbitBasicCatalog.tsx"), "utf8");
    const surfaceCardSrc = fs.readFileSync(path.join(__dirname, "../src/a2ui/A2uiSurfaceCard.tsx"), "utf8");
    expect(catalogSrc).toContain("OrbitA2uiIconImpl");
    expect(catalogSrc).toContain('comp.name === "Icon"');
    expect(surfaceCardSrc).toContain("orbitBasicCatalog");
    expect(Object.keys(A2UI_ICON_MAP).length).toBeGreaterThanOrEqual(55);
    expect(resolveA2uiLucideIcon("info")).toBeDefined();
    expect(resolveA2uiLucideIcon("refresh")).toBeDefined();
    expect(resolveA2uiLucideIcon("calendarToday")).toBeDefined();
  });

  it("formats diff review comments, file references, command failures, split diff rows, and renders DevWorkbenchPanel across tabs", () => {
    const rows = buildSplitDiffRows({
      header: "@@ -1,3 +1,4 @@",
      oldStart: 1,
      oldLines: 3,
      newStart: 1,
      newLines: 4,
      lines: [
        { type: "context", content: "const x = 1;", oldLine: 1, newLine: 1 },
        { type: "del", content: "const y = 2;", oldLine: 2, newLine: null },
        { type: "add", content: "const y = 3;", oldLine: null, newLine: 2 },
        { type: "add", content: "const z = 4;", oldLine: null, newLine: 3 },
      ],
    });
    expect(rows).toHaveLength(3);
    expect(rows[0]!.left?.content).toBe("const x = 1;");
    expect(rows[1]!.left?.type).toBe("del");
    expect(rows[1]!.right?.type).toBe("add");
    expect(rows[2]!.left).toBeNull();
    expect(rows[2]!.right?.content).toBe("const z = 4;");

    const reviewPrompt = formatReviewCommentsForAgent(
      [
        {
          id: "c1",
          path: "src/app.ts",
          line: 14,
          side: "new",
          lineContent: "return null;",
          comment: "请改为抛出显式错误",
          createdAt: 1,
        },
      ],
      "@codex-worker",
    );
    expect(reviewPrompt).toContain("@codex-worker");
    expect(reviewPrompt).toContain("src/app.ts:L14");
    expect(reviewPrompt).toContain("请改为抛出显式错误");

    const fileRef = formatFileReferenceForAgent("src/app.ts", 20, 12, "const ok = true;");
    expect(fileRef).toContain("`src/app.ts:L12-L20`");
    expect(fileRef).toContain("const ok = true;");

    const failPrompt = formatCommandFailureForAgent(
      {
        ok: false,
        command: "npm test",
        exitCode: 1,
        signal: null,
        timedOut: false,
        durationMs: 210,
        stdout: "",
        stderr: "TypeError: boom",
        truncated: false,
      },
      "@claude-lead",
    );
    expect(failPrompt).toContain("@claude-lead");
    expect(failPrompt).toContain("npm test");
    expect(failPrompt).toContain("TypeError: boom");

    const baseProps = {
      token: "",
      currentSessionId: "sess_demo",
      currentWorkspace: "~/studyhack-baseline",
      runtimeMode: "standalone" as const,
      seats: {},
      expanded: false,
      onToggleExpand: () => {},
      onClose: () => {},
      gitStatus: STANDALONE_DEMO_GIT_STATUS,
      onRefreshGitStatus: async () => {},
      onSendMessage: () => {},
      onInsertDraft: () => {},
      onNotify: () => {},
      onRequestConfirm: async () => false,
    };

    const diffHtml = renderToStaticMarkup(
      React.createElement(DevWorkbenchPanel, {
        ...baseProps,
        activeTab: "diff",
        onTabChange: () => {},
      }),
    );
    expect(diffHtml).toContain('data-testid="dev-workbench"');
    expect(diffHtml).toContain('data-testid="resize-handle-diff-files"');
    expect(diffHtml).toContain("src/rag/verifier.ts");
    expect(diffHtml).toContain("feat/rag-citation-guard");

    const filesHtml = renderToStaticMarkup(
      React.createElement(DevWorkbenchPanel, {
        ...baseProps,
        activeTab: "files",
        onTabChange: () => {},
      }),
    );
    expect(filesHtml).toContain("搜索工作区文件路径");
    expect(filesHtml).toContain('data-testid="resize-handle-file-tree"');

    const runHtml = renderToStaticMarkup(
      React.createElement(DevWorkbenchPanel, {
        ...baseProps,
        activeTab: "run",
        onTabChange: () => {},
      }),
    );
    expect(runHtml).toContain("输入要在当前工作区运行的命令");

    const worktreesHtml = renderToStaticMarkup(
      React.createElement(DevWorkbenchPanel, {
        ...baseProps,
        activeTab: "worktrees",
        onTabChange: () => {},
      }),
    );
    expect(worktreesHtml).toContain('data-testid="worktrees-tab-view"');
    expect(worktreesHtml).toContain("新建隔离 Git Worktree");

    const terminalHtml = renderToStaticMarkup(
      React.createElement(DevWorkbenchPanel, {
        ...baseProps,
        activeTab: "terminal",
        onTabChange: () => {},
      }),
    );
    expect(terminalHtml).toContain("交互式 PTY 终端");

    const logsHtml = renderToStaticMarkup(
      React.createElement(DevWorkbenchPanel, {
        ...baseProps,
        activeTab: "logs",
        onTabChange: () => {},
      }),
    );
    expect(logsHtml).toContain('data-testid="logs-viewer-panel"');
    expect(logsHtml).toContain("Orbit Mesh ready on 127.0.0.1:53292");
  });

  it("parses ANSI SGR colors, carriage returns, and screen clears for InteractiveTerminalView", () => {
    const parsed = parseAnsiToLines(
      "\x1b[32mOK\x1b[0m \x1b[1;34mblue\x1b[0m\r\nspin1\rspin2\n",
    );
    expect(parsed.length).toBe(3);
    expect(parsed[0]![0]!.text).toBe("OK");
    expect(parsed[0]![0]!.fg).toBe("#81c995");
    expect(parsed[0]![2]!.bold).toBe(true);
    expect(parsed[0]![2]!.fg).toBe("#8ab4f8");
    expect(parsed[1]![0]!.text).toBe("spin2");

    const cleared = parseAnsiToLines("old\n\x1b[2Jfresh");
    expect(cleared).toHaveLength(1);
    expect(cleared[0]![0]!.text).toBe("fresh");

    expect(stripAnsiClient("\x1b[31merr\x1b[0m")).toBe("err");
  });

  it("covers every harness in HARNESS_CATALOG across HARNESS_CONFIG and HarnessBadge", () => {
    expect(HARNESS_CATALOG.length).toBeGreaterThanOrEqual(23);
    for (const entry of HARNESS_CATALOG) {
      expect(HARNESS_CONFIG[entry.id]).toBeDefined();
      expect(HARNESS_CONFIG[entry.id]!.label).toBe(entry.name);
      const badgeHtml = renderToStaticMarkup(
        React.createElement(HarnessBadge, { harness: entry.id }),
      );
      expect(badgeHtml).toContain(entry.shortLetter);
    }
  });

  it("tokenizes quoted CLI commands and renders InteractiveTerminalView presets cleanly", () => {
    expect(tokenizeCommandLine("")).toEqual([]);
    expect(tokenizeCommandLine("gemini -p 'fix lint errors' --model \"gemini-2.5-pro\"")).toEqual([
      "gemini",
      "-p",
      "fix lint errors",
      "--model",
      "gemini-2.5-pro",
    ]);

    const termHtml = renderToStaticMarkup(
      React.createElement(InteractiveTerminalView, {
        token: "test-token",
        currentSessionId: "sess_1",
        effectiveWorkspace: "~/orbit-mesh",
        runtimeMode: "server",
        onSendMessage: () => {},
        onInsertDraft: () => {},
        onNotify: () => {},
      }),
    );
    expect(termHtml).toContain('data-testid="interactive-terminal-view"');
    expect(termHtml).toContain("CLI 速启:");
    expect(termHtml).toContain("gemini");
  });

  it("clamps panel widths, computes resize sides, and reorders workspace panels", () => {
    expect(clampPanelWidth("sessions", 50)).toBe(180);
    expect(clampPanelWidth("sessions", 999)).toBe(440);
    expect(clampPanelWidth("dev", 900, 1280, 248 + 284)).toBe(468);
    expect(clampInnerSize("diffFilesHeight", 10)).toBe(72);
    expect(clampInnerSize("fileTreeWidth", 900)).toBe(420);

    expect(getResizeSideForPanel(DEFAULT_PANEL_ORDER, "sessions")).toBe("right");
    expect(getResizeSideForPanel(DEFAULT_PANEL_ORDER, "dev")).toBe("left");
    expect(getResizeSideForPanel(DEFAULT_PANEL_ORDER, "members")).toBe("left");

    const reordered = reorderPanels(DEFAULT_PANEL_ORDER, "dev", "sessions");
    expect(reordered).toEqual(["dev", "sessions", "chat", "members"]);
    expect(getResizeSideForPanel(reordered, "dev")).toBe("right");
    expect(getResizeSideForPanel(reordered, "members")).toBe("left");
  });

  it("filters structured log entries, formats agent log prompts, and renders LogsViewerPanel", () => {
    const errorsOnly = filterLogEntries(STANDALONE_DEMO_LOGS, { level: "error" });
    expect(errorsOnly).toHaveLength(1);
    expect(errorsOnly[0]!.category).toBe("workspace");

    const ptyFiltered = filterLogEntries(STANDALONE_DEMO_LOGS, {
      category: "pty",
      search: "gemini",
    });
    expect(ptyFiltered).toHaveLength(1);
    expect(ptyFiltered[0]!.level).toBe("warn");

    const prompt = formatLogsForAgent(ptyFiltered, "@claude-lead");
    expect(prompt).toContain("@claude-lead");
    expect(prompt).toContain("[WARN] [pty] (gemini)");

    const serverLogsHtml = renderToStaticMarkup(
      React.createElement(LogsViewerPanel, {
        token: "test-token",
        runtimeMode: "server",
        onSendMessage: () => {},
        onInsertDraft: () => {},
        onNotify: () => {},
        onRequestConfirm: async () => false,
      }),
    );
    expect(serverLogsHtml).toContain('data-testid="logs-viewer-panel"');
    expect(serverLogsHtml).toContain("全部模块");
  });
});
