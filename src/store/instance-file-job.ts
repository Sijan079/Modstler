import { listen } from "@tauri-apps/api/event";
import type { QueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import { api } from "@/lib/api";
import type { Instance } from "@/lib/types";
import { useAppStore } from "@/store/app";
import { routeWorker, workerResources } from "@/store/worker-scheduler";

type JobKind = "duplicate" | "delete";
type JobStatus = "idle" | "running" | "success" | "error";

interface InstanceFileJobState {
  kind: JobKind;
  status: JobStatus;
  visible: boolean;
  minimized: boolean;
  instanceName: string;
  currentTask: string;
  processed: number;
  total: number;
  error: string | null;
  dismiss: () => void;
  toggleMinimized: () => void;
}

export const useInstanceFileJob = create<InstanceFileJobState>((set, get) => ({
  kind: "duplicate",
  status: "idle",
  visible: false,
  minimized: false,
  instanceName: "",
  currentTask: "",
  processed: 0,
  total: 0,
  error: null,
  dismiss: () => { if (get().status !== "running") set({ visible: false }); },
  toggleMinimized: () => set((job) => ({ minimized: !job.minimized })),
}));

function runDuplicateInstanceJob(instance: Instance, queryClient: QueryClient): boolean {
  if (useInstanceFileJob.getState().status === "running") return false;
  const jobId = crypto.randomUUID();
  useInstanceFileJob.setState({ kind: "duplicate", status: "running", visible: true, minimized: false, instanceName: instance.name, currentTask: "Preparing files", processed: 0, total: 0, error: null });

  void (async () => {
    let unlisten: (() => void) | undefined;
    try {
      unlisten = await listen<{ jobId: string; processed: number; total: number; currentFile: string }>("modly:instance-file-progress", ({ payload }) => {
        if (payload.jobId === jobId && useInstanceFileJob.getState().status === "running") {
          useInstanceFileJob.setState({ processed: payload.processed, total: payload.total, currentTask: payload.currentFile ? `Copying ${payload.currentFile}` : "Copying instance files" });
        }
      });
      for (let number = 1; number <= 100; number++) {
        const suffix = number === 1 ? "" : ` ${number}`;
        const name = `${instance.name} (Copy${suffix})`;
        const directory = `${instance.gameDir}_copy${number === 1 ? "" : `_${number}`}`;
        try {
          await api.instances.duplicate(instance.id, name, directory, jobId);
          await queryClient.invalidateQueries({ queryKey: ["instances"] });
          await queryClient.invalidateQueries({ queryKey: ["logs"] });
          useInstanceFileJob.setState({ status: "success", currentTask: name });
          return;
        } catch (error) {
          if (number < 100 && String(error).includes("Target instance directory already exists")) continue;
          throw error;
        }
      }
    } catch (error) {
      useInstanceFileJob.setState({ status: "error", error: String(error) });
    } finally {
      unlisten?.();
    }
  })();
  return true;
}

function runDeleteInstanceJob(instance: Instance, deleteFiles: boolean, queryClient: QueryClient): boolean {
  if (useInstanceFileJob.getState().status === "running") return false;
  const jobId = crypto.randomUUID();
  useInstanceFileJob.setState({ kind: "delete", status: "running", visible: true, minimized: false, instanceName: instance.name, currentTask: deleteFiles ? "Preparing files" : "Removing instance", processed: 0, total: 0, error: null });

  void (async () => {
    let unlisten: (() => void) | undefined;
    try {
      unlisten = await listen<{ jobId: string; processed: number; total: number; currentFile: string }>("modly:instance-file-progress", ({ payload }) => {
        if (payload.jobId === jobId && useInstanceFileJob.getState().status === "running") {
          useInstanceFileJob.setState({ processed: payload.processed, total: payload.total, currentTask: payload.currentFile ? `Deleting ${payload.currentFile}` : deleteFiles ? "Deleting instance files" : "Removing instance" });
        }
      });
      await api.instances.delete(instance.id, deleteFiles, jobId);
      if (useAppStore.getState().selectedInstanceId === instance.id) useAppStore.getState().setSelectedInstance(null);
      await queryClient.invalidateQueries({ queryKey: ["instances"] });
      await queryClient.invalidateQueries({ queryKey: ["logs"] });
      useInstanceFileJob.setState({ status: "success", currentTask: "Complete" });
    } catch (error) {
      useInstanceFileJob.setState({ status: "error", error: String(error) });
    } finally {
      unlisten?.();
    }
  })();
  return true;
}

export function startDuplicateInstanceJob(instance: Instance, queryClient: QueryClient): boolean {
  return routeWorker({ key: `instance-duplicate:${instance.id}`, label: `Duplicate instance · ${instance.name}`, resources: workerResources("instance-files", instance.id), store: useInstanceFileJob, start: () => runDuplicateInstanceJob(instance, queryClient) });
}

export function startDeleteInstanceJob(instance: Instance, deleteFiles: boolean, queryClient: QueryClient): boolean {
  return routeWorker({ key: `instance-delete:${instance.id}`, label: `Delete instance · ${instance.name}`, resources: workerResources("instance-files", instance.id), store: useInstanceFileJob, start: () => runDeleteInstanceJob(instance, deleteFiles, queryClient) });
}
