import type { QueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import { api } from "@/lib/api";
import type { ExportInstanceZipInput, ExportModsZipInput, Instance } from "@/lib/types";

type ExportKind = "instance" | "mods";
type JobStatus = "idle" | "running" | "success" | "error";

interface ExportZipJobState {
  kind: ExportKind;
  status: JobStatus;
  visible: boolean;
  minimized: boolean;
  instanceName: string;
  fileName: string;
  error: string | null;
  dismiss: () => void;
  toggleMinimized: () => void;
}

export const useExportZipJob = create<ExportZipJobState>((set, get) => ({
  kind: "instance",
  status: "idle",
  visible: false,
  minimized: false,
  instanceName: "",
  fileName: "",
  error: null,
  dismiss: () => { if (get().status !== "running") set({ visible: false }); },
  toggleMinimized: () => set((job) => ({ minimized: !job.minimized })),
}));

function startExportZipJob(kind: ExportKind, instance: Instance, outputPath: string, exportZip: () => Promise<void>, queryClient: QueryClient): boolean {
  if (useExportZipJob.getState().status === "running") return false;
  useExportZipJob.setState({ kind, status: "running", visible: true, minimized: false, instanceName: instance.name, fileName: outputPath.split(/[\\/]/).pop() ?? outputPath, error: null });

  void (async () => {
    try {
      await exportZip();
      void queryClient.invalidateQueries({ queryKey: ["logs"] });
      useExportZipJob.setState({ status: "success" });
    } catch (error) {
      useExportZipJob.setState({ status: "error", error: String(error) });
    }
  })();
  return true;
}

export function startInstanceExportZipJob(instance: Instance, input: ExportInstanceZipInput, queryClient: QueryClient): boolean {
  return startExportZipJob("instance", instance, input.outputPath, () => api.instances.exportZip(input), queryClient);
}

export function startModsExportZipJob(instance: Instance, input: ExportModsZipInput, queryClient: QueryClient): boolean {
  return startExportZipJob("mods", instance, input.outputPath, () => api.instances.exportModsZip(input), queryClient);
}
