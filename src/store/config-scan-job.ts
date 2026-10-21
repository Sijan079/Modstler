import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";
import { api } from "@/lib/api";
import type { ConfigTreeNode, UnusedConfigCandidate } from "@/lib/types";
import { routeWorker, workerResources } from "@/store/worker-scheduler";

type Status = "idle" | "running" | "success" | "error" | "cancelled";

interface ConfigScanJobState {
  status: Status;
  visible: boolean;
  instanceId: string | null;
  instanceName: string;
  jobId: string | null;
  processed: number;
  currentFile: string;
  tree: ConfigTreeNode[] | null;
  unused: UnusedConfigCandidate[];
  needsModScan: boolean;
  reviewPending: boolean;
  error: string | null;
  cancelRequested: boolean;
  minimized: boolean;
  dismiss: () => void;
  cancel: () => void;
  toggleMinimized: () => void;
  markReviewSeen: () => void;
  removeReviewed: (paths: string[]) => void;
}

export const useConfigScanJob = create<ConfigScanJobState>((set, get) => ({
  status: "idle",
  visible: false,
  instanceId: null,
  instanceName: "",
  jobId: null,
  processed: 0,
  currentFile: "",
  tree: null,
  unused: [],
  needsModScan: false,
  reviewPending: false,
  error: null,
  cancelRequested: false,
  minimized: false,
  dismiss: () => { if (get().status !== "running") set({ visible: false }); },
  cancel: () => {
    const job = get();
    if (job.status !== "running" || job.cancelRequested || !job.jobId) return;
    set({ cancelRequested: true });
    void api.configs.cancelScan(job.jobId);
  },
  toggleMinimized: () => set((job) => ({ minimized: !job.minimized })),
  markReviewSeen: () => set({ reviewPending: false }),
  removeReviewed: (paths) => set((job) => ({ unused: job.unused.filter((item) => !paths.includes(item.path)) })),
}));

function runConfigScanJob(instanceId: string, instanceName: string): boolean {
  if (useConfigScanJob.getState().status === "running") return false;
  const jobId = crypto.randomUUID();
  useConfigScanJob.setState({ status: "running", visible: true, instanceId, instanceName, jobId, processed: 0, currentFile: "", tree: null, unused: [], needsModScan: false, reviewPending: false, error: null, cancelRequested: false, minimized: false });

  void (async () => {
    let unlisten: (() => void) | undefined;
    try {
      unlisten = await listen<{ jobId: string; processed: number; currentFile: string }>("modly:config-scan-progress", ({ payload }) => {
        if (payload.jobId !== jobId) return;
        useConfigScanJob.setState({ processed: payload.processed, currentFile: payload.currentFile });
        if (useConfigScanJob.getState().cancelRequested) void api.configs.cancelScan(jobId);
      });
      if (useConfigScanJob.getState().cancelRequested) void api.configs.cancelScan(jobId);
      const { tree, unused, needsModScan } = await api.configs.scanTreeJob(instanceId, jobId);
      useConfigScanJob.setState({ status: "success", tree, unused, needsModScan, reviewPending: unused.length > 0, currentFile: "" });
    } catch (cause) {
      const message = String(cause);
      useConfigScanJob.setState({ status: message.includes("Scan canceled") ? "cancelled" : "error", error: message, currentFile: "" });
    } finally {
      unlisten?.();
      useConfigScanJob.setState({ jobId: null });
    }
  })();
  return true;
}

export function startConfigScanJob(instanceId: string, instanceName: string): boolean {
  return routeWorker({ key: `config-scan:${instanceId}`, label: `Scan configs · ${instanceName}`, resources: workerResources("config", instanceId), store: useConfigScanJob, start: () => runConfigScanJob(instanceId, instanceName) });
}
