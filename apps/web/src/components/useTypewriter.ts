import { useEffect, useRef, useState } from "react";

interface TypewriterOptions {
  enabled?: boolean;
  cps?: number; // Characters per second, default 45
  maxLagMs?: number; // Max lag allowed before fast-forward, default 600ms
  maxBacklogChars?: number; // Max buffer backlog before instant flush, default 200
}

export function useTypewriter(
  targetText: string,
  options: TypewriterOptions = {}
): { displayedText: string; isTyping: boolean } {
  const {
    enabled = true,
    cps = 45,
    maxLagMs = 600,
    maxBacklogChars = 200,
  } = options;

  const [displayedText, setDisplayedText] = useState(targetText);
  const displayedRef = useRef(targetText);
  const targetRef = useRef(targetText);
  const lastFrameTimeRef = useRef<number | null>(null);
  const lastTargetChangeTimeRef = useRef<number>(Date.now());
  const rafIdRef = useRef<number | null>(null);

  targetRef.current = targetText;

  useEffect(() => {
    if (!enabled) {
      setDisplayedText(targetText);
      displayedRef.current = targetText;
      return;
    }

    lastTargetChangeTimeRef.current = Date.now();

    const tick = (now: number) => {
      if (lastFrameTimeRef.current === null) {
        lastFrameTimeRef.current = now;
      }
      const deltaMs = now - lastFrameTimeRef.current;
      lastFrameTimeRef.current = now;

      const current = displayedRef.current;
      const target = targetRef.current;

      if (current.length >= target.length) {
        // Caught up
        if (current !== target) {
          displayedRef.current = target;
          setDisplayedText(target);
        }
        rafIdRef.current = null;
        return;
      }

      // Check backlog / lag limits
      const backlog = target.length - current.length;
      const lagMs = Date.now() - lastTargetChangeTimeRef.current;

      if (backlog > maxBacklogChars || lagMs > maxLagMs) {
        // Fast-forward / flush to prevent falling behind
        displayedRef.current = target;
        setDisplayedText(target);
        rafIdRef.current = null;
        return;
      }

      // Increment characters by rate
      const charsToAdd = Math.max(1, Math.round((cps * deltaMs) / 1000));
      const nextIndex = Math.min(target.length, current.length + charsToAdd);
      const nextText = target.slice(0, nextIndex);

      displayedRef.current = nextText;
      setDisplayedText(nextText);

      if (nextIndex < target.length) {
        rafIdRef.current = requestAnimationFrame(tick);
      } else {
        rafIdRef.current = null;
      }
    };

    if (displayedRef.current.length < targetText.length && !rafIdRef.current) {
      rafIdRef.current = requestAnimationFrame(tick);
    }

    return () => {
      if (rafIdRef.current) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
  }, [targetText, enabled, cps, maxLagMs, maxBacklogChars]);

  const isTyping = enabled && displayedText.length < targetText.length;

  return { displayedText, isTyping };
}
