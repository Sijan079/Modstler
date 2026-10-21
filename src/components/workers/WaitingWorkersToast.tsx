import { Clock3, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { cancelQueuedWorker, useWorkerSchedule } from "@/store/worker-scheduler";

export function WaitingWorkersToast() {
  const waiting = useWorkerSchedule((state) => state.waiting);
  if (waiting.length === 0) return null;
  const next = waiting[0];

  return (
    <div className="pointer-events-auto flex w-[min(24rem,calc(100vw-2rem))] items-start gap-3 rounded-lg border border-[var(--color-border)] bg-[var(--color-card)] p-4 text-[var(--color-foreground)] shadow-xl" role="status">
      <Clock3 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-primary)]" />
      <div className="min-w-0 flex-1">
        <p className="font-semibold">Waiting{waiting.length > 1 ? ` · ${waiting.length} jobs` : ""}</p>
        <Tooltip content={next.label} className="w-full min-w-0"><span tabIndex={0} className="block w-full truncate text-sm text-[var(--color-muted-foreground)]">{next.label}</span></Tooltip>
      </div>
      <Tooltip content="Cancel queued job"><Button variant="ghost" size="icon" className="h-8 w-8 shrink-0 hover:text-[var(--color-destructive)]" onClick={() => cancelQueuedWorker(next.id)} aria-label={`Cancel queued job: ${next.label}`}><Square aria-hidden="true" className="h-4 w-4" /></Button></Tooltip>
    </div>
  );
}
