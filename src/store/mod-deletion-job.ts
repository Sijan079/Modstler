import { create } from "zustand";
import { listen } from "@tauri-apps/api/event";
import type { QueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { acquireModChangeJob, releaseModChangeJob } from "@/store/mod-change-job-lock";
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
  batchId: string | null;
  dismiss: () => void;
  cancel: () => void;
}

export const useModDeletionJob = create<DeletionJobState>((set, get) => ({
  status: "idle",
  visible: false,
  total: 0,
  completed: 0,
  currentMod: "",
  error: null,
  cancelRequested: false,
  batchId: null,
  dismiss: () => {
    if (get().status !== "running") set({ visible: false });
  },
  cancel: () => {
    if (get().status === "running") {
      set({ cancelRequested: true });
      if (get().batchId) void api.changes.cancelBulkRemovals(get().batchId!);
    }
  },
}));

export function startModDeletionJob(
  mods: Array<{ request: ChangeRequest; name: string }>,
  reviewedFingerprint: string,
  queryClient: QueryClient
): boolean {
  if (mods.length === 0 || !acquireModChangeJob("deletion")) return false;
  const batchId = crypto.randomUUID();
  useModDeletionJob.setState({ status: "running", visible: true, total: mods.length, completed: 0, currentMod: mods[0].name, error: null, cancelRequested: false, batchId });

  void (async () => {
    let unlisten: (() => void) | undefined;
    try {
      unlisten = await listen<{ batchId: string; completed: number; currentMod: string }>("modly:bulk-remove-progress", ({ payload }) => {
        if (payload.batchId === batchId) useModDeletionJob.setState({ completed: payload.completed, currentMod: payload.currentMod });
      });
      if (useModDeletionJob.getState().cancelRequested) void api.changes.cancelBulkRemovals(batchId);
      const [completed, cancelled] = await api.changes.applyBulkRemovals(batchId, mods.map((mod) => mod.request), reviewedFingerprint);
      useModDeletionJob.setState({ completed });
      useModDeletionJob.setState({ status: cancelled ? "cancelled" : "success", currentMod: "" });
    } catch (error) {
      useModDeletionJob.setState({ status: "error", error: String(error) });
    } finally {
      unlisten?.();
      useModDeletionJob.setState({ batchId: null });
      releaseModChangeJob("deletion");
      await queryClient.invalidateQueries();
    }
  })();
  return true;
}
