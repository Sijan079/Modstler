import { Activity, AlertTriangle, CheckCircle2, ChevronDown, CircleSlash2, Pause, Play, Square, X } from "lucide-react";
import { useToastExit } from "@/hooks/useToastExit";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { usePackHealthJob } from "@/store/pack-health-job";

export function PackHealthToast() {
  const { status, visible, instanceName, completed, total, currentTask, error, cancelRequested, pauseRequested, paused, minimized, dismiss, toggleMinimized, pause, resume, cancel } = usePackHealthJob();

  const { closing, close } = useToastExit(status, visible, dismiss);


  if (!visible) return null;
  const running = status === "running";

  if (minimized && running) {
    return <button type="button" className={`${paused ? "mod-update-paused" : "mod-update-orbit"} pointer-events-auto relative isolate flex h-12 w-12 items-center justify-center overflow-hidden rounded-xl text-[var(--color-primary)] shadow-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]`} onClick={toggleMinimized} aria-label={`Expand ${paused ? "paused " : ""}Pack Health progress: ${completed} of ${total} checks complete. ${currentTask}`}>{paused ? <Pause aria-hidden="true" className="relative z-10 h-5 w-5" /> : <Activity aria-hidden="true" className="relative z-10 h-5 w-5" />}</button>;
  }

  return <div className={`pointer-events-auto w-[min(24rem,calc(100vw-2rem))] rounded-lg border border-[var(--color-border)] bg-[var(--color-card)] p-4 text-[var(--color-foreground)] shadow-xl ${closing ? "worker-toast-exit" : ""}`} role={status === "error" ? "alert" : "status"} aria-live={status === "error" ? "assertive" : "polite"}>
    <div className="flex items-start gap-3">
      {running ? paused ? <Pause aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-primary)]" /> : <Activity aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-primary)]" /> : status === "success" ? <CheckCircle2 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-accent)]" /> : status === "cancelled" ? <CircleSlash2 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-muted-foreground)]" /> : <AlertTriangle aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-destructive)]" />}
      <div className="min-w-0 flex-1">
        <p className="font-semibold">{running ? cancelRequested ? "Stopping health check" : paused ? "Health check paused" : pauseRequested ? "Pausing health check" : "Checking pack health" : status === "success" ? "Health check complete" : status === "cancelled" ? "Health check canceled" : "Health check stopped"}</p>
        <p className="text-sm text-[var(--color-muted-foreground)]">{instanceName} · {completed} of {total} checks</p>
        {running && <p className="mt-1 truncate text-sm">{cancelRequested ? "Finishing current check" : paused ? "Waiting to resume" : currentTask}</p>}
        {status === "error" && <p className="mt-1 break-words text-sm text-[var(--color-destructive)]">{error}</p>}
      </div>
      {running && <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" disabled={cancelRequested || currentTask === "Saving health check"} onClick={pauseRequested ? resume : pause} aria-label={pauseRequested ? "Resume health check" : "Pause health check"}>{pauseRequested ? <Play aria-hidden="true" className="h-4 w-4" /> : <Pause aria-hidden="true" className="h-4 w-4" />}</Button>}
      {running && <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0 hover:text-[var(--color-destructive)]" disabled={cancelRequested || currentTask === "Saving health check"} onClick={cancel} aria-label="Stop health check"><Square aria-hidden="true" className="h-4 w-4" /></Button>}
      {running ? <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" onClick={toggleMinimized} aria-label="Minimize health check"><ChevronDown aria-hidden="true" className="h-4 w-4" /></Button> : <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" onClick={close} aria-label="Dismiss health check notification"><X aria-hidden="true" className="h-4 w-4" /></Button>}
    </div>
    {running && <Progress className="mt-3" value={completed / total * 100} aria-label="Pack Health progress" />}
  </div>;
}
