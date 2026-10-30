import { listen } from "@tauri-apps/api/event";
import type { QueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import { api } from "@/lib/api";
import type { Instance, Recommendation } from "@/lib/types";
import { useModChangeJobLock } from "@/store/mod-change-job-lock";
import { routeWorker, workerResources } from "@/store/worker-scheduler";

type JobStatus = "idle" | "running" | "success" | "error" | "cancelled";

interface RecommendModsJobState {
  status: JobStatus;
  visible: boolean;
  jobId: string | null;
  targetId: string | null;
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

export const useRecommendModsJob = create<RecommendModsJobState>((set, get) => ({
  status: "idle",
  visible: false,
  jobId: null,
  targetId: null,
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
  cancel: () => {
    const job = get();
    if (job.status !== "running" || job.cancelRequested || job.currentTask === "Saving recommendations") return;
    set({ cancelRequested: true, pauseRequested: false, paused: false });
    if (job.jobId) void api.scout.cancelRecommendations(job.jobId).catch(() => {});
  },
  pause: () => {
    const job = get();
    if (job.status !== "running" || job.cancelRequested || job.currentTask === "Saving recommendations") return;
    set({ pauseRequested: true });
    if (job.jobId) void api.scout.pauseRecommendations(job.jobId).catch(() => set({ pauseRequested: false }));
  },
  resume: () => {
    const job = get();
    if (!job.jobId) return;
    set({ pauseRequested: false, paused: false });
    void api.scout.resumeRecommendations(job.jobId).catch(() => {});
  },
  toggleMinimized: () => set((job) => ({ minimized: !job.minimized })),
}));

function runRecommendModsJob(targetId: string, instance: Instance, previousRecommendations: Recommendation[], queryClient: QueryClient): boolean {
  if (useRecommendModsJob.getState().status === "running") return false;
  const jobId = crypto.randomUUID();
  useRecommendModsJob.setState({
    status: "running", visible: true, jobId, targetId, instanceId: instance.id, instanceName: instance.name,
    completed: 0, total: 4, currentTask: "Preparing recommendation scan", error: null,
    cancelRequested: false, pauseRequested: false, paused: false, minimized: false,
  });

  void (async () => {
    let unlistenProgress: (() => void) | undefined;
    let unlistenPaused: (() => void) | undefined;
    try {
      unlistenProgress = await listen<{ jobId: string; completed: number; total: number; currentTask: string }>("modly:recommend-mods-progress", ({ payload }) => {
        if (payload.jobId === jobId) useRecommendModsJob.setState({ completed: payload.completed, total: payload.total, currentTask: payload.currentTask });
      });
      unlistenPaused = await listen<{ jobId: string }>("modly:recommend-mods-paused", ({ payload }) => {
        if (payload.jobId === jobId && useRecommendModsJob.getState().pauseRequested) useRecommendModsJob.setState({ paused: true });
      });
      const result = await api.scout.discoverCandidates(targetId, jobId, previousRecommendations);
      queryClient.setQueryData(["scout-recommendations", targetId], result);
      void queryClient.invalidateQueries({ queryKey: ["scout-analysis", targetId] });
      void queryClient.invalidateQueries({ queryKey: ["scout-truth"] });
      void queryClient.invalidateQueries({ queryKey: ["mods", instance.id] });
      useRecommendModsJob.setState({ status: "success", completed: 4, currentTask: "" });
    } catch (cause) {
      const message = String(cause);
      useRecommendModsJob.setState({
        status: useRecommendModsJob.getState().cancelRequested && message.includes("Recommendations stopped") ? "cancelled" : "error",
        error: message, currentTask: "",
      });
    } finally {
      void queryClient.invalidateQueries({ queryKey: ["scout-decisions", targetId] });
      unlistenProgress?.();
      unlistenPaused?.();
      if (useRecommendModsJob.getState().jobId === jobId) useRecommendModsJob.setState({ jobId: null });
    }
  })();
  return true;
}

export function startRecommendModsJob(targetId: string, instance: Instance, previousRecommendations: Recommendation[], queryClient: QueryClient): boolean {
  return routeWorker({
    key: `recommend-mods:${targetId}`,
    label: `Recommend mods · ${instance.name}`,
    resources: workerResources("mod", instance.id),
    canStart: () => !useModChangeJobLock.getState().activeJob,
    store: useRecommendModsJob,
    start: () => runRecommendModsJob(targetId, instance, previousRecommendations, queryClient),
  });
}
