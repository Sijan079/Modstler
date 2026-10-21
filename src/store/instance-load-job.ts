import { listen } from "@tauri-apps/api/event";
import type { QueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import { api } from "@/lib/api";
import { getResolvedConfigPath } from "@/lib/instance-paths";
import type { Instance } from "@/lib/types";
import { startPackHealthJob } from "@/store/pack-health-job";
import { acquireModChangeJob, releaseModChangeJob, useModChangeJobLock } from "@/store/mod-change-job-lock";
import { routeWorker, workerResources } from "@/store/worker-scheduler";

type Status = "idle" | "running" | "success" | "error" | "cancelled";

interface InstanceLoadJobState {
  status: Status;
  visible: boolean;
  instanceName: string;
  jobId: string | null;
  waiting: boolean;
  completed: number;
  total: number;
  currentMod: string;
  modScanDone: boolean;
  error: string | null;
  cancelRequested: boolean;
  minimized: boolean;
  dismiss: () => void;
  cancel: () => void;
  toggleMinimized: () => void;
}

export const useInstanceLoadJob = create<InstanceLoadJobState>((set, get) => ({
  status: "idle",
  visible: false,
  instanceName: "",
  jobId: null,
  waiting: false,
  completed: 0,
  total: 5,
  currentMod: "",
  modScanDone: false,
  error: null,
  cancelRequested: false,
  minimized: false,
  dismiss: () => { if (get().status !== "running") set({ visible: false }); },
  cancel: () => {
    const job = get();
    if (job.status !== "running" || job.cancelRequested) return;
    set({ cancelRequested: true });
    if (job.waiting) stopWaiting?.();
    else if (job.jobId && !job.modScanDone) void api.mods.cancelScan(job.jobId).catch(() => undefined);
  },
  toggleMinimized: () => set((job) => ({ minimized: !job.minimized })),
}));

function runInstanceLoadJob(instance: Instance, auditAfterScan: boolean, queryClient: QueryClient): boolean {
  if (useInstanceLoadJob.getState().status === "running") return false;
  const jobId = crypto.randomUUID();
  useInstanceLoadJob.setState({ status: "running", visible: true, instanceName: instance.name, jobId, waiting: true, completed: 0, total: 5, currentMod: "", modScanDone: false, error: null, cancelRequested: false, minimized: false });

  void (async () => {
    let unlisten: (() => void) | undefined;
    let lockAcquired = false;
    let modsScanned = false;
    const track = <T>(promise: Promise<T>, modScan = false) => promise.finally(() => {
      useInstanceLoadJob.setState((job) => ({ completed: job.completed + 1, modScanDone: job.modScanDone || modScan, currentMod: modScan ? "" : job.currentMod }));
    });

    try {
      lockAcquired = await waitForModChangeSlot();
      if (!lockAcquired) {
        useInstanceLoadJob.setState({ status: "cancelled", waiting: false });
        return;
      }
      useInstanceLoadJob.setState({ waiting: false });
      unlisten = await listen<{ jobId: string; currentMod: string }>("modly:mod-scan-progress", ({ payload }) => {
        if (payload.jobId !== jobId) return;
        if (useInstanceLoadJob.getState().cancelRequested) void api.mods.cancelScan(jobId).catch(() => undefined);
        else useInstanceLoadJob.setState({ currentMod: payload.currentMod });
      });
      if (useInstanceLoadJob.getState().cancelRequested) {
        useInstanceLoadJob.setState({ status: "cancelled" });
        return;
      }

      const [mods, resourcePacks, shaderPacks, datapacks, configs] = await Promise.allSettled([
        track(api.mods.scan(instance.id, jobId), true),
        track(api.packs.scan(instance.id, "resourcePack")),
        track(api.packs.scan(instance.id, "shaderPack")),
        track(api.packs.scan(instance.id, "datapack")),
        track(api.configs.scanTree(getResolvedConfigPath(instance))),
      ]);
      modsScanned = mods.status === "fulfilled";
      const failures = [
        failure("Mods", mods),
        failure("Resource packs", resourcePacks),
        failure("Shader packs", shaderPacks),
        failure("Datapacks", datapacks),
        failure("Configs", configs),
      ].filter((message): message is string => message !== null);

      await Promise.allSettled([
        queryClient.invalidateQueries({ queryKey: ["instances"] }),
        queryClient.invalidateQueries({ queryKey: ["logs"] }),
        queryClient.invalidateQueries({ queryKey: ["mods", instance.id] }),
        ...(["resourcePack", "shaderPack", "datapack"] as const).map((kind) => queryClient.invalidateQueries({ queryKey: ["packs", instance.id, kind] })),
        queryClient.invalidateQueries({ queryKey: ["categories", instance.id] }),
      ]);

      if (useInstanceLoadJob.getState().cancelRequested) useInstanceLoadJob.setState({ status: "cancelled", currentMod: "" });
      else if (failures.length > 0) useInstanceLoadJob.setState({ status: "error", error: failures.join("\n"), currentMod: "" });
      else useInstanceLoadJob.setState({ status: "success", currentMod: "" });
    } catch (cause) {
      useInstanceLoadJob.setState({ status: useInstanceLoadJob.getState().cancelRequested ? "cancelled" : "error", error: String(cause), currentMod: "" });
    } finally {
      unlisten?.();
      useInstanceLoadJob.setState({ jobId: null, waiting: false });
      if (lockAcquired) releaseModChangeJob("instance-load");
      if (auditAfterScan && modsScanned && !useInstanceLoadJob.getState().cancelRequested) {
        startPackHealthJob(instance, queryClient);
      }
    }
  })();
  return true;
}

export function startInstanceLoadJob(instance: Instance, auditAfterScan: boolean, queryClient: QueryClient): boolean {
  return routeWorker({
    key: `instance-load:${instance.id}`,
    label: `Load instance · ${instance.name}`,
    resources: workerResources("mod", instance.id),
    canStart: () => !useModChangeJobLock.getState().activeJob,
    store: useInstanceLoadJob,
    start: () => runInstanceLoadJob(instance, auditAfterScan, queryClient),
  });
}

let stopWaiting: (() => void) | null = null;

function waitForModChangeSlot(): Promise<boolean> {
  if (acquireModChangeJob("instance-load")) return Promise.resolve(true);
  return new Promise((resolve) => {
    const unsubscribe = useModChangeJobLock.subscribe(() => {
      if (useInstanceLoadJob.getState().cancelRequested || !acquireModChangeJob("instance-load")) return;
      unsubscribe();
      stopWaiting = null;
      resolve(true);
    });
    stopWaiting = () => {
      unsubscribe();
      stopWaiting = null;
      resolve(false);
    };
    if (!useModChangeJobLock.getState().activeJob) {
      if (acquireModChangeJob("instance-load")) {
        unsubscribe();
        stopWaiting = null;
        resolve(true);
      }
    }
  });
}

function failure(label: string, result: PromiseSettledResult<unknown>): string | null {
  return result.status === "rejected" ? `${label}: ${String(result.reason)}` : null;
}
