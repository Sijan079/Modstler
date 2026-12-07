import { create } from "zustand";
import type { QueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { changeFindings } from "@/lib/change-plan";
import type { ChangePlan, ChangeRequest, Instance, UpdateRow } from "@/lib/types";
import type { PlannedUpdate, UpdateResolution } from "@/lib/update-requirements";
import { acquireModChangeJob, releaseModChangeJob, useModChangeJobLock } from "@/store/mod-change-job-lock";
import { routeWorker, workerResources } from "@/store/worker-scheduler";
import { createWorkerPauseGate } from "@/store/worker-pause";

type JobStatus = "idle" | "running" | "success" | "error" | "cancelled";
type UpdateFailure = { name: string; reason: string };
/** A job item; `plan` is null when nothing was planned ahead (a confirmed install), so there is nothing to compare or release. */
type JobItem = Omit<PlannedUpdate, "plan"> & { plan: ChangePlan | null };
type JobBatch = { items: JobItem[]; blocked: Map<number, string>; labels?: Map<number, string> };

interface UpdateJobState {
  status: JobStatus;
  /** Wording only: "install" for confirmed suggestion installs. */
  mode: "update" | "install";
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
  mode: "update",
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
  source: JobBatch | ((onProgress: (label: string) => void) => Promise<JobBatch>),
  rows: UpdateRow[],
  instance: Instance,
  queryClient: QueryClient,
  mode: "update" | "install" = "update"
): boolean {
  // `source` is a ready batch, or (for installs) a resolver that plans requirements inside the job.
  const deferred = typeof source === "function";
  if ((!deferred && !source.items.length) || !acquireModChangeJob("update")) return false;
  useModUpdateJob.setState({ status: "running", mode, visible: true, instanceId: instance.id, total: deferred ? 0 : source.items.length, processed: 0, completed: 0, currentMod: deferred ? "Checking requirements" : source.items[0]?.name ?? "", updatedRows: [], failures: [], cancelRequested: false, pauseRequested: false, paused: false, minimized: false });

  void (async () => {
    let resolution: JobBatch;
    try {
      resolution = deferred ? await source((label) => useModUpdateJob.setState({ currentMod: `Checking ${label}` })) : source;
    } catch (cause) {
      useModUpdateJob.setState({ status: "error", currentMod: "", failures: [{ name: "Requirements", reason: cause instanceof Error ? cause.message : String(cause) }], minimized: false });
      releaseModChangeJob("update");
      await queryClient.invalidateQueries();
      return;
    }
    const runnable = resolution.items.filter((item) => !resolution.blocked.has(item.group));
    const blockedItems = resolution.items.filter((item) => resolution.blocked.has(item.group));
    const groups = [...new Set(runnable.map((item) => item.group))].map((group) => runnable.filter((item) => item.group === group));
    useModUpdateJob.setState({ total: runnable.length, currentMod: runnable[0]?.name ?? "" });
    let savedRows = rows;
    const failures: UpdateFailure[] = blockedItems.map((item) => ({ name: item.name, reason: resolution.blocked.get(item.group)! }));
    // A blocked group can have no items at all (no usable build was found for an install).
    for (const [group, reason] of resolution.blocked) {
      if (!resolution.items.some((item) => item.group === group)) failures.push({ name: resolution.labels?.get(group) ?? "Install", reason });
    }
    let completed = 0;
    let processed = 0;
    const updatedSummaries: string[] = [];
    let saveError: string | null = null;
    const batchId = crypto.randomUUID();
    useModUpdateJob.setState({ failures: [...failures] });
    for (const item of blockedItems) {
      await api.updates.log(instance.id, "error", `Update batch ${batchId} skipped ${item.name}: ${resolution.blocked.get(item.group)}`).catch(() => {});
    }
    try {
      for (const group of groups) {
        await pauseGate.wait(() => useModUpdateJob.getState().pauseRequested, (paused) => useModUpdateJob.setState({ paused }));
        if (useModUpdateJob.getState().cancelRequested) break;
        // A group is installed all-or-nothing: if any item fails, the ones already installed are restored.
        const appliedBackups: string[] = [];
        const groupRows: UpdateRow[] = [];
        const groupSummaries: string[] = [];
        let current = group[0];
        let compatibilityLog: string | null = null;
        try {
          for (const item of group) {
            current = item;
            useModUpdateJob.setState({ currentMod: item.name });
            let plan: ChangePlan | null = null;
            for (let attempt = 0; attempt < 3; attempt += 1) {
              try {
                plan = await api.changes.preview(item.request);
                break;
              } catch (cause) {
                if (attempt === 2 || !/429|502|503|504/.test(String(cause))) throw cause;
                await new Promise((resolve) => setTimeout(resolve, 2000 * 2 ** attempt));
              }
            }
            if (!plan) throw new Error("Could not prepare update.");
            const fileName = (path: string | null) => path?.split(/[\\/]/).pop() ?? null;
            // Single updates are checked on their own; a group was checked as a whole when it was planned.
            const concerns = group.length === 1 ? changeFindings(plan, instance).filter((finding) => finding.severity !== "info") : [];
            if (concerns.length > 0 || (item.plan && (plan.oldFilePath !== item.plan.oldFilePath || fileName(plan.newFilePath) !== fileName(item.plan.newFilePath)))) {
              await api.changes.discard(plan.id);
              compatibilityLog = concerns.map((finding) => `[${finding.code}/${finding.severity}] ${finding.title}: ${finding.detail} ${finding.remediation}`).join(" | ");
              const finding = concerns[0];
              throw new Error(finding ? `${finding.title}: ${finding.detail}${concerns.length > 1 ? ` (+${concerns.length - 1} more)` : ""}` : "The files changed since the update was planned. Check updates again.");
            }
            const result = await api.changes.apply(plan.id);
            if (result.backupId) appliedBackups.push(result.backupId);
            if (!result.verified) throw new Error("The update could not be verified.");
            const row = rows.find((candidate) => candidate.itemId === item.request.targetModId);
            if (row) {
              groupRows.push({
                ...row,
                fileName: result.modFile?.fileName ?? fileName(item.plan?.newFilePath ?? null) ?? row.fileName,
                filePath: result.modFile?.filePath ?? item.plan?.newFilePath ?? row.filePath,
                currentVersion: result.modFile?.metadata?.version ?? item.toVersion,
                status: "upToDate",
                message: null,
              });
            }
            groupSummaries.push(item.isNew ? `added ${item.name} ${item.toVersion ?? "?"}` : `${item.name} ${item.fromVersion ?? "?"} -> ${item.toVersion ?? "?"}`);
          }
          completed += group.length;
          updatedSummaries.push(...groupSummaries);
          useModUpdateJob.setState((state) => ({ completed, updatedRows: [...state.updatedRows, ...groupRows] }));
          void queryClient.invalidateQueries({ queryKey: ["mods", instance.id] });
          // Only rewrite the saved update check when one of its rows changed (fixes may touch none).
          if (groupRows.length > 0) {
            const updatedById = new Map(groupRows.map((row) => [row.itemId, row]));
            savedRows = savedRows.map((row) => updatedById.get(row.itemId) ?? row);
            try {
              await api.updates.saveCheck(instance.id, savedRows);
              saveError = null;
            } catch (cause) {
              saveError = String(cause);
            }
          }
        } catch (cause) {
          let reason = cause instanceof Error ? cause.message : String(cause);
          if (appliedBackups.length > 0) {
            const restoreErrors: string[] = [];
            for (const backupId of [...appliedBackups].reverse()) {
              try {
                const restored = await api.changes.restore(instance.id, backupId);
                if (!restored.verified) restoreErrors.push(`backup ${backupId} could not be verified`);
              } catch (restoreError) {
                restoreErrors.push(`backup ${backupId}: ${String(restoreError)}`);
              }
            }
            reason += restoreErrors.length ? `. Undo incomplete: ${restoreErrors.join("; ")}` : ". Rolled back the other updates in this group.";
          }
          for (const item of group) failures.push({ name: item.name, reason: item === current ? reason : `Not installed: ${current.name} failed.` });
          useModUpdateJob.setState({ failures: [...failures] });
          await api.updates.log(instance.id, "error", `Update batch ${batchId} (${current.name}) failed: ${compatibilityLog || reason}`).catch(() => {});
        }
        processed += group.length;
        useModUpdateJob.setState({ processed });
      }
      if (saveError) {
        failures.push({ name: "Update list", reason: `Could not save the latest statuses: ${saveError}` });
        await api.updates.log(instance.id, "error", `Update batch ${batchId} could not save the latest statuses: ${saveError}`).catch(() => {});
      }
      const cancelled = useModUpdateJob.getState().cancelRequested && processed < runnable.length;
      useModUpdateJob.setState({ status: cancelled ? "cancelled" : failures.length ? "error" : "success", currentMod: "", failures, minimized: failures.length ? false : useModUpdateJob.getState().minimized });
      const notAttempted = runnable.length - processed;
      const summary = [
        `Update batch ${batchId} ${cancelled ? "cancelled" : "finished"}: ${completed} of ${resolution.items.length} updated, ${failures.length} failed${notAttempted > 0 ? `, ${notAttempted} not attempted` : ""}.`,
        updatedSummaries.length ? `Updated: ${updatedSummaries.join("; ")}.` : "",
        failures.length ? `Failed: ${failures.map((failure) => `${failure.name} (${failure.reason})`).join("; ")}.` : "",
      ].filter(Boolean).join(" ");
      await api.updates.log(instance.id, failures.length ? "error" : cancelled ? "warn" : "info", summary).catch(() => {});
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause);
      useModUpdateJob.setState({ status: "error", currentMod: "", failures: [...failures, { name: "Update job", reason }], minimized: false });
      await api.updates.log(instance.id, "error", `Update batch ${batchId} failed: ${reason}`).catch(() => {});
    } finally {
      await releasePlannedDownloads(resolution);
      releaseModChangeJob("update");
      await queryClient.invalidateQueries();
    }
  })();
  return true;
}

