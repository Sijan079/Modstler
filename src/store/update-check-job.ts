import type { QueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import { api } from "@/lib/api";
import type { SavedUpdateCheck, UpdateRow, UpdateTarget } from "@/lib/types";
import { acquireModChangeJob, releaseModChangeJob, useModChangeJobLock } from "@/store/mod-change-job-lock";
import { routeWorker, workerResources } from "@/store/worker-scheduler";
import { useModUpdateJob } from "@/store/mod-update-job";
import { createWorkerPauseGate } from "@/store/worker-pause";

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
  pauseRequested: boolean;
  paused: boolean;
  minimized: boolean;
  dismiss: () => void;
  cancel: () => void;
  pause: () => void;
  resume: () => void;
  toggleMinimized: () => void;
}

const pauseGate = createWorkerPauseGate();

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
  pauseRequested: false,
  paused: false,
  minimized: false,
  dismiss: () => { if (get().status !== "running") set({ visible: false }); },
  cancel: () => { if (get().status === "running" && get().phase === "checking") { set({ cancelRequested: true, pauseRequested: false, paused: false }); pauseGate.resume(); } },
  pause: () => { if (get().status === "running" && get().phase === "checking" && !get().cancelRequested) set({ pauseRequested: true }); },
  resume: () => { set({ pauseRequested: false, paused: false }); pauseGate.resume(); },
  toggleMinimized: () => set((job) => ({ minimized: !job.minimized })),
}));

function runUpdateCheckJob(instanceId: string, instanceName: string, queryClient: QueryClient): boolean {
  if (!acquireModChangeJob("check")) return false;
  useUpdateCheckJob.setState({ status: "running", visible: true, instanceId, instanceName, phase: "checking", processed: 0, total: 0, currentMod: "", saved: null, error: null, cancelRequested: false, pauseRequested: false, paused: false, minimized: false });

  void (async () => {
    try {
      const targets = await api.updates.listTargets(instanceId);
      useUpdateCheckJob.setState({ total: targets.length });
      // A check that fails (offline, Modrinth down) keeps the mod's last good result instead of
      // wiping it to unknown.
      const previous = await api.updates.latest(instanceId).catch(() => null);
      const previousById = new Map((previous?.rows ?? []).map((row) => [row.itemId, row]));
      let failed = 0;
      const rows: UpdateRow[] = [];
      for (const [index, target] of targets.entries()) {
        await pauseGate.wait(() => useUpdateCheckJob.getState().pauseRequested, (paused) => useUpdateCheckJob.setState({ paused }));
        if (useUpdateCheckJob.getState().cancelRequested) break;
        useUpdateCheckJob.setState({ currentMod: target.fileName });
        let row = await checkWithRetry(instanceId, target);
        if (row.status === "error") {
          failed += 1;
          const prior = previousById.get(target.itemId);
          if (prior && prior.status !== "error" && prior.fileName === target.fileName) {
            row = { ...prior, message: `Check failed (${row.message ?? "unknown error"}); showing the previous result.` };
          }
        }
        rows.push(row);
        useUpdateCheckJob.setState({ processed: index + 1 });
      }
      if (useUpdateCheckJob.getState().cancelRequested) {
        useUpdateCheckJob.setState({ status: "cancelled", currentMod: "" });
        return;
      }
      await pauseGate.wait(() => useUpdateCheckJob.getState().pauseRequested, (paused) => useUpdateCheckJob.setState({ paused }));
      if (useUpdateCheckJob.getState().cancelRequested) {
        useUpdateCheckJob.setState({ status: "cancelled", currentMod: "" });
        return;
      }
      useUpdateCheckJob.setState({ phase: "saving", currentMod: "Saving results" });
      const saved = await api.updates.saveCheck(instanceId, rows);
      useModUpdateJob.setState({ updatedRows: [] });
      useUpdateCheckJob.setState({ status: failed ? "error" : "success", saved, error: failed ? `${failed} mod check${failed === 1 ? "" : "s"} failed. Previous results were kept where available.` : null, currentMod: "" });
      void queryClient.invalidateQueries({ queryKey: ["pack-health", instanceId] });
      void queryClient.invalidateQueries({ queryKey: ["logs"] });
    } catch (error) {
      useUpdateCheckJob.setState({ status: "error", error: error instanceof Error ? error.message : String(error), currentMod: "" });
    } finally {
      releaseModChangeJob("check");
    }
  })();
  return true;
}

export function startUpdateCheckJob(instanceId: string, instanceName: string, queryClient: QueryClient): boolean {
  return routeWorker({
    key: `update-check:${instanceId}`,
    label: `Check updates · ${instanceName}`,
    resources: workerResources("mod", instanceId),
    canStart: () => !useModChangeJobLock.getState().activeJob,
    store: useUpdateCheckJob,
    start: () => runUpdateCheckJob(instanceId, instanceName, queryClient),
  });
}

/** Checks one mod, trying twice more after a failure (brief network or Modrinth outages). */
async function checkWithRetry(instanceId: string, target: UpdateTarget): Promise<UpdateRow> {
  let row: UpdateRow = buildErrorRow(target, "Not checked");
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt));
    try {
      row = await api.updates.checkTarget({ instanceId, itemId: target.itemId });
    } catch (error) {
      row = buildErrorRow(target, error);
    }
    if (row.status !== "error" || useUpdateCheckJob.getState().cancelRequested) break;
  }
  return row;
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
