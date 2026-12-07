import { AlertTriangle, CheckCircle2, ChevronDown, CircleSlash2, ScanSearch, Square, X } from "lucide-react";
import { useToastExit } from "@/hooks/useToastExit";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { useModScanJob } from "@/store/mod-scan-job";

export function ModScanToast() {
  const { status, visible, phase, processed, total, currentMod, categorized, categorizeError, error, cancelRequested, minimized, dismiss, toggleMinimized, cancel } = useModScanJob();

  const { closing, close } = useToastExit(status, visible, dismiss);


  if (!visible) return null;
  const running = status === "running";
  const stage = phase === "categorizing" ? currentMod ? `Categorizing ${currentMod}` : "Categorizing" : phase === "links" ? "Finding mod links" : phase === "snapshot" ? "Saving review snapshot" : currentMod ? `Scanning ${currentMod}` : "Preparing scan";
  const percent = phase === "categorizing" ? 90 + (total ? processed / total * 10 : 0) : phase === "snapshot" ? 88 : phase === "links" ? 84 : total ? processed / total * 80 : 0;

  if (minimized && running) {
    return (
      <button type="button" className="mod-update-orbit pointer-events-auto relative isolate flex h-12 w-12 items-center justify-center overflow-hidden rounded-xl text-[var(--color-primary)] shadow-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]" onClick={toggleMinimized} aria-label={`Expand scan progress: ${processed} of ${total} mods scanned. ${stage}`}>
        <ScanSearch aria-hidden="true" className="relative z-10 h-5 w-5" />
      </button>
    );
  }

  return (
    <div className={`pointer-events-auto w-[min(24rem,calc(100vw-2rem))] rounded-lg border border-[var(--color-border)] bg-[var(--color-card)] p-4 text-[var(--color-foreground)] shadow-xl ${closing ? "worker-toast-exit" : ""}`} role={status === "error" ? "alert" : "status"} aria-live={status === "error" ? "assertive" : "polite"}>
      <div className="flex items-start gap-3">
        {running ? <ScanSearch aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-primary)]" /> : status === "success" ? <CheckCircle2 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-accent)]" /> : status === "cancelled" ? <CircleSlash2 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-muted-foreground)]" /> : <AlertTriangle aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-destructive)]" />}
        <div className="min-w-0 flex-1">
          <p className="font-semibold">{running ? cancelRequested ? "Canceling scan" : "Scanning mods" : status === "success" ? "Mods scanned" : status === "cancelled" ? "Scan canceled" : "Scan stopped"}</p>
          {total > 0 && <p className="text-sm text-[var(--color-muted-foreground)]">{processed} of {total} mods {phase === "categorizing" ? "categorized" : "scanned"}</p>}
          {status === "success" && categorized > 0 && <p className="text-sm text-[var(--color-muted-foreground)]">{categorized} mods categorized</p>}
          {status === "success" && categorizeError && <p className="mt-1 break-words text-sm text-[var(--color-muted-foreground)]">{categorizeError}</p>}
          {running && <p className="mt-1 truncate text-sm">{stage}</p>}
          {status === "error" && <p className="mt-1 break-words text-sm text-[var(--color-destructive)]">{error}</p>}
        </div>
        {running && <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0 hover:text-[var(--color-destructive)]" disabled={cancelRequested} onClick={cancel} aria-label="Stop mod scan"><Square aria-hidden="true" className="h-4 w-4" /></Button>}
        {running ? <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" onClick={toggleMinimized} aria-label="Minimize scan progress"><ChevronDown aria-hidden="true" className="h-4 w-4" /></Button> : <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" onClick={close} aria-label="Dismiss scan notification"><X aria-hidden="true" className="h-4 w-4" /></Button>}
      </div>
      {running && <Progress className="mt-3" value={percent} aria-label="Mod scan progress" />}
    </div>
  );
}
