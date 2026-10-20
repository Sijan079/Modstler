import type { ReactNode } from "react";

export function Tooltip({ content, children, align = "center" }: { content: string; children: ReactNode; align?: "center" | "end" }) {
  return (
    <span className="group/tooltip relative inline-flex">
      {children}
      <span role="tooltip" className={`pointer-events-none invisible absolute bottom-full z-50 mb-2 w-max max-w-56 rounded-md border border-[var(--color-border)] bg-[var(--color-card)] px-2 py-1 text-center text-xs font-medium whitespace-normal text-[var(--color-foreground)] opacity-0 shadow-lg transition-opacity group-hover/tooltip:visible group-hover/tooltip:opacity-100 group-focus-within/tooltip:visible group-focus-within/tooltip:opacity-100 ${align === "end" ? "right-0" : "left-1/2 -translate-x-1/2"}`}>
        {content}
      </span>
    </span>
  );
}
