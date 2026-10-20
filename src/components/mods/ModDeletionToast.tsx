import { useEffect } from "react";
import { AlertTriangle, CheckCircle2, CircleSlash2, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { useModDeletionJob } from "@/store/mod-deletion-job";

export function ModDeletionToast() {
  const { status, visible, total, completed, currentMod, error, cancelRequested, dismiss } = useModDeletionJob();

  useEffect(() => {
    if (status !== "success" && status !== "cancelled") return;
    const timer = window.setTimeout(dismiss, 5000);
    return () => window.clearTimeout(timer);
  }, [status, dismiss]);

  if (!visible) return null;

  const running = status === "running";
  return (
    <div className="pointer-events-auto w-[min(24rem,calc(100vw-2rem))] rounded-lg border border-[var(--color-border)] bg-[var(--color-card)] p-4 text-[var(--color-foreground)] shadow-xl" role={status === "error" ? "alert" : "status"} aria-live={status === "error" ? "assertive" : "polite"}>
      <div className="flex items-start gap-3">
        {running ? <Trash2 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-primary)]" /> : status === "success" ? <CheckCircle2 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-accent)]" /> : status === "cancelled" ? <CircleSlash2 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-muted-foreground)]" /> : <AlertTriangle aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-destructive)]" />}
        <div className="min-w-0 flex-1">
          <p className="font-semibold">{running ? cancelRequested ? "Canceling removal" : "Removing mods" : status === "success" ? "Mods removed" : status === "cancelled" ? "Removal canceled" : "Removal stopped"}</p>
          <p className="text-sm text-[var(--color-muted-foreground)]">{completed} of {total} removed</p>
          {running && <p className="mt-1 truncate text-sm" title={currentMod}>{cancelRequested ? "Finishing current mod: " : "Now removing: "}{currentMod}</p>}
          {status === "error" && <p className="mt-1 break-words text-sm text-[var(--color-destructive)]">{error}</p>}
        </div>
        {!running && <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" onClick={dismiss} aria-label="Dismiss deletion notification"><X aria-hidden="true" className="h-4 w-4" /></Button>}
      </div>
      {running && <Progress className="mt-3" value={total ? completed / total * 100 : 0} aria-label="Mod deletion progress" />}
    </div>
  );
}
