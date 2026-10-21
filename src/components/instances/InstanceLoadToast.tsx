import { AlertTriangle, CheckCircle2, ChevronDown, CircleSlash2, FolderSearch, Square, X } from "lucide-react";
import { useToastExit } from "@/hooks/useToastExit";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { useInstanceLoadJob } from "@/store/instance-load-job";

export function InstanceLoadToast() {
  const { status, visible, instanceName, waiting, completed, total, currentMod, modScanDone, error, cancelRequested, minimized, dismiss, toggleMinimized, cancel } = useInstanceLoadJob();

  const { closing, close } = useToastExit(status, visible, dismiss);


  if (!visible) return null;
  const running = status === "running";
  const currentTask = waiting ? "Waiting for another mod change" : completed === total ? "Refreshing instance" : !modScanDone ? currentMod ? `Scanning ${currentMod}` : "Scanning mods and folders" : "Reading pack and config folders";

  if (minimized && running) {
    return (
      <button type="button" className="mod-update-orbit pointer-events-auto relative isolate flex h-12 w-12 items-center justify-center overflow-hidden rounded-xl text-[var(--color-primary)] shadow-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]" onClick={toggleMinimized} aria-label={`Expand instance load progress: ${instanceName}, ${completed} of ${total} scans complete`}>
        <FolderSearch aria-hidden="true" className="relative z-10 h-5 w-5" />
      </button>
    );
  }

  return (
    <div className={`pointer-events-auto w-[min(24rem,calc(100vw-2rem))] rounded-lg border border-[var(--color-border)] bg-[var(--color-card)] p-4 text-[var(--color-foreground)] shadow-xl ${closing ? "worker-toast-exit" : ""}`} role={status === "error" ? "alert" : "status"} aria-live={status === "error" ? "assertive" : "polite"}>
      <div className="flex items-start gap-3">
        {running ? <FolderSearch aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-primary)]" /> : status === "success" ? <CheckCircle2 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-accent)]" /> : status === "cancelled" ? <CircleSlash2 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-muted-foreground)]" /> : <AlertTriangle aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-destructive)]" />}
        <div className="min-w-0 flex-1">
          <p className="font-semibold">{running ? cancelRequested ? "Stopping instance load" : "Loading instance" : status === "success" ? "Instance loaded" : status === "cancelled" ? "Instance load stopped" : "Instance load failed"}</p>
          <p className="truncate text-sm text-[var(--color-muted-foreground)]">{instanceName}</p>
          {running && <p className="mt-1 truncate text-sm">{cancelRequested ? waiting ? "Stopping" : "Finishing current scans" : currentTask}</p>}
          {status === "error" && <p className="mt-1 whitespace-pre-line break-words text-sm text-[var(--color-destructive)]">{error}</p>}
        </div>
        {running && <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0 hover:text-[var(--color-destructive)]" disabled={cancelRequested} onClick={cancel} aria-label="Stop instance load"><Square aria-hidden="true" className="h-4 w-4" /></Button>}
        {running ? <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" onClick={toggleMinimized} aria-label="Minimize instance load"><ChevronDown aria-hidden="true" className="h-4 w-4" /></Button> : <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" onClick={close} aria-label="Dismiss instance load notification"><X aria-hidden="true" className="h-4 w-4" /></Button>}
      </div>
      {running && <><p className="mt-2 text-xs text-[var(--color-muted-foreground)]">{completed} of {total} scans complete</p><Progress className="mt-2" value={total ? completed / total * 100 : 0} aria-label="Instance load progress" /></>}
    </div>
  );
}
