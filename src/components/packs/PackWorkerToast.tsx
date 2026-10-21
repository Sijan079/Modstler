import { AlertTriangle, CheckCircle2, ChevronDown, CircleSlash2, Copy, Eye, EyeOff, Pause, Play, ScanSearch, Square, Trash2, X } from "lucide-react";
import { useToastExit } from "@/hooks/useToastExit";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { usePackWorkerJob } from "@/store/pack-worker-job";

const labels = { scan: "Scan Packs", copy: "Copy Packs", delete: "Remove Packs", enable: "Enable Packs", disable: "Disable Packs" };
const icons = { scan: ScanSearch, copy: Copy, delete: Trash2, enable: Eye, disable: EyeOff };

export function PackWorkerToast() {
  const { kind, status, visible, minimized, instanceName, currentTask, completed, total, error, cancelRequested, pauseRequested, paused, dismiss, toggleMinimized, pause, resume, cancel } = usePackWorkerJob();

  const { closing, close } = useToastExit(status, visible, dismiss);

  if (!visible) return null;
  const running = status === "running";
  const Icon = icons[kind];
  if (minimized && running) {
    return <button type="button" className={`${paused ? "mod-update-paused" : "mod-update-orbit"} pointer-events-auto relative isolate flex h-12 w-12 items-center justify-center overflow-hidden rounded-xl text-[var(--color-primary)] shadow-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]`} onClick={toggleMinimized} aria-label={`Expand ${paused ? "paused " : ""}${labels[kind]} progress: ${completed} of ${total}. ${currentTask}`}>{paused ? <Pause aria-hidden="true" className="relative z-10 h-5 w-5" /> : <Icon aria-hidden="true" className="relative z-10 h-5 w-5" />}</button>;
  }

  return <div className={`pointer-events-auto w-[min(24rem,calc(100vw-2rem))] rounded-lg border border-[var(--color-border)] bg-[var(--color-card)] p-4 text-[var(--color-foreground)] shadow-xl ${closing ? "worker-toast-exit" : ""}`} role={status === "error" ? "alert" : "status"} aria-live={status === "error" ? "assertive" : "polite"}>
    <div className="flex items-start gap-3">
      {running ? paused ? <Pause aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-primary)]" /> : <Icon aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-primary)]" /> : status === "success" ? <CheckCircle2 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-accent)]" /> : status === "cancelled" ? <CircleSlash2 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-muted-foreground)]" /> : <AlertTriangle aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-destructive)]" />}
      <div className="min-w-0 flex-1">
        <p className="font-semibold">{running ? cancelRequested ? `Stopping ${labels[kind].toLowerCase()}` : paused ? `${labels[kind]} paused` : pauseRequested ? `Pausing ${labels[kind].toLowerCase()}` : labels[kind] : status === "success" ? `${labels[kind]} complete` : status === "cancelled" ? `${labels[kind]} canceled` : `${labels[kind]} stopped`}</p>
        <p className="text-sm text-[var(--color-muted-foreground)]">{instanceName} · {completed} of {total}</p>
        {running && <p className="mt-1 break-words text-sm">{cancelRequested ? "Finishing current item" : paused ? "Waiting to resume" : currentTask}</p>}
        {status === "error" && <p className="mt-1 break-words text-sm text-[var(--color-destructive)]">{currentTask}: {error}</p>}
      </div>
      {running && <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" disabled={cancelRequested} onClick={pauseRequested ? resume : pause} aria-label={`${pauseRequested ? "Resume" : "Pause"} ${labels[kind]}`}>{pauseRequested ? <Play aria-hidden="true" className="h-4 w-4" /> : <Pause aria-hidden="true" className="h-4 w-4" />}</Button>}
      {running && <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0 hover:text-[var(--color-destructive)]" disabled={cancelRequested} onClick={cancel} aria-label={`Stop ${labels[kind]}`}><Square aria-hidden="true" className="h-4 w-4" /></Button>}
      {running ? <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" onClick={toggleMinimized} aria-label={`Minimize ${labels[kind]} progress`}><ChevronDown aria-hidden="true" className="h-4 w-4" /></Button> : <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" onClick={close} aria-label={`Dismiss ${labels[kind]} notification`}><X aria-hidden="true" className="h-4 w-4" /></Button>}
    </div>
    {running && <Progress className="mt-3" value={completed / total * 100} aria-label={`${labels[kind]} progress`} />}
  </div>;
}
