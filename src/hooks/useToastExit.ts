import { useCallback, useEffect, useRef, useState } from "react";

type ToastStatus = "idle" | "running" | "success" | "error" | "cancelled";

/** Finished toasts close after 5 seconds unless keepOpen (for example, results waiting for review). */
export function useToastExit(status: ToastStatus, visible: boolean, dismiss: () => void, keepOpen = false) {
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  const exitTimer = useRef<number | undefined>(undefined);
  const dismissRef = useRef(dismiss);
  dismissRef.current = dismiss;

  const close = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    setClosing(true);
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    exitTimer.current = window.setTimeout(() => dismissRef.current(), reduceMotion ? 0 : 240);
  }, []);

  useEffect(() => {
    if (!visible || status === "idle" || status === "running") {
      window.clearTimeout(exitTimer.current);
      closingRef.current = false;
      setClosing(false);
      return;
    }
    if (keepOpen) return;
    const timer = window.setTimeout(close, 5000);
    return () => window.clearTimeout(timer);
  }, [status, visible, close, keepOpen]);

  useEffect(() => () => window.clearTimeout(exitTimer.current), []);

  return { closing, close };
}
