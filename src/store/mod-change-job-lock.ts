import { create } from "zustand";
import { acquireDirectWorker, notifyWorkerSchedule, releaseDirectWorker, workerResources } from "@/store/worker-scheduler";

type ModChangeJob = "deletion" | "update" | "single" | "scan" | "audit" | "relationships" | "check" | "instance-load";

export const useModChangeJobLock = create<{ activeJob: ModChangeJob | null; currentMod: string }>(() => ({
  activeJob: null,
  currentMod: "",
}));

export function acquireModChangeJob(kind: ModChangeJob, currentMod = "", instanceId?: string): boolean {
  if (useModChangeJobLock.getState().activeJob) return false;
  if (kind === "single" && (!instanceId || !acquireDirectWorker("single-mod-change", workerResources("mod", instanceId)))) return false;
  useModChangeJobLock.setState({ activeJob: kind, currentMod });
  return true;
}

export function releaseModChangeJob(kind: ModChangeJob) {
  if (useModChangeJobLock.getState().activeJob === kind) {
    useModChangeJobLock.setState({ activeJob: null, currentMod: "" });
    if (kind === "single") releaseDirectWorker("single-mod-change");
    notifyWorkerSchedule();
  }
}
