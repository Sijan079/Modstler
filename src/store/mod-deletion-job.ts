import { create } from "zustand";
import { listen } from "@tauri-apps/api/event";
import type { QueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { acquireModChangeJob, releaseModChangeJob, useModChangeJobLock } from "@/store/mod-change-job-lock";
import { routeWorker, workerResources } from "@/store/worker-scheduler";
import type { ChangeRequest } from "@/lib/types";

type JobStatus = "idle" | "running" | "success" | "error" | "cancelled";

interface DeletionJobState {
  status: JobStatus;
  visible: boolean;
  total: number;
  completed: number;
  currentMod: string;
  error: string | null;
  cancelRequested: boolean;
  pauseRequested: boolean;
  paused: boolean;
  batchId: string | null;
  dismiss: () => void;
  cancel: () => void;
  pause: () => void;
  resume: () => void;
}

export const useModDeletionJob = create<DeletionJobState>((set, get) => ({
  status: "idle",
  visible: false,
  total: 0,
  completed: 0,
  currentMod: "",
  error: null,
  cancelRequested: false,
  pauseRequested: false,
  paused: false,
  batchId: null,
  dismiss: () => {
    if (get().status !== "running") set({ visible: false });
  },
  cancel: () => {
    if (get().status === "running") {
      set({ cancelRequested: true, pauseRequested: false, paused: false });
      if (get().batchId) void api.changes.cancelBulkRemovals(get().batchId!);
    }
  },
  pause: () => {
    const job = get();
    if (job.status !== "running" || job.cancelRequested || !job.batchId) return;
    set({ pauseRequested: true });
    void api.changes.pauseBulkRemovals(job.batchId).catch(() => set({ pauseRequested: false }));
  },
  resume: () => {
    const job = get();
    if (!job.batchId) return;
    set({ pauseRequested: false, paused: false });
    void api.changes.resumeBulkRemovals(job.batchId).catch(() => {});
  },
}));

function runModDeletionJob(
  mods: Array<{ request: ChangeRequest; name: string }>,
  reviewedFingerprint: string,
  queryClient: QueryClient
): boolean {
  if (mods.length === 0 || !acquireModChangeJob("deletion")) return false;
  const batchId = crypto.randomUUID();
  useModDeletionJob.setState({ status: "running", visible: true, total: mods.length, completed: 0, currentMod: mods[0].name, error: null, cancelRequested: false, pauseRequested: false, paused: false, batchId });

  void (async () => {
    let unlisten: (() => void) | undefined;
    let unlistenPaused: (() => void) | undefined;
    try {
      unlisten = await listen<{ batchId: string; completed: number; currentMod: string }>("modly:bulk-remove-progress", ({ payload }) => {
        if (payload.batchId === batchId) useModDeletionJob.setState({ completed: payload.completed, currentMod: payload.currentMod });
      });
      unlistenPaused = await listen<{ batchId: string }>("modly:bulk-remove-paused", ({ payload }) => {
        if (payload.batchId === batchId && useModDeletionJob.getState().pauseRequested) useModDeletionJob.setState({ paused: true });
      });
      if (useModDeletionJob.getState().cancelRequested) void api.changes.cancelBulkRemovals(batchId);
      const [completed, cancelled] = await api.changes.applyBulkRemovals(batchId, mods.map((mod) => mod.request), reviewedFingerprint);
      useModDeletionJob.setState({ completed });
      useModDeletionJob.setState({ status: cancelled ? "cancelled" : "success", currentMod: "" });
    } catch (error) {
      useModDeletionJob.setState({ status: "error", error: String(error) });
    } finally {
      unlisten?.();
      unlistenPaused?.();
      useModDeletionJob.setState({ batchId: null });
      releaseModChangeJob("deletion");
      await queryClient.invalidateQueries();
    }
  })();
  return true;
}

export function startModDeletionJob(mods: Array<{ request: ChangeRequest; name: string }>, reviewedFingerprint: string, queryClient: QueryClient): boolean {
  if (mods.length === 0) return false;
  const instanceId = mods[0].request.instanceId;
  return routeWorker({
    key: `mod-delete:${instanceId}:${mods.map((mod) => mod.request.targetModId).join(",")}`,
    label: `Remove ${mods.length} mod${mods.length === 1 ? "" : "s"}`,
    resources: workerResources("mod", instanceId),
    canStart: () => !useModChangeJobLock.getState().activeJob,
    store: useModDeletionJob,
    start: () => runModDeletionJob(mods, reviewedFingerprint, queryClient),
  });
}
