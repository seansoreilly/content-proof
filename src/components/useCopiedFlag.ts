"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Which copy button to show as "Copied", cleared after two seconds. The timer
 * is cleared on unmount, and a clipboard write that finishes afterwards starts
 * no new one.
 */
export function useCopiedFlag<T extends string>(): { copied: T | null; flash: (target: T) => void } {
  const [copied, setCopied] = useState<T | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (timer.current !== null) clearTimeout(timer.current);
    };
  }, []);

  const flash = useCallback((target: T): void => {
    if (!mounted.current) return;
    setCopied(target);
    // Restart the timer so a second copy keeps its full two seconds.
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      setCopied(null);
    }, 2000);
  }, []);

  return { copied, flash };
}
