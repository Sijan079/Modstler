import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

export function Tooltip({ content, children, align = "center", className = "" }: { content: string; children: ReactNode; align?: "center" | "end" | "right"; className?: string }) {
  const triggerRef = useRef<HTMLSpanElement>(null);
  const tooltipRef = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  const [position, setPosition] = useState({ left: 0, top: 0 });

  const updatePosition = useCallback(() => {
    if (!triggerRef.current || !tooltipRef.current) return;
    const trigger = triggerRef.current.getBoundingClientRect();
    const tooltip = tooltipRef.current.getBoundingClientRect();
    if (align === "right") {
      setPosition({ left: trigger.right + 8, top: Math.max(8, trigger.top + (trigger.height - tooltip.height) / 2) });
      return;
    }
    const desiredLeft = align === "end" ? trigger.right - tooltip.width : trigger.left + (trigger.width - tooltip.width) / 2;
    const left = Math.max(8, Math.min(desiredLeft, window.innerWidth - tooltip.width - 8));
    const above = trigger.top - tooltip.height - 8;
    const top = above >= 8 ? above : Math.min(trigger.bottom + 8, window.innerHeight - tooltip.height - 8);
    setPosition({ left, top });
  }, [align]);

  useLayoutEffect(() => {
    if (!visible) return;
    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [visible, content, updatePosition]);

  return (
    <span
      ref={triggerRef}
      className={`inline-flex ${className}`}
      onMouseEnter={() => setVisible(true)}
      onMouseLeave={() => setVisible(false)}
      onFocusCapture={() => setVisible(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setVisible(false);
      }}
    >
      {children}
      {visible && createPortal(
        <span ref={tooltipRef} role="tooltip" style={position} className="pointer-events-none fixed z-[150] w-max max-w-[min(14rem,calc(100vw-1rem))] rounded-md border border-[var(--color-border)] bg-[var(--color-card)] px-2 py-1 text-center text-xs font-medium whitespace-pre-line text-[var(--color-foreground)] shadow-lg">
          {content}
        </span>,
        document.body
      )}
    </span>
  );
}
