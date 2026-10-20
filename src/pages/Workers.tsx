import { Archive, Copy, Network, RefreshCw, ScanSearch, ShieldCheck, Trash2, Wrench, FolderSearch } from "lucide-react";
import { PageShell } from "@/components/layout/PageShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { useModDeletionJob } from "@/store/mod-deletion-job";
import { useModUpdateJob } from "@/store/mod-update-job";
import { useModScanJob } from "@/store/mod-scan-job";
import { useModAuditJob } from "@/store/mod-audit-job";
import { useModChangeJobLock } from "@/store/mod-change-job-lock";
import { useRelationshipRebuildJob } from "@/store/relationship-rebuild-job";
import { useUpdateCheckJob } from "@/store/update-check-job";
import { useConfigScanJob } from "@/store/config-scan-job";
import { useInstanceLoadJob } from "@/store/instance-load-job";
import { useInstanceFileJob } from "@/store/instance-file-job";
import { useExportZipJob } from "@/store/export-zip-job";

export function WorkersPage() {
  const update = useModUpdateJob();
  const deletion = useModDeletionJob();
  const scan = useModScanJob();
  const audit = useModAuditJob();
  const single = useModChangeJobLock();
  const relationships = useRelationshipRebuildJob();
  const check = useUpdateCheckJob();
  const configScan = useConfigScanJob();
  const instanceLoad = useInstanceLoadJob();
  const instanceFile = useInstanceFileJob();
  const exportZip = useExportZipJob();
  const workers = [
    exportZip.status === "running" ? {
      name: exportZip.kind === "mods" ? "Export Mods ZIP" : "Export ZIP",
      icon: Archive,
      currentMod: `${exportZip.instanceName}: Creating ${exportZip.fileName}`,
      progress: null,
      percent: 0,
      cancelRequested: false,
      cancel: null,
    } : null,
    instanceFile.status === "running" ? {
      name: instanceFile.kind === "duplicate" ? "Duplicate instance" : "Delete instance",
      icon: instanceFile.kind === "duplicate" ? Copy : Trash2,
      currentMod: `${instanceFile.instanceName}: ${instanceFile.currentTask}`,
      progress: null,
      percent: 0,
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
    } : null,
    update.status === "running" ? {
      name: "Mod updates",
      icon: RefreshCw,
      currentMod: update.currentMod,
      progress: `${update.processed}/${update.total}`,
      percent: update.total ? update.processed / update.total * 100 : 0,
      cancelRequested: update.cancelRequested,
      cancel: update.cancel,
    } : null,
    deletion.status === "running" ? {
      name: "Mod removals",
      icon: Trash2,
      currentMod: deletion.currentMod,
      progress: `${deletion.completed}/${deletion.total}`,
      percent: deletion.total ? deletion.completed / deletion.total * 100 : 0,
      cancelRequested: deletion.cancelRequested,
      cancel: deletion.cancel,
    } : null,
    scan.status === "running" ? {
      name: "Mod scan",
      icon: ScanSearch,
      currentMod: scan.phase === "scanning" ? scan.currentMod : scan.phase === "links" ? "Finding mod links" : scan.phase === "snapshot" ? "Saving review snapshot" : "Running security audit",
      progress: scan.total ? `${scan.processed}/${scan.total}` : null,
      percent: scan.phase === "audit" ? 98 : scan.phase === "snapshot" ? 94 : scan.phase === "links" ? 84 : scan.total ? scan.processed / scan.total * 80 : 0,
      cancelRequested: scan.cancelRequested,
      cancel: scan.phase === "audit" ? null : scan.cancel,
    } : null,
    audit.status === "running" ? {
      name: "Security audit",
      icon: ShieldCheck,
      currentMod: audit.currentMod || "Preparing audit",
      progress: audit.total ? `${audit.processed}/${audit.total}` : null,
      percent: audit.total ? audit.processed / audit.total * 100 : 0,
      cancelRequested: audit.cancelRequested,
      cancel: audit.cancel,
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
      {workers.length === 0 ? (
        <div className="flex h-48 items-center justify-center rounded-lg border border-[var(--color-border)] text-sm text-[var(--color-muted-foreground)]">No active workers</div>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-[var(--color-border)] bg-[var(--color-card)]">
          <table className="w-full min-w-[46rem] text-sm">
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
                  <td className="px-4 py-4 align-middle"><span className="flex items-center gap-2 font-medium"><worker.icon aria-hidden="true" className="h-4 w-4 shrink-0 text-[var(--color-primary)]" />{worker.name}</span></td>
                  <td className="px-4 py-4 align-middle"><Badge>{worker.cancelRequested ? "Canceling" : "Running"}</Badge></td>
                  <td className="max-w-xs px-4 py-4 align-middle"><p role="status" aria-live="polite" aria-atomic="true" className="break-words">{worker.currentMod}</p></td>
                  <td className="px-4 py-4 align-middle">{worker.progress && <><span>{worker.progress}</span><Progress className="mt-2" value={worker.percent} aria-label={`${worker.name} progress`} /></>}</td>
                  <td className="px-4 py-3 text-right align-middle">{worker.cancel && <Button variant="outline" size="sm" disabled={worker.cancelRequested} onClick={worker.cancel} aria-label={`Cancel ${worker.name.toLowerCase()}`} title={worker.name === "Mod scan" ? "Stops after the current scan step" : worker.name === "Update check" ? "Stops after the current mod lookup" : "Stops after the current file change"}>{worker.cancelRequested ? "Canceling" : "Cancel"}</Button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
