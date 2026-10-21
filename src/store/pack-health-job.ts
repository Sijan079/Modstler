import type { QueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import { api } from "@/lib/api";
import { analyzePackHealth } from "@/lib/pack-health";
import type { Instance } from "@/lib/types";
import { createWorkerPauseGate } from "@/store/worker-pause";
import { routeWorker, workerResources } from "@/store/worker-scheduler";

type HealthJobStatus = "idle" | "running" | "success" | "error" | "cancelled";

interface HealthJobState {
  status: HealthJobStatus;
  visible: boolean;
  instanceId: string | null;
  instanceName: string;
  completed: number;
  total: number;
  currentTask: string;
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

export const usePackHealthJob = create<HealthJobState>((set, get) => ({
  status: "idle",
  visible: false,
  instanceId: null,
  instanceName: "",
  completed: 0,
  total: 4,
  currentTask: "",
  error: null,
  cancelRequested: false,
  pauseRequested: false,
  paused: false,
  minimized: false,
  dismiss: () => { if (get().status !== "running") set({ visible: false }); },
  cancel: () => { if (get().status === "running" && get().currentTask !== "Saving health check") { set({ cancelRequested: true, pauseRequested: false, paused: false }); pauseGate.resume(); } },
  pause: () => { if (get().status === "running" && get().currentTask !== "Saving health check" && !get().cancelRequested) set({ pauseRequested: true }); },
  resume: () => { set({ pauseRequested: false, paused: false }); pauseGate.resume(); },
  toggleMinimized: () => set((job) => ({ minimized: !job.minimized })),
}));

function runPackHealthJob(instance: Instance, queryClient: QueryClient): boolean {
  if (usePackHealthJob.getState().status === "running") return false;
  usePackHealthJob.setState({ status: "running", visible: true, instanceId: instance.id, instanceName: instance.name, completed: 0, total: 4, currentTask: "Reading mod JARs", error: null, cancelRequested: false, pauseRequested: false, paused: false, minimized: false });

  void (async () => {
    try {
      const truth = await api.mods.truth(instance.id);
      await pauseGate.wait(() => usePackHealthJob.getState().pauseRequested, (paused) => usePackHealthJob.setState({ paused }));
      if (usePackHealthJob.getState().cancelRequested) return;
      usePackHealthJob.setState({ completed: 1, currentTask: "Checking JAR integrity" });
      const archiveIssues = await api.mods.healthIntegrity(instance.id);
      await pauseGate.wait(() => usePackHealthJob.getState().pauseRequested, (paused) => usePackHealthJob.setState({ paused }));
      if (usePackHealthJob.getState().cancelRequested) return;
      usePackHealthJob.setState({ completed: 2, currentTask: "Reading saved update check" });
      const updates = await api.updates.latest(instance.id);
      await pauseGate.wait(() => usePackHealthJob.getState().pauseRequested, (paused) => usePackHealthJob.setState({ paused }));
      if (usePackHealthJob.getState().cancelRequested) return;
      const result = analyzePackHealth(truth, instance, updates, archiveIssues);
      usePackHealthJob.setState({ completed: 3, currentTask: "Saving health check" });
      const saved = await api.mods.healthSave(instance.id, result);
      if (usePackHealthJob.getState().cancelRequested) return;
      queryClient.setQueryData(["pack-health-saved", instance.id], saved);
      queryClient.setQueryData(["pack-health", instance.id, instance.loader, instance.mcVersion], result);
      usePackHealthJob.setState({ status: "success", completed: 4, currentTask: "" });
    } catch (cause) {
      if (!usePackHealthJob.getState().cancelRequested) usePackHealthJob.setState({ status: "error", error: String(cause), currentTask: "" });
    } finally {
      if (usePackHealthJob.getState().cancelRequested) usePackHealthJob.setState({ status: "cancelled", currentTask: "" });
    }
  })();
  return true;
}

export function startPackHealthJob(instance: Instance, queryClient: QueryClient): boolean {
  return routeWorker({ key: `pack-health:${instance.id}`, label: `Check pack health · ${instance.name}`, resources: workerResources("health", instance.id), store: usePackHealthJob, start: () => runPackHealthJob(instance, queryClient) });
}
