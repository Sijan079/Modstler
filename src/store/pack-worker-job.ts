import type { QueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import { api } from "@/lib/api";
import { getResolvedPackPath } from "@/lib/instance-paths";
import type { Instance, PackType } from "@/lib/types";
import { createWorkerPauseGate } from "@/store/worker-pause";
import { routeWorker, workerResources } from "@/store/worker-scheduler";

type PackJobKind = "scan" | "copy" | "delete" | "enable" | "disable";
type PackJobStatus = "idle" | "running" | "success" | "error" | "cancelled";

interface PackWorkerJobState {
  kind: PackJobKind;
  status: PackJobStatus;
  visible: boolean;
  minimized: boolean;
  instanceName: string;
  currentTask: string;
  completed: number;
  total: number;
  error: string | null;
  cancelRequested: boolean;
  pauseRequested: boolean;
  paused: boolean;
  dismiss: () => void;
  cancel: () => void;
  pause: () => void;
  resume: () => void;
  toggleMinimized: () => void;
}

const pauseGate = createWorkerPauseGate();

export const usePackWorkerJob = create<PackWorkerJobState>((set, get) => ({
  kind: "scan",
  status: "idle",
  visible: false,
  minimized: false,
  instanceName: "",
  currentTask: "",
  completed: 0,
  total: 1,
  error: null,
  cancelRequested: false,
  pauseRequested: false,
  paused: false,
  dismiss: () => { if (get().status !== "running") set({ visible: false }); },
  cancel: () => { if (get().status === "running") { set({ cancelRequested: true, pauseRequested: false, paused: false }); pauseGate.resume(); } },
  pause: () => { if (get().status === "running" && !get().cancelRequested) set({ pauseRequested: true }); },
  resume: () => { set({ pauseRequested: false, paused: false }); pauseGate.resume(); },
  toggleMinimized: () => set((job) => ({ minimized: !job.minimized })),
}));

function begin(kind: PackJobKind, instanceName: string, currentTask: string, total: number): boolean {
  if (usePackWorkerJob.getState().status === "running") return false;
  usePackWorkerJob.setState({ kind, status: "running", visible: true, minimized: false, instanceName, currentTask, completed: 0, total, error: null, cancelRequested: false, pauseRequested: false, paused: false });
  return true;
}

function fail(error: unknown) {
  usePackWorkerJob.setState({ status: "error", error: String(error) });
}

function cancelled(): boolean {
  if (!usePackWorkerJob.getState().cancelRequested) return false;
  usePackWorkerJob.setState({ status: "cancelled", currentTask: "" });
  return true;
}

async function beforeNextPack() {
  await pauseGate.wait(() => usePackWorkerJob.getState().pauseRequested, (paused) => usePackWorkerJob.setState({ paused }));
  return cancelled();
}

type PackJobItem = { path: string; name: string };

async function refreshPacks(instance: Instance, type: PackType, queryClient: QueryClient) {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ["packs", instance.id, type] }),
    queryClient.invalidateQueries({ queryKey: ["pack-files", getResolvedPackPath(instance, type)] }),
  ]);
}

const scanTypes: Array<{ type: PackType; label: string }> = [
  { type: "resourcePack", label: "Resource packs" },
  { type: "shaderPack", label: "Shader packs" },
  { type: "datapack", label: "Datapacks" },
];

function runPackScanJob(instance: Instance, queryClient: QueryClient): boolean {
  if (!begin("scan", instance.name, scanTypes[0].label, scanTypes.length)) return false;
  void (async () => {
    try {
      for (const [index, { type, label }] of scanTypes.entries()) {
        if (index > 0 && await beforeNextPack()) return;
        if (cancelled()) return;
        usePackWorkerJob.setState({ currentTask: label });
        await api.packs.scan(instance.id, type);
        await refreshPacks(instance, type, queryClient);
        usePackWorkerJob.setState({ completed: index + 1 });
      }
      usePackWorkerJob.setState({ status: usePackWorkerJob.getState().cancelRequested ? "cancelled" : "success", currentTask: "" });
    } catch (error) {
      fail(error);
    }
  })();
  return true;
}

export function startPackCopyJob(source: Instance, destination: Instance, type: PackType, path: string, name: string, queryClient: QueryClient): boolean {
  return startPackCopyBatchJob(source, destination, type, [{ path, name }], queryClient);
}

