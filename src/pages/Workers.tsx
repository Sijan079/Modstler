import { EmptyState } from "@/components/ui/empty-state";
import { Activity, Archive, Copy, Eye, EyeOff, Network, Pause, Play, RefreshCw, ScanSearch, Sparkles, Square, Trash2, Wrench, FolderSearch } from "lucide-react";
import { PageShell } from "@/components/layout/PageShell";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Tooltip } from "@/components/ui/tooltip";

import { useModDeletionJob } from "@/store/mod-deletion-job";
import { useModUpdateJob } from "@/store/mod-update-job";
import { useModScanJob } from "@/store/mod-scan-job";
import { usePackHealthJob } from "@/store/pack-health-job";
import { usePackWorkerJob } from "@/store/pack-worker-job";
import { useModChangeJobLock } from "@/store/mod-change-job-lock";
import { useRelationshipRebuildJob } from "@/store/relationship-rebuild-job";
import { useUpdateCheckJob } from "@/store/update-check-job";
import { useConfigScanJob } from "@/store/config-scan-job";
import { useInstanceLoadJob } from "@/store/instance-load-job";
import { useInstanceFileJob } from "@/store/instance-file-job";
import { useExportZipJob } from "@/store/export-zip-job";
import { useRecommendModsJob } from "@/store/recommend-mods-job";
import { usePackProfileJob } from "@/store/pack-profile-job";
import { cancelQueuedWorker, useWorkerSchedule } from "@/store/worker-scheduler";