/** Deletes the downloads made while planning; call when a plan is dropped or after the job ends. */
export async function releasePlannedDownloads(resolution: JobBatch) {
  for (const item of resolution.items) {
    // Unplanned items may point at the user's own attached jar, which must never be deleted.
    if (item.plan && item.request.sourcePath) await api.changes.discardPrefetch(item.request.sourcePath).catch(() => {});
  }
}

export function startModUpdateJob(resolution: UpdateResolution, rows: UpdateRow[], instance: Instance, queryClient: QueryClient): boolean {
  if (!resolution.items.length) return false;
  return routeWorker({
    key: `mod-update:${instance.id}:${resolution.items.map((item) => item.key).join(",")}`,
    label: `Update mods · ${instance.name}`,
    resources: workerResources("mod", instance.id),
    canStart: () => !useModChangeJobLock.getState().activeJob,
    store: useModUpdateJob,
    start: () => runModUpdateJob(resolution, rows, instance, queryClient),
  });
}

/** Installs one suggestion in the background, adding the libraries it requires (all-or-nothing). */
export function startSuggestionInstallJob(name: string, instance: Instance, queryClient: QueryClient, resolve: (onProgress: (label: string) => void) => Promise<UpdateResolution>): boolean {
  return routeWorker({
    key: `mod-install:${instance.id}:${name}`,
    label: `Install ${name} · ${instance.name}`,
    resources: workerResources("mod", instance.id),
    canStart: () => !useModChangeJobLock.getState().activeJob,
    store: useModUpdateJob,
    start: () => runModUpdateJob(async (onProgress) => ({ ...(await resolve(onProgress)), labels: new Map([[0, name]]) }), [], instance, queryClient, "install"),
  });
}

/** Installs confirmed add requests in the background, one all-or-nothing item each. */
export function startModInstallJob(installs: { request: ChangeRequest; name: string; version: string | null }[], instance: Instance, queryClient: QueryClient): boolean {
  if (!installs.length) return false;
  const items: JobItem[] = installs.map((install, index) => ({
    key: `install:${install.request.suggestionId ?? index}`, request: install.request, plan: null, name: install.name,
    fromVersion: null, toVersion: install.version, versionType: "release", reason: null, isNew: true, group: index,
  }));
  return routeWorker({
    key: `mod-install:${instance.id}:${items.map((item) => item.key).join(",")}`,
    label: `Install ${installs.length === 1 ? installs[0].name : `${installs.length} mods`} · ${instance.name}`,
    resources: workerResources("mod", instance.id),
    canStart: () => !useModChangeJobLock.getState().activeJob,
    store: useModUpdateJob,
    start: () => runModUpdateJob({ items, blocked: new Map() }, [], instance, queryClient, "install"),
  });
}
