import { AlertTriangle, CheckCircle2, ChevronDown, Sparkles, X } from "lucide-react";
import { useToastExit } from "@/hooks/useToastExit";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { usePackProfileJob } from "@/store/pack-profile-job";

export function PackProfileToast() {
  const { status, visible, minimized, instanceName, error, dismiss, toggleMinimized } = usePackProfileJob();
  const { closing, close } = useToastExit(status, visible, dismiss);

  if (!visible) return null;
  const running = status === "running";

  if (minimized && running) return (
    <button type="button" className="mod-update-orbit pointer-events-auto relative isolate flex h-12 w-12 items-center justify-center overflow-hidden rounded-xl text-[var(--color-primary)] shadow-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]" onClick={toggleMinimized} aria-label={`Expand profile generation progress: ${instanceName}`}>
      <Sparkles aria-hidden="true" className="relative z-10 h-5 w-5" />
    </button>
  );

  return (
    <div className={`pointer-events-auto w-[min(24rem,calc(100vw-2rem))] rounded-lg border border-[var(--color-border)] bg-[var(--color-card)] p-4 text-[var(--color-foreground)] shadow-xl ${closing ? "worker-toast-exit" : ""}`} role={status === "error" ? "alert" : "status"} aria-live={status === "error" ? "assertive" : "polite"}>
      <div className="flex items-start gap-3">
        {running ? <Sparkles aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-primary)]" /> : status === "success" ? <CheckCircle2 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-accent)]" /> : <AlertTriangle aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-destructive)]" />}
        <div className="min-w-0 flex-1">
          <p className="font-semibold">{running ? "Generating profile" : status === "success" ? "Profile generated" : "Profile generation failed"}</p>
          <p className="truncate text-sm text-[var(--color-muted-foreground)]">{instanceName}</p>
          {status === "error" && <p className="mt-1 break-words text-sm text-[var(--color-destructive)]">{error}</p>}
        </div>
        <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" onClick={running ? toggleMinimized : close} aria-label={running ? "Minimize profile generation" : "Dismiss profile generation notification"}>
          {running ? <ChevronDown aria-hidden="true" className="h-4 w-4" /> : <X aria-hidden="true" className="h-4 w-4" />}
        </Button>
      </div>
      {running && <Progress className="mt-3 animate-pulse" value={0} aria-label="Profile generation progress" />}
    </div>
  );
}
