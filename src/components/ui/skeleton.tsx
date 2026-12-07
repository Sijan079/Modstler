import type { HTMLAttributes } from "react";
import { cn } from "@/lib/utils";

export function Skeleton({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        "animate-pulse rounded-md bg-[var(--color-muted)]/80",
        className
      )}
      {...props}
    />
  );
}

export function TableSkeleton({
  columns = 5,
  rows = 6,
  className,
}: {
  columns?: number;
  rows?: number;
  className?: string;
}) {
  return (
    <div
      aria-busy="true"
      aria-label="Loading content"
      className={cn("overflow-hidden rounded-lg border border-[var(--color-border)]", className)}
    >
      <div className="grid gap-4 border-b border-[var(--color-border)] bg-[var(--color-muted)] px-4 py-3" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
        {Array.from({ length: columns }, (_, index) => (
          <Skeleton key={index} className="h-3 w-3/4" />
        ))}
      </div>
      <div className="divide-y divide-[var(--color-border)]">
        {Array.from({ length: rows }, (_, rowIndex) => (
          <div key={rowIndex} className="grid gap-4 px-4 py-4" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
            {Array.from({ length: columns }, (_, columnIndex) => (
              <Skeleton key={columnIndex} className={cn("h-4", columnIndex === 0 ? "w-full" : "w-3/4")} />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

/** Placeholder rows for a list of entries (findings, logs, file lists). */
export function ListSkeleton({ rows = 6, className }: { rows?: number; className?: string }) {
  return (
    <div aria-busy="true" aria-label="Loading content" className={cn("divide-y divide-[var(--color-border)] overflow-hidden rounded-lg border border-[var(--color-border)]", className)}>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex items-center gap-3 px-4 py-3">
          <Skeleton className="h-5 w-5 shrink-0 rounded" />
          <div className="flex-1 space-y-2">
            <Skeleton className={cn("h-4", index % 3 === 0 ? "w-1/2" : "w-2/3")} />
            <Skeleton className="h-3 w-1/3" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** Placeholder cards for a grid of entries (recommendations). */
export function CardGridSkeleton({ count = 4, className }: { count?: number; className?: string }) {
  return (
    <div aria-busy="true" aria-label="Loading content" className={cn("grid gap-4 lg:grid-cols-2", className)}>
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="space-y-3 rounded-lg border border-[var(--color-border)] p-4">
          <div className="flex items-center gap-3">
            <Skeleton className="h-10 w-10 shrink-0" />
            <div className="flex-1 space-y-2"><Skeleton className="h-4 w-1/2" /><Skeleton className="h-3 w-1/3" /></div>
          </div>
          <Skeleton className="h-3 w-full" />
          <Skeleton className="h-3 w-4/5" />
        </div>
      ))}
    </div>
  );
}
