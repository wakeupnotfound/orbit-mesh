import React, { useEffect, useMemo, useRef, useState } from "react";
import { A2uiSurface, type ReactCatalogComponent } from "@a2ui/react";
import {
  Catalog,
  MessageProcessor,
  injectBasicCatalogStyles,
  setMarkdownRenderer,
  type ActionPayload,
  type ProcessableMessage,
} from "@a2ui/web_core/v1_0";
import { renderMarkdown } from "@a2ui/markdown-it";
import type { A2uiSurfaceState } from "@orbit/protocol";
import { Code2, Eye, Layers, Sparkles } from "lucide-react";
import { orbitBasicCatalog } from "./orbitBasicCatalog.js";

let basicStylesInitialized = false;

export function ensureA2uiRuntimeInitialized(): void {
  if (basicStylesInitialized || typeof document === "undefined") return;
  basicStylesInitialized = true;
  try {
    injectBasicCatalogStyles();
    setMarkdownRenderer(renderMarkdown);
  } catch {
    // Headless test environments without adoptedStyleSheets support
  }
}

interface A2uiSurfaceCardProps {
  surfaceState: A2uiSurfaceState;
  onAction?: (action: ActionPayload, surfaceState: A2uiSurfaceState) => void;
}

export const A2uiSurfaceCard: React.FC<A2uiSurfaceCardProps> = ({
  surfaceState,
  onAction,
}) => {
  ensureA2uiRuntimeInitialized();

  const [showInspector, setShowInspector] = useState(false);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [, setTick] = useState(0);
  const appliedCountRef = useRef(0);
  const onActionRef = useRef(onAction);
  onActionRef.current = onAction;
  const surfaceStateRef = useRef(surfaceState);
  surfaceStateRef.current = surfaceState;

  const processor = useMemo(() => {
    const catalogs = [
      orbitBasicCatalog as unknown as Catalog<ReactCatalogComponent>,
    ];
    return new MessageProcessor<ReactCatalogComponent>(
      catalogs,
      async (action: ActionPayload) => {
        onActionRef.current?.(action, surfaceStateRef.current);
      },
      {
        version: "1.0",
        reportErrorsOnly: true,
        errorHandler: (err) => {
          setRenderError(err.error?.message || "A2UI surface processing error");
        },
      },
    );
  }, [surfaceState.surfaceId]);

  useEffect(() => {
    appliedCountRef.current = 0;
    return () => {
      processor.dispose();
    };
  }, [processor]);

  useEffect(() => {
    const msgs = surfaceState.messages ?? [];
    if (msgs.length <= appliedCountRef.current) return;

    const batch = msgs.slice(appliedCountRef.current) as unknown as ProcessableMessage[];
    try {
      setRenderError(null);
      processor.processMessages(batch);
      appliedCountRef.current = msgs.length;
      setTick((v) => v + 1);
    } catch (err: any) {
      setRenderError(err?.message || "Failed to apply A2UI surface messages");
    }
  }, [processor, surfaceState.messages, surfaceState.messages.length]);

  const surfaceModel = processor.model.getSurface(surfaceState.surfaceId);
  const dataModelSnapshot = useMemo(() => {
    try {
      return surfaceModel?.dataModel?.get("/") ?? {};
    } catch {
      return {};
    }
  }, [surfaceModel, surfaceState.messages.length]);

  return (
    <div
      className="my-2 rounded-xl overflow-hidden border transition-colors"
      style={{
        background: "var(--a2-surface-subtle)",
        borderColor: "var(--a2-border-strong)",
      }}
      data-a2ui-surface={surfaceState.surfaceId}
    >
      {/* Top Bar modeled on a2ui.org Interactive Surface Chrome */}
      <div
        className="flex items-center justify-between gap-2 px-3 py-2 border-b text-[11px]"
        style={{
          background: "var(--a2-bg-alt)",
          borderColor: "var(--a2-border)",
        }}
      >
        <div className="flex items-center gap-2 min-w-0">
          <span
            className="w-2 h-2 rounded-full shrink-0"
            style={{
              background: renderError ? "var(--a2-danger)" : "var(--a2-emerald)",
              boxShadow: renderError
                ? "0 0 8px var(--a2-danger)"
                : "0 0 8px var(--a2-emerald)",
            }}
          />
          <span
            className="font-mono font-semibold uppercase tracking-wider truncate"
            style={{ color: "var(--a2-accent)" }}
          >
            A2UI SURFACE
          </span>
          <span
            className="font-mono truncate"
            style={{ color: "var(--a2-text-muted)" }}
            title={surfaceState.surfaceId}
          >
            · {surfaceState.title || surfaceState.surfaceId}
          </span>
          {surfaceState.sourceSeatId && (
            <span
              className="hidden sm:inline-flex items-center gap-1 px-1.5 py-0.5 rounded font-mono text-[10px]"
              style={{
                background: "var(--a2-accent-soft)",
                color: "var(--a2-accent)",
              }}
            >
              <Sparkles size={10} />
              {surfaceState.sourceSeatId.split("/").pop()}
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => setShowInspector((prev) => !prev)}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-mono text-[10px] border transition-colors cursor-pointer shrink-0"
          style={{
            background: showInspector
              ? "var(--a2-accent-soft)"
              : "var(--a2-surface-raised)",
            borderColor: showInspector
              ? "var(--a2-accent)"
              : "var(--a2-border-strong)",
            color: showInspector
              ? "var(--a2-accent)"
              : "var(--a2-text-secondary)",
          }}
        >
          {showInspector ? <Eye size={11} /> : <Code2 size={11} />}
          {showInspector ? "Rendered UI" : "Inspect JSON"}
        </button>
      </div>

      {/* Body */}
      <div className="p-3">
        {renderError && (
          <div
            className="mb-2 px-3 py-2 rounded-lg border text-xs font-mono"
            style={{
              background: "var(--a2-danger-soft)",
              borderColor: "var(--a2-danger)",
              color: "var(--a2-danger)",
            }}
          >
            A2UI Error: {renderError}
          </div>
        )}

        {showInspector ? (
          <div className="grid grid-cols-1 gap-2">
            <div>
              <div
                className="text-[10px] font-mono uppercase tracking-wider mb-1 flex items-center gap-1"
                style={{ color: "var(--a2-text-muted)" }}
              >
                <Layers size={11} />
                A2UI v1.0 Messages ({surfaceState.messages.length})
              </div>
              <pre
                className="p-2.5 rounded-lg text-[11px] font-mono overflow-x-auto max-h-64 border"
                style={{
                  background: "var(--a2-code-bg)",
                  borderColor: "var(--a2-border)",
                  color: "var(--a2-text-secondary)",
                }}
              >
                {JSON.stringify(surfaceState.messages, null, 2)}
              </pre>
            </div>
            <div>
              <div
                className="text-[10px] font-mono uppercase tracking-wider mb-1"
                style={{ color: "var(--a2-text-muted)" }}
              >
                Live DataModel
              </div>
              <pre
                className="p-2.5 rounded-lg text-[11px] font-mono overflow-x-auto max-h-40 border"
                style={{
                  background: "var(--a2-code-bg)",
                  borderColor: "var(--a2-border)",
                  color: "var(--a2-accent)",
                }}
              >
                {JSON.stringify(dataModelSnapshot, null, 2)}
              </pre>
            </div>
          </div>
        ) : surfaceModel ? (
          <div className="a2ui-embedded-surface">
            <A2uiSurface surface={surfaceModel} />
          </div>
        ) : (
          <div
            className="text-xs font-mono py-2"
            style={{ color: "var(--a2-text-muted)" }}
          >
            Initializing A2UI surface "{surfaceState.surfaceId}"…
          </div>
        )}
      </div>
    </div>
  );
};
