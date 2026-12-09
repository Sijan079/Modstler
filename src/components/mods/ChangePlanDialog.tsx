import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api } from "@/lib/api";
import { changeFindings, describeApplyFailure } from "@/lib/change-plan";
import { startModDeletionJob, useModDeletionJob } from "@/store/mod-deletion-job";
import { releasePlannedDownloads, startModUpdateJob, useModUpdateJob } from "@/store/mod-update-job";
import { resolveUpdates, type RequirementIo, type UpdateResolution } from "@/lib/update-requirements";
import { createRequirementIo } from "@/lib/requirement-io";
import { acquireModChangeJob, releaseModChangeJob, useModChangeJobLock } from "@/store/mod-change-job-lock";
import type { ChangePlan, ChangeRequest, Instance, ModFile, UpdateRow } from "@/lib/types";

interface ChangePlanDialogProps {
  requests: ChangeRequest[];
  instance: Instance | null;
  mods?: ModFile[];
  updateRows?: UpdateRow[];
  copyDestinationName?: string;
  copySourceDisabled?: boolean;
  onClose: () => void;
  onApplied?: () => void;
}

export function ChangePlanDialog(props: ChangePlanDialogProps) {
  if (props.requests.every((request) => request.kind === "remove")) {
    return <BulkRemoveDialog {...props} />;
  }
  if (props.requests.every((request) => request.kind === "update")) {
    return <BulkUpdateDialog {...props} />;
  }
  return <SingleChangePlanDialog {...props} />;
}

function BulkUpdateDialog({ requests, instance, mods = [], updateRows = [], onClose }: ChangePlanDialogProps) {
  const rows = useMemo(
    () => requests.map((request) => updateRows.find((row) => row.itemId === request.targetModId)).filter((row): row is UpdateRow => !!row?.latestFile),
    [requests, updateRows]
  );
  const ready = rows.length === requests.length;
  return <RequirementReviewDialog
    title="Review Mod Update"
    instance={instance}
    updateRows={updateRows}
    unavailable={ready ? null : "Update details are missing. Check updates again."}
    resolve={(io, onProgress, projectByModFileId) => resolveUpdates(instance!, rows, mods, io, onProgress, projectByModFileId)}
    onClose={onClose}
  />;
}

