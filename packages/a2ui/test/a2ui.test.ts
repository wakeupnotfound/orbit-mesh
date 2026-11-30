import { describe, expect, it } from "vitest";
import {
  A2UI_PROTOCOL_VERSION,
  BASIC_CATALOG_ID,
  ORBIT_CATALOG_ID,
  ORBIT_COMPONENT_APIS,
  extractSurfaceId,
  hasA2uiExpressTags,
  normalizeA2uiMessages,
} from "../src/index.js";
import {
  compileA2uiExpress,
  compileAgentA2uiContent,
  generateOrbitA2uiPromptSnippet,
  validateAgentA2uiMessages,
} from "../src/agent.js";

describe("@orbit/a2ui", () => {
  it("defines Orbit catalog component APIs alongside Basic catalog v1.0 constants", () => {
    expect(A2UI_PROTOCOL_VERSION).toBe("1.0");
    expect(BASIC_CATALOG_ID).toContain("catalogs/basic/catalog.json");
    expect(ORBIT_CATALOG_ID).toContain("orbit-mesh.local");
    const names = ORBIT_COMPONENT_APIS.map((c) => c.name);
    expect(names).toContain("OrbitShell");
    expect(names).toContain("OrbitAppBar");
    expect(names).toContain("OrbitMemberRail");
    expect(names).toContain("OrbitChatStream");
  });

  it("compiles valid <a2ui> Express DSL blocks and strips them from prose", () => {
    const raw = [
      "Here is the live build card:",
      "<a2ui>",
      'surface("build-status")',
      'title = Text("### Build Passed", "body")',
      'meta = Text("All 35 server tests succeeded", "caption")',
      'btn = Button(Text("Deploy"), "primary", Event("deploy_stage", {env: "staging"}))',
      "root = Card(Column([title, meta, btn]))",
      "</a2ui>",
      "Click Deploy when ready.",
    ].join("\n");

    expect(hasA2uiExpressTags(raw)).toBe(true);
    const result = compileAgentA2uiContent({
      text: raw,
      defaultSurfacePrefix: "msg-1",
    });

    expect(result.errors).toEqual([]);
    expect(result.plainText).toBe("Here is the live build card:\n\nClick Deploy when ready.");
    expect(result.surfaces).toHaveLength(1);
    expect(result.surfaces[0]?.surfaceId).toBe("build-status");
    expect(extractSurfaceId(result.surfaces[0]!.messages[0]!)).toBe("build-status");
  });

  it("preserves unreadable Express blocks as text fallback instead of throwing", () => {
    const raw = "Intro\n<a2ui>\nnot valid = Card(\n</a2ui>\nOutro";
    const result = compileAgentA2uiContent({ text: raw });
    expect(result.surfaces).toEqual([]);
    expect(result.errors.length).toBeGreaterThan(0);
    expect(result.plainText).toContain("Intro");
    expect(result.plainText).toContain("Outro");
  });

  it("normalizes and validates raw v1.0 JSON envelopes", () => {
    const msgs = normalizeA2uiMessages(
      [
        {
          version: "v1.0",
          createSurface: {
            components: [
              { id: "root", component: "Text", text: "Hello", variant: "body" },
            ],
          },
        },
      ],
      { defaultSurfaceId: "custom-1" },
    );

    const validated = validateAgentA2uiMessages(msgs);
    expect(validated[0]?.version).toBe("1.0");
    expect(extractSurfaceId(validated[0]!)).toBe("custom-1");
  });

  it("compiles Express standalone snippet with data model bindings", () => {
    const compiled = compileA2uiExpress(
      [
        '$/summary/count = 3',
        't1 = Text($/summary/count, "body")',
        'root = Column([t1])',
      ].join("\n"),
      "metrics-card",
    );
    expect(compiled.length).toBeGreaterThanOrEqual(1);
    expect(extractSurfaceId(compiled[0]!)).toBe("metrics-card");
  });

  it("generates prompt snippet describing both mesh.render_ui and <a2ui> Express DSL", () => {
    const leadSnippet = generateOrbitA2uiPromptSnippet({ canCallRenderTool: true });
    expect(leadSnippet).toContain("mesh.render_ui");
    expect(leadSnippet).toContain("<a2ui>");
    expect(leadSnippet).toContain("Text");
    expect(leadSnippet).toContain('Row([icon, titleCol], align="center")');
    expect(leadSnippet).toContain('justify="end"');

    const workerSnippet = generateOrbitA2uiPromptSnippet({ canCallRenderTool: false });
    expect(workerSnippet).not.toContain("mesh.render_ui");
    expect(workerSnippet).toContain("<a2ui>");
  });
});
