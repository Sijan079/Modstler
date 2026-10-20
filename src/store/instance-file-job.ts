import type { QueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import { api } from "@/lib/api";
import type { Instance } from "@/lib/types";
import { useAppStore } from "@/store/app";

type JobKind = "duplicate" | "delete";
type JobStatus = "idle" | "running" | "success" | "error";

interface InstanceFileJobState {
  kind: JobKind;
  status: JobStatus;
  visible: boolean;
  minimized: boolean;
  instanceName: string;
  currentTask: string;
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
  error: null,
  dismiss: () => { if (get().status !== "running") set({ visible: false }); },
  toggleMinimized: () => set((job) => ({ minimized: !job.minimized })),
}));

export function startDuplicateInstanceJob(instance: Instance, queryClient: QueryClient): boolean {
  if (useInstanceFileJob.getState().status === "running") return false;
  useInstanceFileJob.setState({ kind: "duplicate", status: "running", visible: true, minimized: false, instanceName: instance.name, currentTask: "Copying instance files", error: null });

  void (async () => {
    try {
      for (let number = 1; number <= 100; number++) {
        const suffix = number === 1 ? "" : ` ${number}`;
        const name = `${instance.name} (Copy${suffix})`;
        const directory = `${instance.gameDir}_copy${number === 1 ? "" : `_${number}`}`;
        try {
          await api.instances.duplicate(instance.id, name, directory);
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
    }
  })();
  return true;
}

export function startDeleteInstanceJob(instance: Instance, deleteFiles: boolean, queryClient: QueryClient): boolean {
  if (useInstanceFileJob.getState().status === "running") return false;
  useInstanceFileJob.setState({ kind: "delete", status: "running", visible: true, minimized: false, instanceName: instance.name, currentTask: deleteFiles ? "Deleting instance files" : "Removing instance", error: null });

  void (async () => {
    try {
      await api.instances.delete(instance.id, deleteFiles);
      if (useAppStore.getState().selectedInstanceId === instance.id) useAppStore.getState().setSelectedInstance(null);
      await queryClient.invalidateQueries({ queryKey: ["instances"] });
      await queryClient.invalidateQueries({ queryKey: ["logs"] });
      useInstanceFileJob.setState({ status: "success", currentTask: "Complete" });
    } catch (error) {
      useInstanceFileJob.setState({ status: "error", error: String(error) });
    }
  })();
  return true;
}
