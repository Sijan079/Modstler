import { AlertTriangle, CheckCircle2, ChevronDown, CircleSlash2, Pause, Play, RefreshCw, Square, X } from "lucide-react";
import { useToastExit } from "@/hooks/useToastExit";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { useUpdateCheckJob } from "@/store/update-check-job";

export function UpdateCheckToast() {
  const { status, visible, instanceName, processed, total, currentMod, saved, error, cancelRequested, pauseRequested, paused, minimized, phase, dismiss, toggleMinimized, pause, resume, cancel } = useUpdateCheckJob();

  const { closing, close } = useToastExit(status, visible, dismiss);


  if (!visible) return null;
  const running = status === "running";
  const percent = total ? processed / total * 100 : 0;

  if (minimized && running) {
    return (
      <button type="button" className={`${paused ? "mod-update-paused" : "mod-update-orbit"} pointer-events-auto relative isolate flex h-12 w-12 items-center justify-center overflow-hidden rounded-xl text-[var(--color-primary)] shadow-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]`} onClick={toggleMinimized} aria-label={`Expand ${paused ? "paused " : ""}update check progress: ${processed} of ${total} mods checked. ${currentMod || instanceName}`}>
        {paused ? <Pause aria-hidden="true" className="relative z-10 h-5 w-5" /> : <RefreshCw aria-hidden="true" className="relative z-10 h-5 w-5" />}
      </button>
    );
  }

  return (
    <div className={`pointer-events-auto w-[min(24rem,calc(100vw-2rem))] rounded-lg border border-[var(--color-border)] bg-[var(--color-card)] p-4 text-[var(--color-foreground)] shadow-xl ${closing ? "worker-toast-exit" : ""}`} role={status === "error" ? "alert" : "status"} aria-live={status === "error" ? "assertive" : "polite"}>
      <div className="flex items-start gap-3">
        {running ? paused ? <Pause aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-primary)]" /> : <RefreshCw aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-primary)]" /> : status === "success" ? <CheckCircle2 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-accent)]" /> : status === "cancelled" ? <CircleSlash2 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-muted-foreground)]" /> : <AlertTriangle aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-destructive)]" />}
        <div className="min-w-0 flex-1">
          <p className="font-semibold">{running ? cancelRequested ? "Canceling update check" : paused ? "Update check paused" : pauseRequested ? "Pausing update check" : "Checking updates" : status === "success" ? "Update check complete" : status === "cancelled" ? "Update check canceled" : saved ? "Update check completed with errors" : "Update check stopped"}</p>
          <p className="text-sm text-[var(--color-muted-foreground)]">{instanceName}</p>
          {total > 0 && <p className="text-sm text-[var(--color-muted-foreground)]">{processed} of {total} mods checked</p>}
          {running && <p className="mt-1 truncate text-sm">{paused ? "Waiting to resume" : currentMod || "Preparing check"}</p>}
          {status === "error" && <p className="mt-1 break-words text-sm text-[var(--color-destructive)]">{error}</p>}
        </div>
        {running && <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" disabled={cancelRequested || phase !== "checking"} onClick={pauseRequested ? resume : pause} aria-label={pauseRequested ? "Resume update check" : "Pause update check"}>{pauseRequested ? <Play aria-hidden="true" className="h-4 w-4" /> : <Pause aria-hidden="true" className="h-4 w-4" />}</Button>}
        {running && <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0 hover:text-[var(--color-destructive)]" disabled={cancelRequested || phase !== "checking"} onClick={cancel} aria-label="Stop update check"><Square aria-hidden="true" className="h-4 w-4" /></Button>}
        {running ? <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" onClick={toggleMinimized} aria-label="Minimize update check progress"><ChevronDown aria-hidden="true" className="h-4 w-4" /></Button> : <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" onClick={close} aria-label="Dismiss update check notification"><X aria-hidden="true" className="h-4 w-4" /></Button>}
      </div>
      {running && <Progress className="mt-3" value={percent} aria-label="Update check progress" />}
    </div>
  );
}
