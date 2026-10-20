import { useEffect } from "react";
import { AlertTriangle, CheckCircle2, ChevronDown, CircleSlash2, Network, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { useRelationshipRebuildJob } from "@/store/relationship-rebuild-job";

export function RelationshipRebuildToast() {
  const { status, visible, instanceName, stage, processed, total, scanned, skipped, error, cancelRequested, minimized, dismiss, toggleMinimized } = useRelationshipRebuildJob();

  useEffect(() => {
    if (status !== "success" && status !== "cancelled") return;
    const timer = window.setTimeout(dismiss, 5000);
    return () => window.clearTimeout(timer);
  }, [status, dismiss]);

  if (!visible) return null;
  const running = status === "running";

  if (minimized && running) {
    return (
      <button type="button" className="mod-update-orbit pointer-events-auto relative isolate flex h-12 w-12 items-center justify-center overflow-hidden rounded-xl text-[var(--color-primary)] shadow-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]" onClick={toggleMinimized} aria-label={`Expand relationship rebuild progress: ${processed} of ${total}. ${stage}`}>
        <Network aria-hidden="true" className="relative z-10 h-5 w-5" />
      </button>
    );
  }

  return (
    <div className="pointer-events-auto w-[min(24rem,calc(100vw-2rem))] rounded-lg border border-[var(--color-border)] bg-[var(--color-card)] p-4 text-[var(--color-foreground)] shadow-xl" role={status === "error" ? "alert" : "status"} aria-live={status === "error" ? "assertive" : "polite"}>
      <div className="flex items-start gap-3">
        {running ? <Network aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 animate-pulse text-[var(--color-primary)]" /> : status === "success" ? <CheckCircle2 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-accent)]" /> : status === "cancelled" ? <CircleSlash2 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-muted-foreground)]" /> : <AlertTriangle aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-destructive)]" />}
        <div className="min-w-0 flex-1">
          <p className="font-semibold">{running ? cancelRequested ? "Canceling rebuild" : "Rebuilding relationships" : status === "success" ? "Relationships rebuilt" : status === "cancelled" ? "Rebuild canceled" : "Rebuild stopped"}</p>
          <p className="truncate text-sm text-[var(--color-muted-foreground)]">{instanceName}</p>
          {running && total > 0 && <p className="text-sm text-[var(--color-muted-foreground)]">{processed} of {total} mods</p>}
          {running && <p className="mt-1 truncate text-sm">{stage}</p>}
          {status === "success" && <p className="mt-1 text-sm text-[var(--color-muted-foreground)]">{scanned} scanned{skipped ? `, ${skipped} skipped` : ""}</p>}
          {status === "error" && <p className="mt-1 break-words text-sm text-[var(--color-destructive)]">{error}</p>}
        </div>
        {running ? <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" onClick={toggleMinimized} aria-label="Minimize relationship rebuild"><ChevronDown aria-hidden="true" className="h-4 w-4" /></Button> : <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" onClick={dismiss} aria-label="Dismiss relationship rebuild notification"><X aria-hidden="true" className="h-4 w-4" /></Button>}
      </div>
      {running && total > 0 && <Progress className="mt-3" value={processed / total * 100} aria-label="Relationship scan progress" />}
    </div>
  );
}
