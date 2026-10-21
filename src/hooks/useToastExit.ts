import { useCallback, useEffect, useRef, useState } from "react";

type ToastStatus = "idle" | "running" | "success" | "error" | "cancelled";

export function useToastExit(status: ToastStatus, visible: boolean, dismiss: () => void) {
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
    const timer = window.setTimeout(close, 5000);
    return () => window.clearTimeout(timer);
  }, [status, visible, close]);

  useEffect(() => () => window.clearTimeout(exitTimer.current), []);

  return { closing, close };
}
