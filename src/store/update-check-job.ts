import type { QueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import { api } from "@/lib/api";
import type { SavedUpdateCheck, UpdateRow, UpdateTarget } from "@/lib/types";
import { acquireModChangeJob, releaseModChangeJob } from "@/store/mod-change-job-lock";
import { useModUpdateJob } from "@/store/mod-update-job";

type CheckStatus = "idle" | "running" | "success" | "error" | "cancelled";
type CheckPhase = "checking" | "saving";

interface UpdateCheckJobState {
  status: CheckStatus;
  visible: boolean;
  instanceId: string | null;
  instanceName: string;
  phase: CheckPhase;
  processed: number;
  total: number;
  currentMod: string;
  saved: SavedUpdateCheck | null;
  error: string | null;
  cancelRequested: boolean;
  minimized: boolean;
  dismiss: () => void;
  cancel: () => void;
  toggleMinimized: () => void;
}

export const useUpdateCheckJob = create<UpdateCheckJobState>((set, get) => ({
  status: "idle",
  visible: false,
  instanceId: null,
  instanceName: "",
  phase: "checking",
  processed: 0,
  total: 0,
  currentMod: "",
  saved: null,
  error: null,
  cancelRequested: false,
  minimized: false,
  dismiss: () => { if (get().status !== "running") set({ visible: false }); },
  cancel: () => { if (get().status === "running" && get().phase === "checking") set({ cancelRequested: true }); },
  toggleMinimized: () => set((job) => ({ minimized: !job.minimized })),
}));

export function startUpdateCheckJob(instanceId: string, instanceName: string, queryClient: QueryClient): boolean {
  if (!acquireModChangeJob("check")) return false;
  useUpdateCheckJob.setState({ status: "running", visible: true, instanceId, instanceName, phase: "checking", processed: 0, total: 0, currentMod: "", saved: null, error: null, cancelRequested: false, minimized: false });

  void (async () => {
    try {
      const targets = await api.updates.listTargets(instanceId);
      useUpdateCheckJob.setState({ total: targets.length });
      const rows: UpdateRow[] = [];
      for (const [index, target] of targets.entries()) {
        if (useUpdateCheckJob.getState().cancelRequested) break;
        useUpdateCheckJob.setState({ currentMod: target.fileName });
        try {
          rows.push(await api.updates.checkTarget({ instanceId, itemId: target.itemId }));
        } catch (error) {
          rows.push(buildErrorRow(target, error));
        }
        useUpdateCheckJob.setState({ processed: index + 1 });
      }
      if (useUpdateCheckJob.getState().cancelRequested) {
        useUpdateCheckJob.setState({ status: "cancelled", currentMod: "" });
        return;
      }
      useUpdateCheckJob.setState({ phase: "saving", currentMod: "Saving results" });
      const saved = await api.updates.saveCheck(instanceId, rows);
      useModUpdateJob.setState({ updatedRows: [] });
      const failed = saved.rows.filter((row) => row.status === "error").length;
      useUpdateCheckJob.setState({ status: failed ? "error" : "success", saved, error: failed ? `${failed} mod check${failed === 1 ? "" : "s"} failed. Review the results in Updates.` : null, currentMod: "" });
      void queryClient.invalidateQueries({ queryKey: ["logs"] });
    } catch (error) {
      useUpdateCheckJob.setState({ status: "error", error: error instanceof Error ? error.message : String(error), currentMod: "" });
    } finally {
      releaseModChangeJob("check");
    }
  })();
  return true;
}

function buildErrorRow(target: UpdateTarget, error: unknown): UpdateRow {
  return {
    itemId: target.itemId,
    itemType: target.itemType,
    fileName: target.fileName,
    filePath: "",
    currentVersion: null,
    latestVersion: null,
    latestVersionId: null,
    source: "Unknown",
    projectId: null,
    projectUrl: null,
    releaseDate: null,
    status: "error",
    matchConfidence: "unknown",
    confirmed: false,
    candidates: [],
    latestFile: null,
    changelog: null,
    message: error instanceof Error ? error.message : String(error),
  };
}
