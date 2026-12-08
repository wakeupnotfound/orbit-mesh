import React, { useEffect, useRef, useState } from "react";

export interface SplitResizeHandleProps {
  orientation: "vertical" | "horizontal";
  onDelta: (deltaPx: number) => void;
  onReset?: () => void;
  title?: string;
  testId?: string;
  className?: string;
}

/**
 * Interactive pointer-capture divider handle for resizing adjacent panes cleanly.
 */
export const SplitResizeHandle: React.FC<SplitResizeHandleProps> = ({
  orientation,
  onDelta,
  onReset,
  title,
  testId,
  className = "",
}) => {
  const [dragging, setDragging] = useState(false);
  const lastCoordRef = useRef<number | null>(null);
  const prevBodyStyleRef = useRef<{ userSelect: string; cursor: string } | null>(null);

  const restoreBodyStyle = () => {
    if (typeof document !== "undefined" && prevBodyStyleRef.current) {
      document.body.style.userSelect = prevBodyStyleRef.current.userSelect;
      document.body.style.cursor = prevBodyStyleRef.current.cursor;
      prevBodyStyleRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      restoreBodyStyle();
    };
  }, []);

  const isVertical = orientation === "vertical";

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    lastCoordRef.current = isVertical ? e.clientX : e.clientY;
    setDragging(true);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    if (typeof document !== "undefined") {
      prevBodyStyleRef.current = {
        userSelect: document.body.style.userSelect,
        cursor: document.body.style.cursor,
      };
      document.body.style.userSelect = "none";
      document.body.style.cursor = isVertical ? "col-resize" : "row-resize";
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging || lastCoordRef.current === null) return;
    const currentCoord = isVertical ? e.clientX : e.clientY;
    const delta = currentCoord - lastCoordRef.current;
    if (delta !== 0) {
      lastCoordRef.current = currentCoord;
      onDelta(delta);
    }
  };

  const finishDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    lastCoordRef.current = null;
    setDragging(false);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {}
    restoreBodyStyle();
  };

  return (
    <div
      role="separator"
      aria-orientation={orientation}
      data-testid={testId}
      data-dragging={dragging ? "true" : "false"}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishDrag}
      onPointerCancel={finishDrag}
      onDoubleClick={() => onReset?.()}
      title={title || (isVertical ? "拖动调整宽度（双击还原默认）" : "拖动调整高度（双击还原默认）")}
      className={`orbit-resize-handle shrink-0 select-none flex items-center justify-center relative touch-none ${
        isVertical
          ? "w-1.5 cursor-col-resize h-full"
          : "h-1.5 cursor-row-resize w-full"
      } ${className}`}
    >
      <span
        className={`orbit-resize-rail transition-colors ${
          isVertical ? "w-[1px] h-full" : "h-[1px] w-full"
        }`}
        style={{
          background: dragging ? "var(--a2-accent)" : "var(--a2-border)",
        }}
      />
    </div>
  );
};
