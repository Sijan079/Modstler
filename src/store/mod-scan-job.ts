import { listen } from "@tauri-apps/api/event";
import type { QueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import { api } from "@/lib/api";
import { acquireModChangeJob, releaseModChangeJob, useModChangeJobLock } from "@/store/mod-change-job-lock";
import { routeWorker, workerResources } from "@/store/worker-scheduler";
import { startPackHealthJob } from "@/store/pack-health-job";
import { autoCategorize, describeMods } from "@/lib/auto-categorize";

type ScanStatus = "idle" | "running" | "success" | "error" | "cancelled";
type ScanPhase = "scanning" | "links" | "snapshot" | "categorizing";

interface ScanJobState {
  status: ScanStatus;
  visible: boolean;
  jobId: string | null;
  phase: ScanPhase;
  processed: number;
  total: number;
  currentMod: string;
  /** Mods given a category by the last scan's categorizing step. */
  categorized: number;
  /** Why categorizing was skipped or failed; the scan itself still succeeded. */
  categorizeError: string | null;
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
  categorized: 0,
  categorizeError: null,
  error: null,
  cancelRequested: false,
  minimized: false,
  dismiss: () => { if (get().status !== "running") set({ visible: false }); },
  cancel: () => {
    const job = get();
    if (job.status === "running" && !job.cancelRequested) {
      set({ cancelRequested: true });
      if (job.jobId && job.phase !== "categorizing") void api.mods.cancelScan(job.jobId);
    }
  },
  toggleMinimized: () => set((job) => ({ minimized: !job.minimized })),
}));

function runModScanJob(instanceId: string, queryClient: QueryClient): boolean {
  if (!acquireModChangeJob("scan")) return false;
  const jobId = crypto.randomUUID();
  useModScanJob.setState({ status: "running", visible: true, jobId, phase: "scanning", processed: 0, total: 0, currentMod: "", categorized: 0, categorizeError: null, error: null, cancelRequested: false, minimized: false });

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
      const keys = await api.ai.keyStatus().catch(() => null);
      // Categorizing is the scan's last step. Its failure never fails the scan.
      if (settings.aiAutoCategorize && keys && keys.gemini !== "none" && !useModScanJob.getState().cancelRequested) {
        useModScanJob.setState({ phase: "categorizing", processed: 0, total: 0, currentMod: "" });
        try {
          const result = await autoCategorize(instanceId, {
            onBatch: (names, processed, total) => useModScanJob.setState({ currentMod: describeMods(names), processed, total }),
            stopped: () => useModScanJob.getState().cancelRequested,
          });
          // Stop during this step keeps the finished scan; only categorizing is cut short.
          if (result === null) useModScanJob.setState({ categorizeError: "Categorizing stopped" });
          else useModScanJob.setState({ categorized: result.categorized, categorizeError: result.error && `Categorizing failed: ${result.error}` });
          void queryClient.invalidateQueries({ queryKey: ["categories", instanceId] });
        } catch (cause) {
          useModScanJob.setState({ categorizeError: `Categorizing failed: ${cause}` });
          void api.updates.log(instanceId, "error", `Categorizing failed: ${cause}`).catch(() => {});
        }
      }
      if (settings.autoAuditAfterScan && !useModScanJob.getState().cancelRequested) {
        const instance = await api.instances.get(instanceId);
        if (instance) startPackHealthJob(instance, queryClient);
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
      void queryClient.invalidateQueries({ queryKey: ["pack-health", instanceId] });
      void queryClient.invalidateQueries({ queryKey: ["mod-info-relationships", instanceId] });
      void queryClient.invalidateQueries({ queryKey: ["instances"] });
      void queryClient.invalidateQueries({ queryKey: ["logs"] });
    }
  })();
  return true;
}

export function startModScanJob(instanceId: string, queryClient: QueryClient): boolean {
  return routeWorker({
    key: `mod-scan:${instanceId}`,
    label: "Scan mods",
    resources: workerResources("mod", instanceId),
    canStart: () => !useModChangeJobLock.getState().activeJob,
    store: useModScanJob,
    start: () => runModScanJob(instanceId, queryClient),
  });
}
