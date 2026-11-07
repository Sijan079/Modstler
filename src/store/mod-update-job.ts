import { create } from "zustand";
import type { QueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { changeFindings } from "@/lib/change-plan";
import type { ChangePlan, ChangeRequest, Instance, UpdateRow } from "@/lib/types";
import { acquireModChangeJob, releaseModChangeJob, useModChangeJobLock } from "@/store/mod-change-job-lock";
import { routeWorker, workerResources } from "@/store/worker-scheduler";
import { createWorkerPauseGate } from "@/store/worker-pause";

type JobStatus = "idle" | "running" | "success" | "error" | "cancelled";
type UpdateFailure = { name: string; reason: string };

interface UpdateJobState {
  status: JobStatus;
  visible: boolean;
  instanceId: string | null;
  total: number;
  processed: number;
  completed: number;
  currentMod: string;
  updatedRows: UpdateRow[];
  failures: UpdateFailure[];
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

export const useModUpdateJob = create<UpdateJobState>((set, get) => ({
  status: "idle",
  visible: false,
  instanceId: null,
  total: 0,
  processed: 0,
  completed: 0,
  currentMod: "",
  updatedRows: [],
  failures: [],
  cancelRequested: false,
  pauseRequested: false,
  paused: false,
  minimized: false,
  dismiss: () => {
    if (get().status !== "running") set({ visible: false });
  },
  cancel: () => {
    if (get().status === "running") { set({ cancelRequested: true, pauseRequested: false, paused: false }); pauseGate.resume(); }
  },
  pause: () => { if (get().status === "running" && !get().cancelRequested) set({ pauseRequested: true }); },
  resume: () => { set({ pauseRequested: false, paused: false }); pauseGate.resume(); },
  toggleMinimized: () => set((state) => ({ minimized: !state.minimized })),
}));

function runModUpdateJob(
  requests: ChangeRequest[],
  rows: UpdateRow[],
  instance: Instance,
  queryClient: QueryClient
): boolean {
  const byId = new Map(rows.map((row) => [row.itemId, row]));
  if (!requests.length || requests.some((request) => !request.targetModId || !byId.get(request.targetModId)?.latestFile) || !acquireModChangeJob("update")) return false;

  useModUpdateJob.setState({ status: "running", visible: true, instanceId: instance.id, total: requests.length, processed: 0, completed: 0, currentMod: byId.get(requests[0].targetModId!)!.fileName, updatedRows: [], failures: [], cancelRequested: false, pauseRequested: false, paused: false, minimized: false });

  void (async () => {
    let savedRows = rows;
    const failures: UpdateFailure[] = [];
    let completed = 0;
    const updatedSummaries: string[] = [];
    let saveError: string | null = null;
    const batchId = crypto.randomUUID();
    const prefetches = new Map<number, Promise<string | null>>();
    const prefetchAhead = (index: number) => {
      for (let next = index; next < Math.min(index + 3, requests.length); next += 1) {
        const request = requests[next];
        if (!request.downloadUrl || prefetches.has(next)) continue;
        prefetches.set(next, (async () => {
          for (let attempt = 0; attempt < 3; attempt += 1) {
            try {
              return await api.changes.prefetch(request.downloadUrl!, request.expectedSha256 ?? null, batchId, byId.get(request.targetModId!)!.fileName, next + 1, attempt + 1);
            } catch (error) {
              if (attempt === 2 || !/429|502|503|504/.test(String(error))) return null;
              await new Promise((resolve) => setTimeout(resolve, 2000 * 2 ** attempt));
            }
          }
          return null;
        })());
      }
    };
    try {
      for (const [index, request] of requests.entries()) {
        await pauseGate.wait(() => useModUpdateJob.getState().pauseRequested, (paused) => useModUpdateJob.setState({ paused }));
        if (useModUpdateJob.getState().cancelRequested) break;
        prefetchAhead(index);
        const row = byId.get(request.targetModId!)!;
        useModUpdateJob.setState({ currentMod: row.fileName });
        let prefetchedPath: string | null = null;
        let compatibilityLog: string | null = null;
        try {
          const prefetched = prefetches.get(index);
          if (prefetched) prefetchedPath = await prefetched;
          let plan: ChangePlan | null = null;
          for (let attempt = 0; attempt < 3; attempt += 1) {
            if (useModUpdateJob.getState().cancelRequested) break;
            try {
              plan = await api.changes.preview(prefetchedPath ? { ...request, sourcePath: prefetchedPath, downloadUrl: null } : request);
              break;
            } catch (cause) {
              if (attempt === 2 || !/429|502|503|504/.test(String(cause))) throw cause;
              await new Promise((resolve) => setTimeout(resolve, 2000 * 2 ** attempt));
            }
          }
          if (!plan && useModUpdateJob.getState().cancelRequested) break;
          if (!plan) throw new Error("Could not prepare update.");
          if (useModUpdateJob.getState().cancelRequested) {
            await api.changes.discard(plan.id);
            break;
          }
          const concerns = changeFindings(plan, instance).filter((finding) => finding.severity !== "info");
          if (concerns.length > 0 || plan.oldFilePath !== row.filePath || plan.newFilePath?.split(/[\\/]/).pop() !== row.latestFile!.fileName) {
            await api.changes.discard(plan.id);
            compatibilityLog = concerns.map((finding) => `[${finding.code}/${finding.severity}] ${finding.title}: ${finding.detail} ${finding.remediation}`).join(" | ");
            const finding = concerns[0];
            throw new Error(finding ? `${finding.title}: ${finding.detail}${concerns.length > 1 ? ` (+${concerns.length - 1} more)` : ""}` : "The files changed since the update check. Check updates again.");
          }
          const result = await api.changes.apply(plan.id);
          if (!result.verified) throw new Error("The update could not be verified.");
          const updatedRow: UpdateRow = {
            ...row,
            fileName: result.modFile?.fileName ?? row.latestFile!.fileName,
            filePath: result.modFile?.filePath ?? row.filePath.replace(/[^\\/]+$/, row.latestFile!.fileName),
            currentVersion: result.modFile?.metadata?.version ?? row.latestVersion,
            status: "upToDate",
            message: null,
          };
          completed += 1;
          updatedSummaries.push(`${row.fileName} ${row.currentVersion ?? "?"} -> ${updatedRow.currentVersion ?? "?"}`);
          useModUpdateJob.setState((state) => ({ completed, updatedRows: [...state.updatedRows, updatedRow] }));
          void queryClient.invalidateQueries({ queryKey: ["mods", instance.id] });
          savedRows = savedRows.map((item) => item.itemId === row.itemId ? updatedRow : item);
          try {
            await api.updates.saveCheck(instance.id, savedRows);
            saveError = null;
          } catch (cause) {
            saveError = String(cause);
          }
        } catch (cause) {
          const reason = cause instanceof Error ? cause.message : String(cause);
          failures.push({ name: row.fileName, reason });
          useModUpdateJob.setState({ failures: [...failures] });
          await api.updates.log(instance.id, "error", `Update batch ${batchId} #${index + 1} (${row.fileName}) failed: ${compatibilityLog || reason}`).catch(() => {});
        } finally {
          prefetches.delete(index);
          if (prefetchedPath) await api.changes.discardPrefetch(prefetchedPath).catch(() => {});
        }
        useModUpdateJob.setState({ processed: index + 1 });
      }
      if (saveError) {
        failures.push({ name: "Update list", reason: `Could not save the latest statuses: ${saveError}` });
        await api.updates.log(instance.id, "error", `Update batch ${batchId} could not save the latest statuses: ${saveError}`).catch(() => {});
      }
      const cancelled = useModUpdateJob.getState().cancelRequested && useModUpdateJob.getState().processed < requests.length;
      useModUpdateJob.setState({ status: cancelled ? "cancelled" : failures.length ? "error" : "success", currentMod: "", failures, minimized: failures.length ? false : useModUpdateJob.getState().minimized });
      const notAttempted = requests.length - useModUpdateJob.getState().processed;
      const summary = [
        `Update batch ${batchId} ${cancelled ? "cancelled" : "finished"}: ${completed} of ${requests.length} updated, ${failures.length} failed${notAttempted > 0 ? `, ${notAttempted} not attempted` : ""}.`,
        updatedSummaries.length ? `Updated: ${updatedSummaries.join("; ")}.` : "",
        failures.length ? `Failed: ${failures.map((failure) => `${failure.name} (${failure.reason})`).join("; ")}.` : "",
      ].filter(Boolean).join(" ");
      await api.updates.log(instance.id, failures.length ? "error" : cancelled ? "warn" : "info", summary).catch(() => {});
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause);
      useModUpdateJob.setState({ status: "error", currentMod: "", failures: [...failures, { name: "Update job", reason }], minimized: false });
      await api.updates.log(instance.id, "error", `Update batch ${batchId} failed: ${reason}`).catch(() => {});
    } finally {
      for (const prefetch of prefetches.values()) {
        void prefetch.then(async (path) => {
          if (path) await api.changes.discardPrefetch(path);
        }).catch(() => {});
      }
      releaseModChangeJob("update");
      await queryClient.invalidateQueries();
    }
  })();
  return true;
}

export function startModUpdateJob(requests: ChangeRequest[], rows: UpdateRow[], instance: Instance, queryClient: QueryClient): boolean {
  const byId = new Map(rows.map((row) => [row.itemId, row]));
  if (!requests.length || requests.some((request) => !request.targetModId || !byId.get(request.targetModId)?.latestFile)) return false;
  return routeWorker({
    key: `mod-update:${instance.id}:${requests.map((request) => request.targetModId).join(",")}`,
    label: `Update mods · ${instance.name}`,
    resources: workerResources("mod", instance.id),
    canStart: () => !useModChangeJobLock.getState().activeJob,
    store: useModUpdateJob,
    start: () => runModUpdateJob(requests, rows, instance, queryClient),
  });
}
