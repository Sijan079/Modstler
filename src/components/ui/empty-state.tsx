import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/** A short "nothing here" message with at most one next step. Pass `framed` when it is not inside a bordered container already. */
export function EmptyState({ icon: Icon, title, action, framed = false, className }: {
  icon?: LucideIcon;
  title: string;
  action?: ReactNode;
  framed?: boolean;
  className?: string;
}) {
  return (
    <div
      role="status"
      className={cn(
        "flex min-h-48 flex-col items-center justify-center gap-3 px-6 py-10 text-center",
        framed && "rounded-lg border border-[var(--color-border)]",
        className
      )}
    >
      {Icon && <Icon aria-hidden="true" className="h-6 w-6 text-[var(--color-muted-foreground)]" />}
      <p className="text-sm font-medium text-[var(--color-foreground)]">{title}</p>
      {action}
    </div>
  );
}
