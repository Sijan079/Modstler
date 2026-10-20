import { listen } from "@tauri-apps/api/event";
import type { QueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import { api } from "@/lib/api";
import { acquireModChangeJob, releaseModChangeJob } from "@/store/mod-change-job-lock";

type ScanStatus = "idle" | "running" | "success" | "error" | "cancelled";
type ScanPhase = "scanning" | "links" | "snapshot" | "audit";

interface ScanJobState {
  status: ScanStatus;
  visible: boolean;
  jobId: string | null;
  phase: ScanPhase;
  processed: number;
  total: number;
  currentMod: string;
  error: string | null;
  cancelRequested: boolean;
  minimized: boolean;
  dismiss: () => void;
  cancel: () => void;
  toggleMinimized: () => void;
}

export const useModScanJob = create<ScanJobState>((set, get) => ({
  status: "idle",
  visible: false,
  jobId: null,
  phase: "scanning",
  processed: 0,
  total: 0,
  currentMod: "",
  error: null,
  cancelRequested: false,
  minimized: false,
  dismiss: () => { if (get().status !== "running") set({ visible: false }); },
  cancel: () => {
    const job = get();
    if (job.status === "running" && job.phase !== "audit" && !job.cancelRequested) {
      set({ cancelRequested: true });
      if (job.jobId) void api.mods.cancelScan(job.jobId);
    }
  },
  toggleMinimized: () => set((job) => ({ minimized: !job.minimized })),
}));

export function startModScanJob(instanceId: string, queryClient: QueryClient): boolean {
  if (!acquireModChangeJob("scan")) return false;
  const jobId = crypto.randomUUID();
  useModScanJob.setState({ status: "running", visible: true, jobId, phase: "scanning", processed: 0, total: 0, currentMod: "", error: null, cancelRequested: false, minimized: false });

  void (async () => {
    let unlisten: (() => void) | undefined;
    try {
      unlisten = await listen<{ jobId: string; phase: ScanPhase; processed: number; total: number; currentMod: string }>("modly:mod-scan-progress", ({ payload }) => {
        if (payload.jobId === jobId) useModScanJob.setState({ phase: payload.phase, processed: payload.processed, total: payload.total, currentMod: payload.currentMod });
      });
      if (useModScanJob.getState().cancelRequested) void api.mods.cancelScan(jobId);
      await api.mods.scan(instanceId, jobId);
      void queryClient.invalidateQueries({ queryKey: ["mods", instanceId] });
      const settings = await api.settings.get();
      if (settings.autoAuditAfterScan && !useModScanJob.getState().cancelRequested) {
        useModScanJob.setState({ phase: "audit", currentMod: "" });
        await api.mods.checkIntegrity(instanceId);
        void queryClient.invalidateQueries({ queryKey: ["mod-integrity-audit", instanceId] });
      }
      useModScanJob.setState({ status: "success", currentMod: "" });
    } catch (cause) {
      const message = String(cause);
      useModScanJob.setState({ status: useModScanJob.getState().cancelRequested && message.includes("Scan canceled") ? "cancelled" : "error", error: message, currentMod: "" });
    } finally {
      unlisten?.();
      useModScanJob.setState({ jobId: null });
      releaseModChangeJob("scan");
      void queryClient.invalidateQueries({ queryKey: ["mods", instanceId] });
      void queryClient.invalidateQueries({ queryKey: ["instance-relationship-graph", instanceId] });
      void queryClient.invalidateQueries({ queryKey: ["mod-info-relationships", instanceId] });
      void queryClient.invalidateQueries({ queryKey: ["instances"] });
      void queryClient.invalidateQueries({ queryKey: ["logs"] });
    }
  })();
  return true;
}
