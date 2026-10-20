import { useEffect } from "react";
import { AlertTriangle, CheckCircle2, ChevronDown, CircleSlash2, RefreshCw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { useModUpdateJob } from "@/store/mod-update-job";

export function ModUpdateToast() {
  const { status, visible, total, processed, completed, currentMod, failures, cancelRequested, minimized, dismiss, toggleMinimized } = useModUpdateJob();

  useEffect(() => {
    if (status !== "success" && status !== "cancelled") return;
    const timer = window.setTimeout(dismiss, 5000);
    return () => window.clearTimeout(timer);
  }, [status, dismiss]);

  if (!visible) return null;

  const running = status === "running";
  if (minimized && running) {
    return (
      <button
        type="button"
        className="mod-update-orbit pointer-events-auto relative isolate flex h-12 w-12 items-center justify-center overflow-hidden rounded-xl text-[var(--color-primary)] shadow-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"
        onClick={toggleMinimized}
        aria-label={`Expand update progress: ${processed} of ${total} processed. Now updating ${currentMod}`}
        title={`${processed} of ${total} · ${currentMod}`}
      >
        <RefreshCw aria-hidden="true" className="relative z-10 h-5 w-5" />
      </button>
    );
  }

  return (
    <div className="pointer-events-auto w-[min(24rem,calc(100vw-2rem))] rounded-lg border border-[var(--color-border)] bg-[var(--color-card)] p-4 text-[var(--color-foreground)] shadow-xl" role={status === "error" ? "alert" : "status"} aria-live={status === "error" ? "assertive" : "polite"}>
      <div className="flex items-start gap-3">
        {running ? <RefreshCw aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-primary)]" /> : status === "success" ? <CheckCircle2 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-accent)]" /> : status === "cancelled" ? <CircleSlash2 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-muted-foreground)]" /> : <AlertTriangle aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-destructive)]" />}
        <div className="min-w-0 flex-1">
          <p className="font-semibold">{running ? cancelRequested ? "Canceling updates" : "Updating mods" : status === "success" ? "Mods updated" : status === "cancelled" ? "Updates canceled" : "Updates need attention"}</p>
          <p className="text-sm text-[var(--color-muted-foreground)]">{processed} of {total} processed · {completed} updated</p>
          {running && <p className="mt-1 truncate text-sm" title={currentMod}>{cancelRequested ? "Finishing current mod: " : "Now updating: "}{currentMod}</p>}
          {(status === "error" || status === "cancelled") && failures.length > 0 && <details className="mt-2 text-sm text-[var(--color-destructive)]" open><summary className="cursor-pointer">{failures.length} issue{failures.length === 1 ? "" : "s"}</summary><ul className="mt-1 max-h-36 space-y-1 overflow-y-auto pl-4">{failures.map((failure, index) => <li key={index}><strong>{failure.name}:</strong> {failure.reason}</li>)}</ul></details>}
        </div>
        {running ? <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" onClick={toggleMinimized} aria-label="Minimize update progress"><ChevronDown aria-hidden="true" className="h-4 w-4" /></Button> : <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" onClick={dismiss} aria-label="Dismiss update notification"><X aria-hidden="true" className="h-4 w-4" /></Button>}
      </div>
      {running && <Progress className="mt-3" value={total ? processed / total * 100 : 0} aria-label="Mod update progress" />}
    </div>
  );
}