/** Downloads and checks a set of changes plus everything they require, then installs them on confirm. */
export function RequirementReviewDialog({ title, confirmLabel = "Update", instance, updateRows, unavailable = null, resolve, onStarted, onClose }: {
  title: string;
  confirmLabel?: string;
  instance: Instance | null | undefined;
  updateRows: UpdateRow[];
  unavailable?: string | null;
  resolve: (io: RequirementIo, onProgress: (label: string) => void, projectByModFileId: Map<string, string>) => Promise<UpdateResolution>;
  onStarted?: () => void;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const activeJob = useModChangeJobLock((lock) => lock.activeJob);
  const [resolution, setResolution] = useState<UpdateResolution | null>(null);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState<string | null>(null);
  const handedOff = useRef(false);
  const ready = !unavailable;

  useEffect(() => {
    if (!instance || !ready) return;
    let cancelled = false;
    let result: UpdateResolution | null = null;
    const io = createRequirementIo(instance.id);
    const projectByModFileId = new Map(updateRows.filter((row) => row.projectId && row.matchConfidence === "exact").map((row) => [row.itemId, row.projectId!]));
    resolve(io, (label) => { if (!cancelled) setProgress(label); }, projectByModFileId)
      .then((resolved) => {
        result = resolved;
        if (cancelled) void releasePlannedDownloads(resolved);
        else setResolution(resolved);
      })
      .catch((cause) => { if (!cancelled) setError(String(cause)); });
    return () => {
      cancelled = true;
      if (result && !handedOff.current) void releasePlannedDownloads(result);
    };
  }, [instance?.id, ready]);

  const runnable = resolution?.items.filter((item) => !resolution.blocked.has(item.group)) ?? [];
  const applyAll = () => {
    if (!instance || !resolution) return;
    handedOff.current = true;
    if (startModUpdateJob(resolution, updateRows, instance, queryClient)) {
      onStarted?.();
      onClose();
    } else handedOff.current = false;
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="sr-only">Review the selected changes and anything they require.</DialogDescription>
        </DialogHeader>
        {!ready ? (
          <p role="alert" className="text-sm text-[var(--color-destructive)]">{unavailable}</p>
        ) : error ? (
          <p role="alert" className="text-sm text-[var(--color-destructive)]">{error}</p>
        ) : !resolution ? (
          <div role="status" className="flex items-center gap-3 rounded-md border border-[var(--color-border)] p-4 text-sm">
            <Loader2 aria-hidden="true" className="h-4 w-4 shrink-0 animate-spin text-[var(--color-primary)]" />
            <div className="min-w-0">
              <p className="font-medium">Checking requirements</p>
              <p className="truncate text-xs text-[var(--color-muted-foreground)]">{progress}</p>
            </div>
          </div>
        ) : (
          <div className="modly-modal-scrollbar max-h-80 overflow-y-auto rounded-md border border-[var(--color-border)]">
            <ul className="text-sm">
              {resolution.items.map((item) => {
                const blockedReason = resolution.blocked.get(item.group);
                return (
                  <li key={`${item.group}:${item.key}`} className="border-b border-[var(--color-border)] px-4 py-2.5 last:border-b-0">
                    <div className="flex min-w-0 items-center gap-2">
                      <p className={`min-w-0 truncate font-medium ${blockedReason ? "text-[var(--color-muted-foreground)] line-through" : ""}`}>{item.name}</p>
                      {item.isNew && <span className="shrink-0 rounded-sm border border-[var(--color-primary)] px-1.5 text-[11px] font-semibold text-[var(--color-primary)]">New</span>}
                      {item.versionType !== "release" && <span className="shrink-0 rounded-sm border border-[var(--color-warning)] px-1.5 text-[11px] font-semibold capitalize text-[var(--color-warning)]">{item.versionType}</span>}
                    </div>
                    <p className="truncate text-xs text-[var(--color-muted-foreground)]">{item.isNew ? `Install ${item.toVersion ?? ""}` : `${item.fromVersion ?? "Unknown"} → ${item.toVersion ?? "Unknown"}`}{item.reason ? ` · ${item.reason}` : ""}</p>
                    {blockedReason && item === resolution.items.find((other) => other.group === item.group) && <p className="mt-1 text-xs text-[var(--color-destructive)]">{blockedReason}</p>}
                  </li>
                );
              })}
              {resolution.items.length === 0 && [...resolution.blocked.values()].map((reason) => <li key={reason} className="px-4 py-2.5 text-xs text-[var(--color-destructive)]">{reason}</li>)}
            </ul>
          </div>
        )}
        {activeJob && <p role="status" className="text-sm text-[var(--color-muted-foreground)]">Another mod change is running. See its status in Workers.</p>}
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!resolution || runnable.length === 0 || !instance || !!activeJob} onClick={applyAll}>{confirmLabel} ({runnable.length})</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function BulkRemoveDialog({ requests, instance, mods = [], onClose }: ChangePlanDialogProps) {
  const queryClient = useQueryClient();
  const activeJob = useModChangeJobLock((lock) => lock.activeJob);
  const [reviews, setReviews] = useState<Array<{ request: ChangeRequest; path: string; dependents: string[]; transitiveDependents: string[][] }>>([]);
  const [reviewedFingerprint, setReviewedFingerprint] = useState("");
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const prepare = async () => {
      try {
        const preview = await api.changes.previewBulkRemovals(requests);
        if (cancelled) return;
        setReviewedFingerprint(preview.fingerprint);
        setReviews(preview.items.map((item, index) => ({
          request: requests[index],
          path: item.oldFilePath,
          dependents: item.directDependents,
          transitiveDependents: item.transitiveDependents,
        })));
      } catch (cause) {
        if (!cancelled) setError(String(cause));
      } finally {
        if (!cancelled) setBusy(false);
      }
    };
    void prepare();
    return () => { cancelled = true; };
  }, [requests, instance?.id]);

  const removeAll = () => {
    const started = startModDeletionJob(reviews.map((review) => ({
      request: review.request,
      name: mods.find((mod) => mod.id === review.request.targetModId)?.metadata?.name ?? review.path.split(/[\\/]/).pop() ?? review.path,
    })), reviewedFingerprint, queryClient);
    if (started) onClose();
  };

  const name = (path: string) => path.split(/[\\/]/).pop() ?? path;
  const hasConflict = (review: (typeof reviews)[number]) => review.dependents.length > 0 || review.transitiveDependents.length > 0;
  const orderedReviews = [...reviews].sort((a, b) => Number(hasConflict(b)) - Number(hasConflict(a)));
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Review Mods To Remove</DialogTitle>
          <DialogDescription className="sr-only">Review selected mods and their dependencies before removal.</DialogDescription>
        </DialogHeader>
        {busy && <p role="status" className="text-sm text-[var(--color-muted-foreground)]">Checking files and dependencies...</p>}
        {error && <p role="alert" className="text-sm text-[var(--color-destructive)]">{error}</p>}
        {activeJob && <p role="status" className="text-sm text-[var(--color-muted-foreground)]">Another mod change is running. See its status in Workers.</p>}
        {reviews.length > 0 && (
          <ul className="modly-modal-scrollbar max-h-80 list-disc space-y-3 overflow-y-auto pl-7 pr-2">
            {orderedReviews.map((review, index) => {
              const mod = mods.find((item) => item.id === review.request.targetModId);
              const directDependents = [...new Set(review.dependents.map(name))];
              const indirectDependents = [...new Set(review.transitiveDependents.map((path) => name(path[path.length - 1])))].filter((item) => !directDependents.includes(item));
              return (
                <li key={review.request.targetModId ?? index} className="text-sm">
                  <strong className="block break-words">{mod?.metadata?.name ?? name(review.path)}</strong>
                  {(directDependents.length > 0 || indirectDependents.length > 0) && (
                    <div className="mt-2 flex items-start gap-2 text-xs text-[var(--color-destructive)]">
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                      <div className="min-w-0">
                        <p className="font-medium">Required by</p>
                        <ul className="mt-1 list-disc space-y-1 break-words pl-4">
                          {directDependents.map((item) => <li key={item}>{item}</li>)}
                          {indirectDependents.map((item) => <li key={item}>{item} (indirect)</li>)}
                        </ul>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button variant="destructive" disabled={busy || !!error || !!activeJob || !reviewedFingerprint || reviews.length !== requests.length} onClick={removeAll}>{requests.length === 1 ? "Remove mod" : `Remove all ${requests.length}`}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function SingleChangePlanDialog({ requests, instance, copyDestinationName, copySourceDisabled, onClose, onApplied }: ChangePlanDialogProps) {
  const queryClient = useQueryClient();
  const updateRunning = useModUpdateJob((job) => job.status === "running");
  const deletionRunning = useModDeletionJob((job) => job.status === "running");
  const [index, setIndex] = useState(0);
  const [plan, setPlan] = useState<ChangePlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [completed, setCompleted] = useState(0);
  const [lastBackup, setLastBackup] = useState<string | null>(null);
  const request = requests[index];
  const findings = useMemo(() => plan && instance ? changeFindings(plan, instance) : [], [plan, instance]);

  useEffect(() => {
    if (!request) return;
    if (updateRunning || deletionRunning) {
      if (plan) void api.changes.discard(plan.id);
      setPlan(null);
      setBusy(false);
      return;
    }
    let cancelled = false;
    setBusy(true);
    setError(null);
    api.changes.preview(request).then((result) => {
      if (cancelled) void api.changes.discard(result.id);
      else setPlan(result);
    }).catch((cause) => {
      if (!cancelled) setError(String(cause));
    }).finally(() => { if (!cancelled) setBusy(false); });
    return () => { cancelled = true; };
  }, [request, index, updateRunning, deletionRunning]);

  const close = () => {
    if (busy) return;
    if (plan) void api.changes.discard(plan.id);
    onClose();
  };
  const apply = async () => {
    if (!plan) return;
    if (!acquireModChangeJob("single", plan.candidate?.name ?? name(plan.oldFilePath ?? plan.newFilePath ?? "Mod"), plan.instanceId)) {
      setError("Another job is using this instance or the mod worker. Try again when it finishes.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await api.changes.apply(plan.id);
      if (!result.verified) throw new Error("Post-change verification did not complete.");
      setLastBackup(result.backupId);
      setCompleted((count) => count + 1);
      await queryClient.invalidateQueries();
      onApplied?.();
      setPlan(null);
      setIndex((current) => current + 1);
    } catch (cause) {
      setError(String(cause));
      setPlan(null);
    } finally {
      releaseModChangeJob("single");
      setBusy(false);
    }
  };
  const restore = async () => {
    if (!instance || !lastBackup) return;
    if (!acquireModChangeJob("single", "Restoring mod", instance.id)) {
      setError("Another job is using this instance or the mod worker. Try again when it finishes.");
      return;
    }
    setBusy(true);
    try {
      const result = await api.changes.restore(instance.id, lastBackup);
      if (!result.verified) throw new Error("Restore could not be verified.");
      await queryClient.invalidateQueries();
      setLastBackup(null);
      setError(result.warnings.join(" ") || null);
      onApplied?.();
    } catch (cause) { setError(String(cause)); }
    finally { releaseModChangeJob("single"); setBusy(false); }
  };
  const name = (path: string) => path.split(/[\\/]/).pop() ?? path;
  const failure = error ? describeApplyFailure(error) : null;

  return (
    <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{request ? copyDestinationName ? "Review copy" : `Review ${request.kind}` : "Changes complete"}</DialogTitle>
          <DialogDescription>
            {request ? copyDestinationName ? `Copy to ${copyDestinationName}. The source stays in place.${copySourceDisabled ? " The copy will be enabled." : ""}` : requests.length > 1 ? `${index + 1} of ${requests.length} changes` : "Check the mod before continuing." : `${completed} change${completed === 1 ? "" : "s"} applied.`}
          </DialogDescription>
        </DialogHeader>
        {busy && <p className="text-sm text-[var(--color-muted-foreground)]">{plan ? "Applying and rescanning…" : "Validating candidate and preparing review…"}</p>}
        {(updateRunning || deletionRunning) && <p role="status" className="text-sm text-[var(--color-muted-foreground)]">Another mod change is in progress. This review will refresh when it finishes.</p>}
        {error && <div role="alert" className="rounded-md border border-[var(--color-destructive)] p-3 text-sm text-[var(--color-destructive)]">{failure?.headline && <p className="mb-1 font-semibold">{failure.headline}</p>}{error}{completed > 0 && <p>{completed} earlier change(s) succeeded; review the pack before retrying.</p>}{(failure?.needsRecovery || (!failure?.headline && error.includes("Backup ID"))) && <p className="mt-2">Open Mods → Tools → Restore mod change to inspect the saved recovery point.</p>}</div>}
        {plan && <div className="space-y-3 text-sm">
          <div className="rounded-md border border-[var(--color-border)] p-3">
            <strong>{plan.candidate?.name ?? (plan.oldFilePath ? name(plan.oldFilePath) : "Mod")}</strong>
            {plan.candidate?.version && <p className="text-[var(--color-muted-foreground)]">Version {plan.candidate.version}</p>}
            {plan.oldFilePath && plan.newFilePath && <p className="text-[var(--color-muted-foreground)]">{name(plan.oldFilePath)} → {name(plan.newFilePath)}</p>}
            {plan.oldFilePath && !plan.newFilePath && <p className="text-[var(--color-muted-foreground)]">Remove {name(plan.oldFilePath)}</p>}
            {!plan.oldFilePath && plan.newFilePath && <p className="text-[var(--color-muted-foreground)]">Install {name(plan.newFilePath)}</p>}
          </div>
          {plan.directDependents.length > 0 && <p className="flex items-center gap-1 text-[var(--color-destructive)]"><AlertTriangle className="h-4 w-4 shrink-0" /> Needed by {plan.directDependents.map(name).join(", ")}</p>}
          {findings.length > 0 && <details className="text-[var(--color-destructive)]"><summary className="cursor-pointer">{findings.length} compatibility {findings.length === 1 ? "finding" : "findings"}</summary><ul className="mt-2 space-y-2 pl-4">{findings.map((finding) => <li key={finding.id}><strong>{finding.title}</strong>: {finding.detail}</li>)}</ul></details>}
          <details className="text-[var(--color-muted-foreground)]"><summary className="cursor-pointer">File and technical details</summary><div className="mt-2 space-y-1 break-all text-xs">{plan.oldFilePath && <p>Current: {plan.oldFilePath}</p>}{plan.newFilePath && <p>New: {plan.newFilePath}</p>}{plan.backupPath && <p>Backup: {plan.backupPath}</p>}{plan.sourceSha256 && <p>SHA-256: {plan.sourceSha256}</p>}{plan.candidate && <p>Manifest: {plan.candidate.modId ?? "unknown ID"} · {plan.candidate.loader} loader</p>}{plan.transitiveDependents.length > 0 && <p>Indirect dependents: {plan.transitiveDependents.map((path) => path.map(name).join(" → ")).join(", ")}</p>}</div></details>
        </div>}
        {!request && !error && <p className="flex items-center gap-2 text-sm"><CheckCircle2 className="h-4 w-4" />Pack files were rescanned and verified.</p>}
        <div className="flex justify-end gap-2"><Button variant="outline" disabled={busy} onClick={close}>{request ? "Cancel" : "Close"}</Button>{lastBackup && <Button variant="outline" disabled={busy || updateRunning || deletionRunning} onClick={restore}>Restore last change</Button>}{plan && <Button disabled={busy || updateRunning || deletionRunning} onClick={apply}>{copyDestinationName ? "Copy mod" : plan.kind === "update" ? "Update mod" : plan.kind === "remove" ? "Remove mod" : "Apply change"}</Button>}</div>
      </DialogContent>
    </Dialog>
  );
}
