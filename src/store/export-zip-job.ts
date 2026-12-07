import { listen } from "@tauri-apps/api/event";
import type { QueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import { api } from "@/lib/api";
import type { ExportInstanceZipInput, ExportModsZipInput, Instance } from "@/lib/types";
import { routeWorker, workerResources } from "@/store/worker-scheduler";

type ExportKind = "instance" | "mods" | "packs";
type JobStatus = "idle" | "running" | "success" | "error";

interface ExportZipJobState {
  kind: ExportKind;
  status: JobStatus;
  visible: boolean;
  minimized: boolean;
  instanceName: string;
  fileName: string;
  currentFile: string;
  processed: number;
  total: number;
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
  currentFile: "",
  processed: 0,
  total: 0,
  error: null,
  dismiss: () => { if (get().status !== "running") set({ visible: false }); },
  toggleMinimized: () => set((job) => ({ minimized: !job.minimized })),
}));

function runExportZipJob(kind: ExportKind, instance: Instance, outputPath: string, exportZip: (jobId: string) => Promise<void>, queryClient: QueryClient): boolean {
  if (useExportZipJob.getState().status === "running") return false;
  const jobId = crypto.randomUUID();
  useExportZipJob.setState({ kind, status: "running", visible: true, minimized: false, instanceName: instance.name, fileName: outputPath.split(/[\\/]/).pop() ?? outputPath, currentFile: "", processed: 0, total: 0, error: null });

  void (async () => {
    let unlisten: (() => void) | undefined;
    try {
      unlisten = await listen<{ jobId: string; processed: number; total: number; currentFile: string }>("modly:instance-file-progress", ({ payload }) => {
        if (payload.jobId === jobId && useExportZipJob.getState().status === "running") {
          useExportZipJob.setState({ processed: payload.processed, total: payload.total, currentFile: payload.currentFile });
        }
      });
      await exportZip(jobId);
      void queryClient.invalidateQueries({ queryKey: ["logs"] });
      useExportZipJob.setState({ status: "success" });
    } catch (error) {
      useExportZipJob.setState({ status: "error", error: String(error) });
    } finally {
      unlisten?.();
    }
  })();
  return true;
}

function startExportZipJob(kind: ExportKind, instance: Instance, outputPath: string, exportZip: (jobId: string) => Promise<void>, queryClient: QueryClient): boolean {
  return routeWorker({ key: `export:${instance.id}:${kind}:${outputPath}`, label: `Export ZIP · ${instance.name}`, resources: [...workerResources("export", instance.id), `output:${outputPath.toLowerCase()}`], store: useExportZipJob, start: () => runExportZipJob(kind, instance, outputPath, exportZip, queryClient) });
}

export function startInstanceExportZipJob(instance: Instance, input: ExportInstanceZipInput, queryClient: QueryClient): boolean {
  return startExportZipJob("instance", instance, input.outputPath, (jobId) => api.instances.exportZip(input, jobId), queryClient);
}

export function startModsExportZipJob(instance: Instance, input: ExportModsZipInput, queryClient: QueryClient): boolean {
  return startExportZipJob("mods", instance, input.outputPath, (jobId) => api.instances.exportModsZip(input, jobId), queryClient);
}

export function startPacksExportZipJob(instance: Instance, input: ExportInstanceZipInput, queryClient: QueryClient): boolean {
  return startExportZipJob("packs", instance, input.outputPath, (jobId) => api.instances.exportZip(input, jobId), queryClient);
}
