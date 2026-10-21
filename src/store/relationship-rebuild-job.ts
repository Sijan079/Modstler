import type { QueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";
import { api } from "@/lib/api";
import { acquireModChangeJob, releaseModChangeJob, useModChangeJobLock } from "@/store/mod-change-job-lock";
import { routeWorker, workerResources } from "@/store/worker-scheduler";

type RebuildStatus = "idle" | "running" | "success" | "error" | "cancelled";

interface RebuildJobState {
  status: RebuildStatus;
  visible: boolean;
  instanceName: string;
  stage: string;
  jobId: string | null;
  processed: number;
  total: number;
  scanned: number;
  skipped: number;
  error: string | null;
  cancelRequested: boolean;
  minimized: boolean;
  dismiss: () => void;
  cancel: () => void;
  toggleMinimized: () => void;
}

export const useRelationshipRebuildJob = create<RebuildJobState>((set, get) => ({
  status: "idle",
  visible: false,
  instanceName: "",
  stage: "",
  jobId: null,
  processed: 0,
  total: 0,
  scanned: 0,
  skipped: 0,
  error: null,
  cancelRequested: false,
  minimized: false,
  dismiss: () => { if (get().status !== "running") set({ visible: false }); },
  cancel: () => {
    const job = get();
    if (job.status === "running" && !job.cancelRequested) {
      set({ cancelRequested: true });
      if (job.jobId) void api.mods.cancelScan(job.jobId);
    }
  },
  toggleMinimized: () => set((job) => ({ minimized: !job.minimized })),
}));

function runRelationshipRebuildJob(instanceId: string, instanceName: string, queryClient: QueryClient): boolean {
  if (!acquireModChangeJob("relationships")) return false;
  const jobId = crypto.randomUUID();
  useRelationshipRebuildJob.setState({ status: "running", visible: true, instanceName, stage: "Reading mod JARs", jobId, processed: 0, total: 0, scanned: 0, skipped: 0, error: null, cancelRequested: false, minimized: false });

  void (async () => {
    let unlisten: (() => void) | undefined;
    try {
      unlisten = await listen<{ jobId: string; processed: number; total: number; currentMod: string }>("modly:relationship-rescan-progress", ({ payload }) => {
        if (payload.jobId === jobId) useRelationshipRebuildJob.setState({ processed: payload.processed, total: payload.total, stage: payload.currentMod || "Reading mod JARs" });
      });
      if (useRelationshipRebuildJob.getState().cancelRequested) void api.mods.cancelScan(jobId);
      const { graph, scanned, skipped } = await api.mods.rescanRelationships(instanceId, jobId);
      if (useRelationshipRebuildJob.getState().cancelRequested) {
        useRelationshipRebuildJob.setState({ status: "cancelled", stage: "" });
        return;
      }
      queryClient.setQueryData(["instance-relationship-graph", instanceId], graph);
      useRelationshipRebuildJob.setState({ status: "success", stage: "", scanned, skipped });
      void api.files.appendLog("info", `Relationships scanned: ${instanceName} (${scanned} scanned, ${skipped} skipped)`, instanceName)
        .then(() => queryClient.invalidateQueries({ queryKey: ["logs"] }))
        .catch((error: unknown) => console.error("Failed to record relationship rebuild", error));
    } catch (cause) {
      const message = String(cause);
      useRelationshipRebuildJob.setState({ status: useRelationshipRebuildJob.getState().cancelRequested && message.includes("Scan canceled") ? "cancelled" : "error", error: message, stage: "" });
    } finally {
      unlisten?.();
      useRelationshipRebuildJob.setState({ jobId: null });
      void queryClient.invalidateQueries({ queryKey: ["mods", instanceId] });
      void queryClient.invalidateQueries({ queryKey: ["instance-relationship-graph", instanceId] });
      void queryClient.invalidateQueries({ queryKey: ["logs"] });
      releaseModChangeJob("relationships");
    }
  })();
  return true;
}

export function startRelationshipRebuildJob(instanceId: string, instanceName: string, queryClient: QueryClient): boolean {
  return routeWorker({
    key: `relationships:${instanceId}`,
    label: `Rebuild relationships · ${instanceName}`,
    resources: workerResources("mod", instanceId),
    canStart: () => !useModChangeJobLock.getState().activeJob,
    store: useRelationshipRebuildJob,
    start: () => runRelationshipRebuildJob(instanceId, instanceName, queryClient),
  });
}
