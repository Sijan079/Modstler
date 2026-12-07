import type { QueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import { api } from "@/lib/api";
import type { Instance } from "@/lib/types";
import { routeWorker, workerResources } from "@/store/worker-scheduler";

type JobStatus = "idle" | "running" | "success" | "error";

interface PackProfileJobState {
  status: JobStatus;
  visible: boolean;
  minimized: boolean;
  instanceName: string;
  error: string | null;
  dismiss: () => void;
  toggleMinimized: () => void;
}

export const usePackProfileJob = create<PackProfileJobState>((set, get) => ({
  status: "idle",
  visible: false,
  minimized: false,
  instanceName: "",
  error: null,
  dismiss: () => { if (get().status !== "running") set({ visible: false }); },
  toggleMinimized: () => set((job) => ({ minimized: !job.minimized })),
}));

function runPackProfileJob(instance: Instance, targetId: string | null, queryClient: QueryClient): boolean {
  if (usePackProfileJob.getState().status === "running") return false;
  usePackProfileJob.setState({ status: "running", visible: true, minimized: false, instanceName: instance.name, error: null });

  void (async () => {
    try {
      const id = targetId ?? (await api.scout.createInstanceTarget(instance.id)).id;
      const profile = await api.scout.generateProfile(id);
      queryClient.setQueryData(["scout-profile", profile.targetId], profile);
      queryClient.removeQueries({ queryKey: ["scout-recommendations", profile.targetId] });
      void queryClient.invalidateQueries({ queryKey: ["scout-analysis", profile.targetId] });
      void queryClient.invalidateQueries({ queryKey: ["scout-targets"] });
      usePackProfileJob.setState({ status: "success" });
    } catch (error) {
      usePackProfileJob.setState({ status: "error", error: String(error) });
    } finally {
      void queryClient.invalidateQueries({ queryKey: ["logs"] });
    }
  })();
  return true;
}

/** Generates the instance's pack profile with Gemini in the background; the result is saved to the profile when it finishes. */
export function startPackProfileJob(instance: Instance, targetId: string | null, queryClient: QueryClient): boolean {
  return routeWorker({
    key: `pack-profile:${instance.id}`,
    label: `Generate profile · ${instance.name}`,
    resources: workerResources("mod", instance.id),
    store: usePackProfileJob,
    start: () => runPackProfileJob(instance, targetId, queryClient),
  });
}
