import { listen } from "@tauri-apps/api/event";
import type { QueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import { api } from "@/lib/api";
import type { ModIntegrityAudit } from "@/lib/types";
import { acquireModChangeJob, releaseModChangeJob } from "@/store/mod-change-job-lock";

type AuditStatus = "idle" | "running" | "success" | "error" | "cancelled";

interface AuditJobState {
  status: AuditStatus;
  visible: boolean;
  jobId: string | null;
  processed: number;
  total: number;
  currentMod: string;
  result: ModIntegrityAudit | null;
  error: string | null;
  cancelRequested: boolean;
  minimized: boolean;
  dismiss: () => void;
  cancel: () => void;
  toggleMinimized: () => void;
}

export const useModAuditJob = create<AuditJobState>((set, get) => ({
  status: "idle",
  visible: false,
  jobId: null,
  processed: 0,
  total: 0,
  currentMod: "",
  result: null,
  error: null,
  cancelRequested: false,
  minimized: false,
  dismiss: () => { if (get().status !== "running") set({ visible: false }); },
  cancel: () => {
    const job = get();
    if (job.status === "running" && !job.cancelRequested) {
      set({ cancelRequested: true });
      if (job.jobId) void api.mods.cancelIntegrityAudit(job.jobId);
    }
  },
  toggleMinimized: () => set((job) => ({ minimized: !job.minimized })),
}));

export function startModAuditJob(instanceId: string, queryClient: QueryClient): boolean {
  if (!acquireModChangeJob("audit")) return false;
  const jobId = crypto.randomUUID();
  useModAuditJob.setState({ status: "running", visible: true, jobId, processed: 0, total: 0, currentMod: "", result: null, error: null, cancelRequested: false, minimized: false });

  void (async () => {
    let unlisten: (() => void) | undefined;
    try {
      unlisten = await listen<{ jobId: string; processed: number; total: number; currentMod: string }>("modly:mod-audit-progress", ({ payload }) => {
        if (payload.jobId === jobId) useModAuditJob.setState({ processed: payload.processed, total: payload.total, currentMod: payload.currentMod });
      });
      if (useModAuditJob.getState().cancelRequested) void api.mods.cancelIntegrityAudit(jobId);
      const result = await api.mods.checkIntegrity(instanceId, jobId);
      useModAuditJob.setState({ status: "success", processed: result.totalMods, total: result.totalMods, currentMod: "", result });
      void queryClient.invalidateQueries({ queryKey: ["mod-integrity-audit", instanceId] });
    } catch (cause) {
      const message = String(cause);
      useModAuditJob.setState({ status: useModAuditJob.getState().cancelRequested && message.includes("Audit canceled") ? "cancelled" : "error", error: message, currentMod: "" });
    } finally {
      unlisten?.();
      useModAuditJob.setState({ jobId: null });
      releaseModChangeJob("audit");
      void queryClient.invalidateQueries({ queryKey: ["logs"] });
    }
  })();
  return true;
}
