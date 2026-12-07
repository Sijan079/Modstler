import { AlertTriangle, CheckCircle2, ChevronDown, CircleSlash2, Pause, Play, RefreshCw, Square, X } from "lucide-react";
import { useToastExit } from "@/hooks/useToastExit";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { useModUpdateJob } from "@/store/mod-update-job";

export function ModUpdateToast() {
  const { status, mode, visible, total, processed, completed, currentMod, failures, cancelRequested, pauseRequested, paused, minimized, dismiss, toggleMinimized, pause, resume, cancel } = useModUpdateJob();

  const { closing, close } = useToastExit(status, visible, dismiss);


  if (!visible) return null;

  const running = status === "running";
  if (minimized && running) {
    return (
      <button
        type="button"
        className={`${paused ? "mod-update-paused" : "mod-update-orbit"} pointer-events-auto relative isolate flex h-12 w-12 items-center justify-center overflow-hidden rounded-xl text-[var(--color-primary)] shadow-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]`}
        onClick={toggleMinimized}
        aria-label={`Expand ${paused ? "paused " : ""}update progress: ${processed} of ${total} processed. ${currentMod}`}
      >
        {paused ? <Pause aria-hidden="true" className="relative z-10 h-5 w-5" /> : <RefreshCw aria-hidden="true" className="relative z-10 h-5 w-5" />}
      </button>
    );
  }

  return (
    <div className={`pointer-events-auto w-[min(24rem,calc(100vw-2rem))] rounded-lg border border-[var(--color-border)] bg-[var(--color-card)] p-4 text-[var(--color-foreground)] shadow-xl ${closing ? "worker-toast-exit" : ""}`} role={status === "error" ? "alert" : "status"} aria-live={status === "error" ? "assertive" : "polite"}>
      <div className="flex items-start gap-3">
        {running ? paused ? <Pause aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-primary)]" /> : <RefreshCw aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-primary)]" /> : status === "success" ? <CheckCircle2 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-accent)]" /> : status === "cancelled" ? <CircleSlash2 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-muted-foreground)]" /> : <AlertTriangle aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-destructive)]" />}
        <div className="min-w-0 flex-1">
          <p className="font-semibold">{mode === "install"
            ? running ? cancelRequested ? "Canceling install" : paused ? "Install paused" : pauseRequested ? "Pausing install" : "Installing" : status === "success" ? "Installed" : status === "cancelled" ? "Install canceled" : "Install needs attention"
            : running ? cancelRequested ? "Canceling updates" : paused ? "Updates paused" : pauseRequested ? "Pausing updates" : "Updating mods" : status === "success" ? "Mods updated" : status === "cancelled" ? "Updates canceled" : "Updates need attention"}</p>
          <p className="text-sm text-[var(--color-muted-foreground)]">{processed} of {total} processed · {completed} {mode === "install" ? "installed" : "updated"}</p>
          {running && <p className="mt-1 truncate text-sm">{paused ? "Waiting to resume" : `${cancelRequested ? "Finishing current mod: " : mode === "install" ? "Now installing: " : "Now updating: "}${currentMod}`}</p>}
          {(status === "error" || status === "cancelled") && failures.length > 0 && <details className="mt-2 text-sm text-[var(--color-destructive)]" open><summary className="cursor-pointer">{failures.length} issue{failures.length === 1 ? "" : "s"}</summary><ul className="mt-1 max-h-36 space-y-1 overflow-y-auto pl-4">{failures.map((failure, index) => <li key={index}><strong>{failure.name}:</strong> {failure.reason}</li>)}</ul></details>}
        </div>
        {running && <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" disabled={cancelRequested} onClick={pauseRequested ? resume : pause} aria-label={pauseRequested ? "Resume mod updates" : "Pause mod updates"}>{pauseRequested ? <Play aria-hidden="true" className="h-4 w-4" /> : <Pause aria-hidden="true" className="h-4 w-4" />}</Button>}
        {running && <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0 hover:text-[var(--color-destructive)]" disabled={cancelRequested} onClick={cancel} aria-label="Stop mod updates"><Square aria-hidden="true" className="h-4 w-4" /></Button>}
        {running ? <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" onClick={toggleMinimized} aria-label="Minimize update progress"><ChevronDown aria-hidden="true" className="h-4 w-4" /></Button> : <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" onClick={close} aria-label="Dismiss update notification"><X aria-hidden="true" className="h-4 w-4" /></Button>}
      </div>
      {running && <Progress className="mt-3" value={total ? processed / total * 100 : 0} aria-label="Mod update progress" />}
    </div>
  );
}
