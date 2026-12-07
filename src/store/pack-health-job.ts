import type { QueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import { api } from "@/lib/api";
import { analyzePackHealth, type CrashEvidence } from "@/lib/pack-health";
import { snapshotMods } from "@/lib/pack-history";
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
  total: 5,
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

/**
 * The newest crash report, and whether the pack changed after it. A report is analyzed once; later
 * checks reuse that analysis, whose fingerprint stops matching as soon as a mod file or its enabled
 * state changes. A report older than the latest install or change also counts as before the change.
 */
export async function readCrashEvidence(instanceId: string): Promise<CrashEvidence | null> {
  try {
    const report = await api.crash.latestReport(instanceId);
    if (!report) return null;
    const known = await api.crash.latest(instanceId).catch(() => null);
    const analysis = known?.sourcePath === report.path ? known : await api.crash.analyze(instanceId, report.path);
    const crashedAt = Date.parse(report.modifiedAt);
    const [current, backups, mods] = await Promise.all([
      api.crash.validate(instanceId, analysis.fingerprint).catch(() => true),
      api.changes.backups(instanceId).catch(() => []),
      api.mods.list(instanceId).catch(() => []),
    ]);
    const changedAfter = [...backups.map((backup) => backup.createdAt), ...mods.map((mod) => mod.installedAt)].some((value) => Date.parse(value) > crashedAt);
    return { analysis, reportPath: report.path, crashedAt: report.modifiedAt, changedSince: !current || changedAfter };
  } catch {
    // A crash report that cannot be read must not stop the rest of the health check.
    return null;
  }
}

function runPackHealthJob(instance: Instance, queryClient: QueryClient): boolean {
  if (usePackHealthJob.getState().status === "running") return false;
  usePackHealthJob.setState({ status: "running", visible: true, instanceId: instance.id, instanceName: instance.name, completed: 0, total: 5, currentTask: "Reading mod JARs", error: null, cancelRequested: false, pauseRequested: false, paused: false, minimized: false });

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
      usePackHealthJob.setState({ completed: 3, currentTask: "Checking crash reports" });
      const crash = await readCrashEvidence(instance.id);
      await pauseGate.wait(() => usePackHealthJob.getState().pauseRequested, (paused) => usePackHealthJob.setState({ paused }));
      if (usePackHealthJob.getState().cancelRequested) return;
      const result = analyzePackHealth(truth, instance, updates, archiveIssues, crash);
      usePackHealthJob.setState({ completed: 4, currentTask: "Saving health check" });
      const saved = await api.mods.healthSave(instance.id, result);
      if (usePackHealthJob.getState().cancelRequested) return;
      queryClient.setQueryData(["pack-health-saved", instance.id], saved);
      queryClient.setQueryData(["pack-health", instance.id, instance.loader, instance.mcVersion], result);
      // No errors: remember this as the last state that worked.
      if (!result.findings.some((finding) => finding.severity === "error")) {
        const healthy = await api.mods.saveHealthyState(instance.id, snapshotMods(truth)).catch(() => null);
        if (healthy) queryClient.setQueryData(["healthy-state", instance.id], healthy);
      }
      usePackHealthJob.setState({ status: "success", completed: 5, currentTask: "" });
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
