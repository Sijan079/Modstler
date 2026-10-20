import { useEffect } from "react";
import { AlertTriangle, CheckCircle2, ChevronDown, CircleSlash2, RefreshCw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { useUpdateCheckJob } from "@/store/update-check-job";

export function UpdateCheckToast() {
  const { status, visible, instanceName, processed, total, currentMod, saved, error, cancelRequested, minimized, dismiss, toggleMinimized } = useUpdateCheckJob();

  useEffect(() => {
    if (status !== "success" && status !== "cancelled") return;
    const timer = window.setTimeout(dismiss, 5000);
    return () => window.clearTimeout(timer);
  }, [status, dismiss]);

  if (!visible) return null;
  const running = status === "running";
  const percent = total ? processed / total * 100 : 0;

  if (minimized && running) {
    return (
      <button type="button" className="mod-update-orbit pointer-events-auto relative isolate flex h-12 w-12 items-center justify-center overflow-hidden rounded-xl text-[var(--color-primary)] shadow-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]" onClick={toggleMinimized} aria-label={`Expand update check progress: ${processed} of ${total} mods checked. ${currentMod || instanceName}`}>
        <RefreshCw aria-hidden="true" className="relative z-10 h-5 w-5" />
      </button>
    );
  }

  return (
    <div className="pointer-events-auto w-[min(24rem,calc(100vw-2rem))] rounded-lg border border-[var(--color-border)] bg-[var(--color-card)] p-4 text-[var(--color-foreground)] shadow-xl" role={status === "error" ? "alert" : "status"} aria-live={status === "error" ? "assertive" : "polite"}>
      <div className="flex items-start gap-3">
        {running ? <RefreshCw aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-primary)]" /> : status === "success" ? <CheckCircle2 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-accent)]" /> : status === "cancelled" ? <CircleSlash2 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-muted-foreground)]" /> : <AlertTriangle aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-destructive)]" />}
        <div className="min-w-0 flex-1">
          <p className="font-semibold">{running ? cancelRequested ? "Canceling update check" : "Checking updates" : status === "success" ? "Update check complete" : status === "cancelled" ? "Update check canceled" : saved ? "Update check completed with errors" : "Update check stopped"}</p>
          <p className="text-sm text-[var(--color-muted-foreground)]">{instanceName}{total > 0 ? ` · ${processed} of ${total} mods checked` : ""}</p>
          {running && <p className="mt-1 truncate text-sm">{currentMod || "Preparing check"}</p>}
          {status === "error" && <p className="mt-1 break-words text-sm text-[var(--color-destructive)]">{error}</p>}
        </div>
        {running ? <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" onClick={toggleMinimized} aria-label="Minimize update check progress"><ChevronDown aria-hidden="true" className="h-4 w-4" /></Button> : <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" onClick={dismiss} aria-label="Dismiss update check notification"><X aria-hidden="true" className="h-4 w-4" /></Button>}
      </div>
      {running && <Progress className="mt-3" value={percent} aria-label="Update check progress" />}
    </div>
  );
}