export function WorkersPage() {
  const update = useModUpdateJob();
  const deletion = useModDeletionJob();
  const scan = useModScanJob();
  const health = usePackHealthJob();
  const recommendations = useRecommendModsJob();
  const packWorker = usePackWorkerJob();
  const single = useModChangeJobLock();
  const relationships = useRelationshipRebuildJob();
  const check = useUpdateCheckJob();
  const configScan = useConfigScanJob();
  const instanceLoad = useInstanceLoadJob();
  const instanceFile = useInstanceFileJob();
  const exportZip = useExportZipJob();
  const packProfile = usePackProfileJob();
  const waiting = useWorkerSchedule((state) => state.waiting);
  const workers = [
    recommendations.status === "running" ? {
      name: "Recommend Mods",
      icon: ScanSearch,
      currentMod: `${recommendations.instanceName}: ${recommendations.cancelRequested ? "Finishing current step" : recommendations.currentTask}`,
      progress: `${recommendations.completed}/${recommendations.total}`,
      percent: recommendations.total ? recommendations.completed / recommendations.total * 100 : 0,
      cancelRequested: recommendations.cancelRequested,
      cancel: recommendations.currentTask === "Saving recommendations" ? null : recommendations.cancel,
      pause: recommendations.currentTask === "Saving recommendations" ? undefined : recommendations.pause,
      resume: recommendations.resume,
      pauseRequested: recommendations.pauseRequested,
      paused: recommendations.paused,
    } : null,
    packWorker.status === "running" ? {
      name: packWorker.kind === "scan" ? "Scan Packs" : packWorker.kind === "copy" ? "Copy Packs" : packWorker.kind === "delete" ? "Remove Packs" : packWorker.kind === "enable" ? "Enable Packs" : "Disable Packs",
      icon: packWorker.kind === "scan" ? ScanSearch : packWorker.kind === "copy" ? Copy : packWorker.kind === "delete" ? Trash2 : packWorker.kind === "enable" ? Eye : EyeOff,
      currentMod: `${packWorker.instanceName}: ${packWorker.cancelRequested ? "Finishing current item" : packWorker.currentTask}`,
      progress: `${packWorker.completed}/${packWorker.total}`,
      percent: packWorker.completed / packWorker.total * 100,
      cancelRequested: packWorker.cancelRequested,
      cancel: packWorker.cancel,
      pause: packWorker.pause,
      resume: packWorker.resume,
      pauseRequested: packWorker.pauseRequested,
      paused: packWorker.paused,
    } : null,
    health.status === "running" ? {
      name: "Pack Health",
      icon: Activity,
      currentMod: `${health.instanceName}: ${health.cancelRequested ? "Finishing current check" : health.currentTask}`,
      progress: `${health.completed}/${health.total}`,
      percent: health.completed / health.total * 100,
      cancelRequested: health.cancelRequested,
      cancel: health.currentTask === "Saving health check" ? null : health.cancel,
      pause: health.currentTask === "Saving health check" ? undefined : health.pause,
      resume: health.resume,
      pauseRequested: health.pauseRequested,
      paused: health.paused,
    } : null,
    exportZip.status === "running" ? {
      name: exportZip.kind === "mods" ? "Export Mods ZIP" : exportZip.kind === "packs" ? "Export Packs ZIP" : "Export ZIP",
      icon: Archive,
      currentMod: `${exportZip.instanceName}: ${exportZip.currentFile ? `Adding ${exportZip.currentFile}` : `Creating ${exportZip.fileName}`}`,
      progress: exportZip.total ? `${exportZip.processed}/${exportZip.total}` : "Preparing",
      percent: exportZip.total ? exportZip.processed / exportZip.total * 100 : 0,
      cancelRequested: false,
      cancel: null,
    } : null,
    packProfile.status === "running" ? {
      name: "Generate profile",
      icon: Sparkles,
      currentMod: `${packProfile.instanceName}: Waiting for Gemini`,
      progress: "Working",
      percent: 0,
      cancelRequested: false,
      cancel: null,
    } : null,
    instanceFile.status === "running" ? {
      name: instanceFile.kind === "duplicate" ? "Duplicate instance" : "Delete instance",
      icon: instanceFile.kind === "duplicate" ? Copy : Trash2,
      currentMod: `${instanceFile.instanceName}: ${instanceFile.currentTask}`,
      progress: instanceFile.total ? `${instanceFile.processed}/${instanceFile.total}` : "Preparing",
      percent: instanceFile.total ? instanceFile.processed / instanceFile.total * 100 : 0,
      cancelRequested: false,
      cancel: null,
    } : null,
    instanceLoad.status === "running" ? {
      name: "Instance load",
      icon: FolderSearch,
      currentMod: `${instanceLoad.instanceName}: ${instanceLoad.cancelRequested ? instanceLoad.waiting ? "Stopping" : "Finishing current scans" : instanceLoad.waiting ? "Waiting for another mod change" : instanceLoad.completed === instanceLoad.total ? "Refreshing instance" : !instanceLoad.modScanDone ? instanceLoad.currentMod || "Scanning mods and folders" : "Reading pack and config folders"}`,
      progress: `${instanceLoad.completed}/${instanceLoad.total}`,
      percent: instanceLoad.total ? instanceLoad.completed / instanceLoad.total * 100 : 0,
      cancelRequested: instanceLoad.cancelRequested,
      cancel: instanceLoad.cancel,
    } : null,
    configScan.status === "running" ? {
      name: "Config scan",
      icon: FolderSearch,
      currentMod: `${configScan.instanceName}: ${configScan.currentFile || "Reading config files"} · ${configScan.processed} entries`,
      progress: null,
      percent: 0,
      cancelRequested: configScan.cancelRequested,
      cancel: configScan.cancel,
    } : null,
    check.status === "running" ? {
      name: "Update check",
      icon: RefreshCw,
      currentMod: check.currentMod || check.instanceName,
      progress: check.total ? `${check.processed}/${check.total}` : null,
      percent: check.total ? check.processed / check.total * 100 : 0,
      cancelRequested: check.cancelRequested,
      cancel: check.phase === "checking" ? check.cancel : null,
      pause: check.phase === "checking" ? check.pause : undefined,
      resume: check.resume,
      pauseRequested: check.pauseRequested,
      paused: check.paused,
    } : null,
    update.status === "running" ? {
      name: "Mod updates",
      icon: RefreshCw,
      currentMod: update.currentMod,
      progress: `${update.processed}/${update.total}`,
      percent: update.total ? update.processed / update.total * 100 : 0,
      cancelRequested: update.cancelRequested,
      cancel: update.cancel,
      pause: update.pause,
      resume: update.resume,
      pauseRequested: update.pauseRequested,
      paused: update.paused,
    } : null,
    deletion.status === "running" ? {
      name: "Mod removals",
      icon: Trash2,
      currentMod: deletion.currentMod,
      progress: `${deletion.completed}/${deletion.total}`,
      percent: deletion.total ? deletion.completed / deletion.total * 100 : 0,
      cancelRequested: deletion.cancelRequested,
      cancel: deletion.cancel,
      pause: deletion.pause,
      resume: deletion.resume,
      pauseRequested: deletion.pauseRequested,
      paused: deletion.paused,
    } : null,
    scan.status === "running" ? {
      name: "Mod scan",
      icon: ScanSearch,
      currentMod: scan.phase === "scanning" ? scan.currentMod : scan.phase === "categorizing" ? `Categorizing ${scan.currentMod}` : scan.phase === "links" ? "Finding mod links" : "Saving review snapshot",
      progress: scan.total ? `${scan.processed}/${scan.total}` : null,
      percent: scan.phase === "categorizing" ? 90 + (scan.total ? scan.processed / scan.total * 10 : 0) : scan.phase === "snapshot" ? 88 : scan.phase === "links" ? 84 : scan.total ? scan.processed / scan.total * 80 : 0,
      cancelRequested: scan.cancelRequested,
      cancel: scan.cancel,
    } : null,
    relationships.status === "running" ? {
      name: "Relationship rebuild",
      icon: Network,
      currentMod: `${relationships.instanceName}: ${relationships.stage}`,
      progress: relationships.total ? `${relationships.processed}/${relationships.total}` : null,
      percent: relationships.total ? relationships.processed / relationships.total * 100 : 0,
      cancelRequested: relationships.cancelRequested,
      cancel: relationships.cancel,
    } : null,
    single.activeJob === "single" ? {
      name: "Mod change",
      icon: Wrench,
      currentMod: single.currentMod,
      progress: null,
      percent: 0,
      cancelRequested: false,
      cancel: null,
    } : null,
  ].filter((worker): worker is NonNullable<typeof worker> => worker !== null);

  return (
    <div className="space-y-6">
      <PageShell title="Workers" />
      {workers.length === 0 && waiting.length === 0 ? (
        <EmptyState framed icon={Activity} title="No active workers." />
      ) : (
        <div className="overflow-x-auto rounded-sm border border-[var(--color-border)] bg-[var(--color-card)]">
          <table className="w-full min-w-[44rem] table-fixed text-sm">
            <colgroup><col className="w-44" /><col className="w-28" /><col /><col className="w-48" /><col className="w-28" /></colgroup>
            <thead>
              <tr className="border-b border-[var(--color-border)] bg-[var(--color-muted)] text-left">
                <th scope="col" className="px-4 py-3 font-medium">Worker</th>
                <th scope="col" className="px-4 py-3 font-medium">Status</th>
                <th scope="col" className="px-4 py-3 font-medium">Current task</th>
                <th scope="col" className="w-48 px-4 py-3 font-medium">Progress</th>
                <th scope="col" className="px-4 py-3 text-right font-medium">Action</th>
              </tr>
            </thead>
            <tbody>
              {workers.map((worker) => (
                <tr key={worker.name} className="border-b border-[var(--color-border)]/50 last:border-b-0">
                  <td className="px-4 py-3 align-middle"><span className="flex min-w-0 items-center gap-2 font-medium"><worker.icon aria-hidden="true" className="h-4 w-4 shrink-0 text-[var(--color-primary)]" /><span className="truncate">{worker.name}</span></span></td>
                  <td className={`px-4 py-3 align-middle ${worker.cancelRequested || worker.paused || worker.pauseRequested ? "text-[var(--color-muted-foreground)]" : ""}`}>{worker.cancelRequested ? "Stopping" : worker.paused ? "Paused" : worker.pauseRequested ? "Pausing" : "Running"}</td>
                  <td className="px-4 py-3 align-middle"><Tooltip content={worker.currentMod} className="w-full min-w-0"><span role="status" aria-live="polite" aria-atomic="true" tabIndex={0} className="block min-w-0 w-full truncate">{worker.currentMod}</span></Tooltip></td>
                  <td className="px-4 py-3 align-middle">{worker.progress && <><span>{worker.progress}</span><Progress className="mt-2" value={worker.percent} aria-label={`${worker.name} progress`} /></>}</td>
                  <td className="px-3 py-2 align-middle"><div className="flex items-center justify-end gap-1">
                    <Tooltip content={worker.pause ? worker.pauseRequested ? "Resume after the current item" : "Pause after the current item" : "Pause is unavailable during this operation"}><span><Button variant="ghost" size="icon" className="h-10 w-10" disabled={!worker.pause || worker.cancelRequested} onClick={worker.pauseRequested ? worker.resume : worker.pause} aria-label={`${worker.pauseRequested ? "Resume" : "Pause"} ${worker.name.toLowerCase()}`}>{worker.pauseRequested ? <Play aria-hidden="true" className="h-4 w-4" /> : <Pause aria-hidden="true" className="h-4 w-4" />}</Button></span></Tooltip>
                    <Tooltip content={worker.cancel ? "Stop after the current item" : "Stop is unavailable during this operation"}><span><Button variant="ghost" size="icon" className="h-10 w-10 hover:text-[var(--color-destructive)]" disabled={!worker.cancel || worker.cancelRequested} onClick={worker.cancel ?? undefined} aria-label={`Stop ${worker.name.toLowerCase()}`}><Square aria-hidden="true" className="h-4 w-4" /></Button></span></Tooltip>
                  </div></td>
                </tr>
              ))}
              {waiting.map((worker) => (
                <tr key={worker.id} className="border-b border-[var(--color-border)]/50 last:border-b-0">
                  <td className="px-4 py-3 align-middle font-medium"><Tooltip content={worker.label} className="w-full min-w-0"><span tabIndex={0} className="block w-full truncate">{worker.label}</span></Tooltip></td>
                  <td className="px-4 py-3 align-middle text-[var(--color-muted-foreground)]">Waiting</td>
                  <td className="px-4 py-3 align-middle text-[var(--color-muted-foreground)]">Waiting for a worker slot</td>
                  <td className="px-4 py-3 align-middle">—</td>
                  <td className="px-3 py-2 align-middle"><div className="flex items-center justify-end"><Tooltip content="Cancel queued job"><Button variant="ghost" size="icon" className="h-10 w-10 hover:text-[var(--color-destructive)]" onClick={() => cancelQueuedWorker(worker.id)} aria-label={`Cancel ${worker.label}`}><Square aria-hidden="true" className="h-4 w-4" /></Button></Tooltip></div></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
