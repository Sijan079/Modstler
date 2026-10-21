import { AlertTriangle, CheckCircle2, ChevronDown, Copy, Trash2, X } from "lucide-react";
import { useToastExit } from "@/hooks/useToastExit";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { useInstanceFileJob } from "@/store/instance-file-job";

export function InstanceFileToast() {
  const { kind, status, visible, minimized, instanceName, currentTask, processed, total, error, dismiss, toggleMinimized } = useInstanceFileJob();

  const { closing, close } = useToastExit(status, visible, dismiss);


  if (!visible) return null;
  const running = status === "running";
  const Icon = kind === "duplicate" ? Copy : Trash2;
  const label = kind === "duplicate" ? "Duplicate instance" : "Delete instance";

  if (minimized && running) return (
    <button type="button" className="mod-update-orbit pointer-events-auto relative isolate flex h-12 w-12 items-center justify-center overflow-hidden rounded-xl text-[var(--color-primary)] shadow-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]" onClick={toggleMinimized} aria-label={`Expand ${label.toLowerCase()} progress: ${instanceName}`}>
      <Icon aria-hidden="true" className="relative z-10 h-5 w-5" />
    </button>
  );

  return (
    <div className={`pointer-events-auto w-[min(24rem,calc(100vw-2rem))] rounded-lg border border-[var(--color-border)] bg-[var(--color-card)] p-4 text-[var(--color-foreground)] shadow-xl ${closing ? "worker-toast-exit" : ""}`} role={status === "error" ? "alert" : "status"} aria-live={status === "error" ? "assertive" : running ? "off" : "polite"}>
      <div className="flex items-start gap-3">
        {running ? <Icon aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-primary)]" /> : status === "success" ? <CheckCircle2 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-accent)]" /> : <AlertTriangle aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-destructive)]" />}
        <div className="min-w-0 flex-1">
          <p className="font-semibold">{label}{status === "success" ? " complete" : status === "error" ? " failed" : ""}</p>
          <p className="truncate text-sm text-[var(--color-muted-foreground)]">{instanceName}</p>
          {running && <p className="mt-1 text-sm">{currentTask}</p>}
          {running && <div className="mt-2"><div className="mb-1 text-xs text-[var(--color-muted-foreground)]">{total ? `${processed}/${total} ${kind === "duplicate" ? "files" : "items"}` : "Preparing"}</div><Progress value={total ? processed / total * 100 : 0} className={total ? "" : "animate-pulse"} aria-label={`${label} progress`} /></div>}
          {status === "error" && <p className="mt-1 break-words text-sm text-[var(--color-destructive)]">{error}</p>}
        </div>
        <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" onClick={running ? toggleMinimized : close} aria-label={running ? `Minimize ${label.toLowerCase()}` : `Dismiss ${label.toLowerCase()} notification`}>
          {running ? <ChevronDown aria-hidden="true" className="h-4 w-4" /> : <X aria-hidden="true" className="h-4 w-4" />}
        </Button>
      </div>
    </div>
  );
}
