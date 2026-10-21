import { AlertTriangle, CheckCircle2, ChevronDown, CircleSlash2, ScanSearch, Square, X } from "lucide-react";
import { useToastExit } from "@/hooks/useToastExit";
import { Button } from "@/components/ui/button";
import { useConfigScanJob } from "@/store/config-scan-job";

export function ConfigScanToast() {
  const { status, visible, instanceName, processed, currentFile, unused, needsModScan, error, cancelRequested, minimized, dismiss, toggleMinimized, cancel } = useConfigScanJob();

  const { closing, close } = useToastExit(status, visible, dismiss);


  if (!visible) return null;
  const running = status === "running";
  if (minimized && running) {
    return (
      <button type="button" className="mod-update-orbit pointer-events-auto relative isolate flex h-12 w-12 items-center justify-center overflow-hidden rounded-xl text-[var(--color-primary)] shadow-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]" onClick={toggleMinimized} aria-label={`Expand config scan progress: ${processed} entries scanned`}>
        <ScanSearch aria-hidden="true" className="relative z-10 h-5 w-5" />
      </button>
    );
  }

  return (
    <div className={`pointer-events-auto w-[min(24rem,calc(100vw-2rem))] rounded-lg border border-[var(--color-border)] bg-[var(--color-card)] p-4 text-[var(--color-foreground)] shadow-xl ${closing ? "worker-toast-exit" : ""}`} role={status === "error" ? "alert" : "status"} aria-live={status === "error" ? "assertive" : "polite"}>
      <div className="flex items-start gap-3">
        {running ? <ScanSearch aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 animate-pulse text-[var(--color-primary)]" /> : status === "success" ? <CheckCircle2 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-accent)]" /> : status === "cancelled" ? <CircleSlash2 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-muted-foreground)]" /> : <AlertTriangle aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-destructive)]" />}
        <div className="min-w-0 flex-1">
          <p className="font-semibold">{running ? cancelRequested ? "Canceling scan" : "Scanning configs" : status === "success" ? "Configs scanned" : status === "cancelled" ? "Scan canceled" : "Config scan stopped"}</p>
          <p className="truncate text-sm text-[var(--color-muted-foreground)]">{instanceName}</p>
          {running && <p className="mt-1 truncate text-sm">{currentFile || "Reading config files"}{processed > 0 ? ` · ${processed} entries` : ""}</p>}
          {status === "success" && unused.length > 0 && <p className="mt-1 text-sm">{unused.length} possible leftover{unused.length === 1 ? "" : "s"} to review in Configs</p>}
          {status === "success" && needsModScan && <p className="mt-1 text-sm">Scan Mods first to check for leftover configs.</p>}
          {status === "error" && <p className="mt-1 break-words text-sm text-[var(--color-destructive)]">{error}</p>}
        </div>
        {running && <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0 hover:text-[var(--color-destructive)]" disabled={cancelRequested} onClick={cancel} aria-label="Stop config scan"><Square aria-hidden="true" className="h-4 w-4" /></Button>}
        {running ? <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" onClick={toggleMinimized} aria-label="Minimize config scan"><ChevronDown aria-hidden="true" className="h-4 w-4" /></Button> : <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" onClick={close} aria-label="Dismiss config scan notification"><X aria-hidden="true" className="h-4 w-4" /></Button>}
      </div>
    </div>
  );
}
