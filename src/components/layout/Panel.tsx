import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export type Tone = "good" | "error" | "warning" | "note";

const toneColor: Record<Tone, string> = {
  good: "var(--color-success)",
  error: "var(--color-destructive)",
  warning: "var(--color-warning)",
  note: "var(--color-note)",
};

/** Flat bordered panel with the A2UI 64px header strip. */
export function Panel({ title, action, children, className, bodyClassName }: {
  title?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <section className={cn("flex min-w-0 flex-col rounded-sm border border-[var(--color-border)] bg-[var(--color-card)]", className)}>
      {title && (
        <div className="flex h-16 shrink-0 items-center justify-between gap-4 border-b border-[var(--color-border)] px-6">
          <h2 className="text-base font-semibold">{title}</h2>
          {action}
        </div>
      )}
      <div className={cn("flex-1 px-6", bodyClassName)}>{children}</div>
    </section>
  );
}

export function Dot({ tone }: { tone: Tone }) {
  return <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0" style={{ background: toneColor[tone] }} />;
}

/** Row of equal blocks, one per item, coloured by tone. */
export function SegmentBar({ segments, height = 24, label }: { segments: Tone[]; height?: number; label: string }) {
  return (
    <div role="img" aria-label={label} className="flex gap-1">
      {segments.length === 0
        ? <span className="flex-1 bg-[var(--color-secondary)]" style={{ height }} />
        : segments.map((tone, index) => <span key={index} className="flex-1" style={{ height, background: toneColor[tone] }} />)}
    </div>
  );
}

/** Scale counts to a fixed number of blocks so large packs stay readable. */
export function scaleSegments(parts: [Tone, number][], blocks = 40): Tone[] {
  const total = parts.reduce((sum, [, count]) => sum + count, 0);
  if (total === 0) return [];
  if (total <= blocks) return parts.flatMap(([tone, count]) => Array<Tone>(count).fill(tone));
  return parts.flatMap(([tone, count]) => Array<Tone>(count > 0 ? Math.max(1, Math.round((count / total) * blocks)) : 0).fill(tone));
}

export function Legend({ items }: { items: [Tone, string][] }) {
  return (
    <div className="flex flex-wrap gap-x-6 gap-y-2">
      {items.map(([tone, text]) => <span key={text} className="inline-flex items-center gap-2 text-sm"><Dot tone={tone} />{text}</span>)}
    </div>
  );
}

export function Stat({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="min-w-24 flex-1">
      <p className="text-sm text-[var(--color-muted-foreground)]">{label}</p>
      <p className="mt-1 text-[32px] font-semibold leading-10 tabular-nums">{value}</p>
    </div>
  );
}
