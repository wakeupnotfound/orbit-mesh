import React, { useEffect, useState } from "react";
import { renderMarkdown } from "@a2ui/markdown-it";

export interface MarkdownViewProps {
  /** Markdown source string produced by an agent or system report */
  content: string;
  /** Whether the agent is still actively streaming characters */
  isTyping?: boolean;
  /** Extra classes applied to the wrapper element */
  className?: string;
}

/**
 * Renders agent output and report summaries as DOMPurify-sanitized Markdown via
 * `@a2ui/markdown-it`, with plain-text fallback while the microtask resolves or
 * in headless non-DOM environments.
 */
export const MarkdownView: React.FC<MarkdownViewProps> = React.memo(
  ({ content, isTyping = false, className = "" }) => {
    const [html, setHtml] = useState<string | null>(null);

    useEffect(() => {
      if (!content) {
        setHtml("");
        return;
      }
      if (typeof window === "undefined") {
        setHtml(null);
        return;
      }

      let cancelled = false;
      renderMarkdown(content)
        .then((rendered) => {
          if (!cancelled) {
            setHtml(rendered);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setHtml(null);
          }
        });

      return () => {
        cancelled = true;
      };
    }, [content]);

    const cursorClass = isTyping ? "orbit-markdown-typing" : "";

    if (html === null) {
      return (
        <div
          className={`whitespace-pre-wrap break-words ${isTyping ? "typing-cursor" : ""} ${className}`.trim()}
        >
          {content}
        </div>
      );
    }

    return (
      <div
        className={`orbit-markdown break-words ${cursorClass} ${className}`.trim()}
        dangerouslySetInnerHTML={{ __html: html }}
      />
    );
  },
);

MarkdownView.displayName = "MarkdownView";