function runPackCopyBatchJob(source: Instance, destination: Instance, type: PackType, items: PackJobItem[], queryClient: QueryClient): boolean {
  if (items.length === 0 || !begin("copy", source.name, `${items[0].name} → ${destination.name}`, items.length)) return false;
  void (async () => {
    try {
      for (const [index, item] of items.entries()) {
        if (index > 0 && await beforeNextPack()) return;
        if (cancelled()) return;
        usePackWorkerJob.setState({ currentTask: `${item.name} → ${destination.name}` });
        await api.packs.copy(source.id, type, item.path, destination.id);
        await refreshPacks(destination, type, queryClient);
        usePackWorkerJob.setState({ completed: index + 1 });
      }
      usePackWorkerJob.setState({ status: usePackWorkerJob.getState().cancelRequested ? "cancelled" : "success" });
    } catch (error) {
      fail(error);
    }
  })();
  return true;
}

export function startPackDeleteJob(instance: Instance, type: PackType, path: string, name: string, queryClient: QueryClient): boolean {
  return startPackDeleteBatchJob(instance, type, [{ path, name }], queryClient);
}

function runPackDeleteBatchJob(instance: Instance, type: PackType, items: PackJobItem[], queryClient: QueryClient): boolean {
  if (items.length === 0 || !begin("delete", instance.name, items[0].name, items.length)) return false;
  void (async () => {
    try {
      for (const [index, item] of items.entries()) {
        if (index > 0 && await beforeNextPack()) return;
        if (cancelled()) return;
        usePackWorkerJob.setState({ currentTask: item.name });
        await api.packs.delete(instance.id, type, item.path);
        await refreshPacks(instance, type, queryClient);
        usePackWorkerJob.setState({ completed: index + 1 });
      }
      usePackWorkerJob.setState({ status: usePackWorkerJob.getState().cancelRequested ? "cancelled" : "success" });
    } catch (error) {
      fail(error);
    }
  })();
  return true;
}

function runPackToggleBatchJob(instance: Instance, type: PackType, items: PackJobItem[], enabled: boolean, queryClient: QueryClient): boolean {
  if (items.length === 0 || !begin(enabled ? "enable" : "disable", instance.name, items[0].name, items.length)) return false;
  void (async () => {
    try {
      for (const [index, item] of items.entries()) {
        if (index > 0 && await beforeNextPack()) return;
        if (cancelled()) return;
        usePackWorkerJob.setState({ currentTask: item.name });
        await api.packs.setEnabled(instance.id, type, item.path, enabled);
        await refreshPacks(instance, type, queryClient);
        usePackWorkerJob.setState({ completed: index + 1 });
      }
      usePackWorkerJob.setState({ status: usePackWorkerJob.getState().cancelRequested ? "cancelled" : "success" });
    } catch (error) {
      fail(error);
    }
  })();
  return true;
}

export function startPackScanJob(instance: Instance, queryClient: QueryClient): boolean {
  return routeWorker({ key: `pack-scan:${instance.id}`, label: `Scan packs · ${instance.name}`, resources: workerResources("pack", instance.id), store: usePackWorkerJob, start: () => runPackScanJob(instance, queryClient) });
}

export function startPackCopyBatchJob(source: Instance, destination: Instance, type: PackType, items: PackJobItem[], queryClient: QueryClient): boolean {
  if (items.length === 0) return false;
  return routeWorker({ key: `pack-copy:${source.id}:${destination.id}:${type}:${items.map((item) => item.path).join("|")}`, label: `Copy ${items.length} pack${items.length === 1 ? "" : "s"} · ${source.name}`, resources: workerResources("pack", source.id, destination.id), store: usePackWorkerJob, start: () => runPackCopyBatchJob(source, destination, type, items, queryClient) });
}

export function startPackDeleteBatchJob(instance: Instance, type: PackType, items: PackJobItem[], queryClient: QueryClient): boolean {
  if (items.length === 0) return false;
  return routeWorker({ key: `pack-delete:${instance.id}:${type}:${items.map((item) => item.path).join("|")}`, label: `Remove ${items.length} pack${items.length === 1 ? "" : "s"} · ${instance.name}`, resources: workerResources("pack", instance.id), store: usePackWorkerJob, start: () => runPackDeleteBatchJob(instance, type, items, queryClient) });
}

export function startPackToggleBatchJob(instance: Instance, type: PackType, items: PackJobItem[], enabled: boolean, queryClient: QueryClient): boolean {
  if (items.length === 0) return false;
  return routeWorker({ key: `pack-toggle:${instance.id}:${type}:${enabled}:${items.map((item) => item.path).join("|")}`, label: `${enabled ? "Enable" : "Disable"} ${items.length} pack${items.length === 1 ? "" : "s"} · ${instance.name}`, resources: workerResources("pack", instance.id), store: usePackWorkerJob, start: () => runPackToggleBatchJob(instance, type, items, enabled, queryClient) });
}
