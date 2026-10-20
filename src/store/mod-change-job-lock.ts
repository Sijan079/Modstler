import { create } from "zustand";

type ModChangeJob = "deletion" | "update" | "single" | "scan" | "audit" | "relationships" | "check" | "instance-load";

export const useModChangeJobLock = create<{ activeJob: ModChangeJob | null; currentMod: string }>(() => ({
  activeJob: null,
  currentMod: "",
}));

export function acquireModChangeJob(kind: ModChangeJob, currentMod = ""): boolean {
  if (useModChangeJobLock.getState().activeJob) return false;
  useModChangeJobLock.setState({ activeJob: kind, currentMod });
  return true;
}

export function releaseModChangeJob(kind: ModChangeJob) {
  if (useModChangeJobLock.getState().activeJob === kind) {
    useModChangeJobLock.setState({ activeJob: null, currentMod: "" });
  }
}
