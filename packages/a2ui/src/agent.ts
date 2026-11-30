import {
  A2uiGenerator,
  CatalogConfig,
  ExpressParser,
  validatePayload,
} from "@a2ui/agent";
import { basicCatalog } from "@a2ui/web_core/v1_0";
import {
  A2UI_PROTOCOL_VERSION,
  BASIC_CATALOG_ID,
  extractSurfaceId,
  groupA2uiMessagesBySurface,
  hasA2uiExpressTags,
  normalizeA2uiMessages,
  type A2uiWireMessage,
  type CompiledA2uiSurface,
  type CompiledAgentUiResult,
} from "./index.js";

let cachedGenerator: A2uiGenerator | null = null;
let cachedPromptSnippet: string | null = null;

/** Returns the singleton A2uiGenerator configured for Orbit agent surfaces. */
export function getOrbitAgentA2uiGenerator(): A2uiGenerator {
  if (!cachedGenerator) {
    cachedGenerator = new A2uiGenerator([new CatalogConfig(basicCatalog)]);
  }
  return cachedGenerator;
}

/**
 * Builds concise A2UI v1.0 instructions for Orbit Mesh agents so they can render
 * rich interactive surfaces via `mesh.render_ui` or `<a2ui>` Express DSL.
 */
export function generateOrbitA2uiPromptSnippet(options?: {
  canCallRenderTool?: boolean;
}): string {
  if (!cachedPromptSnippet) {
    const processor = getOrbitAgentA2uiGenerator().createProcessor({
      [A2UI_PROTOCOL_VERSION]: {
        supportedCatalogIds: [BASIC_CATALOG_ID],
      },
    });
    cachedPromptSnippet = processor.promptSnippet;
  }

  const lines: string[] = [
    "## Interactive UI (A2UI v1.0)",
    "When structured results, status dashboards, checklists, comparisons, approval forms, or next-action buttons will help the user inspect or act faster, emit interactive A2UI v1.0 UI.",
  ];

  if (options?.canCallRenderTool) {
    lines.push(
      "- Preferred in multi-step runs: call the `mesh.render_ui` MCP tool with `{ express, surfaceId?, title? }` (Express DSL) OR `{ messages, surfaceId?, title? }` (v1.0 JSON envelopes with `version: \"1.0\"`). Calling `mesh.render_ui` updates the live UI immediately during execution.",
    );
  }

  lines.push(
    "- Inline option (works for all agents): embed `<a2ui>...</a2ui>` directly inside your prose response. Do NOT wrap `<a2ui>` tags in markdown code fences.",
    "- Every interactive Button / Action should emit a meaningful `Event(\"action_name\", { ...context })`; when clicked by the user, Orbit Mesh routes the structured `a2ui.action` back to the session.",
    "- In Basic Catalog v1.0, `Text` allows `variant=\"body\"` (with Markdown `# headings`, tables, lists, code) or `variant=\"caption\"`.",
    "- Layout best practices inside `Card`: wrap sections in a vertical `Column`. When building a card header with an `Icon` plus a title and subtitle, group the title and subtitle inside a vertical `Column` next to the `Icon` (`Row([icon, titleCol], align=\"center\")`) instead of putting title and subtitle side-by-side in one `Row`. Put footer action buttons inside `Row([...], justify=\"end\")`.",
    "",
    "<details>",
    "<summary>A2UI Express Grammar & Basic Catalog v1.0 Reference</summary>",
    "",
    cachedPromptSnippet,
    "</details>",
  );

  return lines.join("\n");
}

/**
 * Validates and compiles either `<a2ui>...</a2ui>` Express DSL text or a raw
 * v1.0 JSON message array into normalized, renderer-ready A2UI wire messages.
 */
export function validateAgentA2uiMessages(
  messages: unknown[],
  options?: { defaultSurfaceId?: string },
): A2uiWireMessage[] {
  const normalized = normalizeA2uiMessages(
    messages as A2uiWireMessage[],
    {
      defaultSurfaceId: options?.defaultSurfaceId,
      defaultCatalogId: BASIC_CATALOG_ID,
    },
  );
  validatePayload([basicCatalog], normalized);
  return normalized;
}

/**
 * Compiles a single Express DSL snippet (without outer `<a2ui>` tags, or with them)
 * into validated A2UI v1.0 wire messages.
 */
export function compileA2uiExpress(
  expressSource: string,
  surfaceId = "agent-surface",
): A2uiWireMessage[] {
  const trimmed = expressSource
    .replace(/^\s*<a2ui\b[^>]*>/i, "")
    .replace(/<\/a2ui>\s*$/i, "")
    .trim();
  const parser = new ExpressParser([basicCatalog], surfaceId, A2UI_PROTOCOL_VERSION);
  const compiled = parser.compile(trimmed, true);
  return validateAgentA2uiMessages(compiled as unknown[], {
    defaultSurfaceId: surfaceId,
  });
}

/**
 * Scans an assistant response for `<a2ui>...</a2ui>` blocks, compiles each block
 * into validated A2UI v1.0 surfaces, and returns stripped Markdown prose plus
 * any parse diagnostics (non-throwing, so malformed blocks don't drop agent text).
 */
export function compileAgentA2uiContent(options: {
  text: string;
  defaultSurfacePrefix?: string;
}): CompiledAgentUiResult {
  const { text, defaultSurfacePrefix = "surface" } = options;
  if (!hasA2uiExpressTags(text)) {
    return { plainText: text, surfaces: [], errors: [] };
  }

  const surfaces: CompiledA2uiSurface[] = [];
  const errors: string[] = [];
  const blockRegex = /<a2ui\b[^>]*>([\s\S]*?)<\/a2ui>/gi;
  let blockIndex = 0;

  const plainParts: string[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = blockRegex.exec(text)) !== null) {
    plainParts.push(text.slice(lastIndex, match.index));
    lastIndex = match.index + match[0].length;
    blockIndex += 1;
    const fallbackId = `${defaultSurfacePrefix}-${blockIndex}`;
    const body = match[1] ?? "";

    try {
      const compiled = compileA2uiExpress(body, fallbackId);
      const grouped = groupA2uiMessagesBySurface(compiled, fallbackId);
      for (const group of grouped) {
        const sid = extractSurfaceId(group.messages[0] ?? {}) ?? group.surfaceId;
        surfaces.push({
          surfaceId: sid,
          messages: group.messages,
          format: "express",
        });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      errors.push(`Block #${blockIndex}: ${message}`);
      plainParts.push(match[0]);
    }
  }
  plainParts.push(text.slice(lastIndex));

  const plainText = plainParts
    .join("")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return { plainText, surfaces, errors };
}
