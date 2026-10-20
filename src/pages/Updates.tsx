import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  Check,
  Download,
  ExternalLink,
  RefreshCw,
  ShieldAlert,
  X,
} from "lucide-react";
import { PageShell } from "@/components/layout/PageShell";
import { PageSearchBar } from "@/components/layout/PageSearchBar";
import { PageToolbar } from "@/components/layout/PageToolbar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ThemedSelect } from "@/components/ui/themed-select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { PlatformLinkButton } from "@/components/ui/platform-link-button";
import { Progress } from "@/components/ui/progress";
import { TableSkeleton } from "@/components/ui/skeleton";
import { SelectionCheckbox } from "@/components/ui/selection-checkbox";
import { useInstances } from "@/hooks/useInstances";
import { ChangePlanDialog } from "@/components/mods/ChangePlanDialog";
import {
  useConfirmUpdateMatch,
} from "@/hooks/useUpdates";
import { api } from "@/lib/api";
import { useAppStore } from "@/store/app";
import { useModUpdateJob } from "@/store/mod-update-job";
import type {
  UpdateCandidate,
  UpdateItemType,
  UpdateRow,
  UpdateStatus,
  UpdateTarget,
  ChangeRequest,
} from "@/lib/types";

type StatusFilter = "all" | UpdateStatus;
type CheckProgress = {
  active: boolean;
  current: number;
  total: number;
  fileName: string;
};

export function UpdatesPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const linkedPath = searchParams.get("mod");
  const linkedCrash = searchParams.get("crash");
  const { data: instances = [] } = useInstances();
  const { selectedInstanceId, setSelectedInstance } = useAppStore();
  const instanceId = selectedInstanceId ?? instances[0]?.id ?? null;
  const selectedInstance = instances.find((instance) => instance.id === instanceId) ?? null;
  const updateJobInstanceId = useModUpdateJob((job) => job.instanceId);
  const updateJobUpdatedRows = useModUpdateJob((job) => job.updatedRows);
  const updateRunning = useModUpdateJob((job) => job.status === "running" && job.instanceId === instanceId);
  const confirmMatch = useConfirmUpdateMatch();
  const cancelCheckRef = useRef(false);

  const [rows, setRows] = useState<UpdateRow[]>([]);
  const [lastCheckedAt, setLastCheckedAt] = useState<string | null>(null);
  const [checked, setChecked] = useState(false);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [activeRow, setActiveRow] = useState<UpdateRow | null>(null);
  const [checkProgress, setCheckProgress] = useState<CheckProgress>({
    active: false,
    current: 0,
    total: 0,
    fileName: "",
  });
  const [runError, setRunError] = useState<string | null>(null);
  const [linkedNotice, setLinkedNotice] = useState<string | null>(null);
  const [loadingSavedCheck, setLoadingSavedCheck] = useState(true);
  const [changeRequests, setChangeRequests] = useState<ChangeRequest[]>([]);

  const filteredRows = useMemo(() => {
    const query = search.trim().toLowerCase();
    return rows.filter((row) => {
      const matchesStatus = statusFilter === "all" || row.status === statusFilter;
      const matchesSearch =
        !query ||
        [
          row.fileName,
          row.filePath,
          row.currentVersion,
          row.latestVersion,
          row.projectUrl,
          row.message,
        ]
          .filter(Boolean)
          .some((value) => value!.toLowerCase().includes(query));
      return matchesStatus && matchesSearch;
    });
  }, [rows, search, statusFilter]);

  const selectedRows = useMemo(
    () => rows.filter((row) => selectedIds.has(row.itemId) && row.latestFile),
    [rows, selectedIds]
  );
  const counts = useMemo(() => {
    return {
      updates: rows.filter((row) => row.status === "updateAvailable").length,
      unknown: rows.filter((row) => row.status === "unknown").length,
      errors: rows.filter((row) => row.status === "error").length,
    };
  }, [rows]);

  useEffect(() => {
    let mounted = true;
    setRows([]);
    setLastCheckedAt(null);
    setChecked(false);
    setSelectedIds(new Set());
    setLoadingSavedCheck(true);
    if (!instanceId) {
      setLoadingSavedCheck(false);
      return;
    }

    api.updates
      .latest(instanceId)
      .then((saved) => {
        if (!mounted || !saved) return;
        const job = useModUpdateJob.getState();
        setRows(job.instanceId === instanceId ? mergeUpdatedRows(saved.rows, job.updatedRows) : saved.rows);
        setLastCheckedAt(saved.checkedAt);
        setChecked(true);
      })
      .catch((error) => {
        if (mounted) {
          setRunError(error instanceof Error ? error.message : String(error));
        }
      })
      .finally(() => {
        if (mounted) setLoadingSavedCheck(false);
      });

    return () => {
      mounted = false;
    };
  }, [instanceId]);

  useEffect(() => {
    if (updateJobInstanceId !== instanceId || updateJobUpdatedRows.length === 0) return;
    setRows((current) => mergeUpdatedRows(current, updateJobUpdatedRows));
  }, [instanceId, updateJobInstanceId, updateJobUpdatedRows]);

  useEffect(() => {
    if (!linkedPath || loadingSavedCheck) return;
    let cancelled = false;
    const row = rows.find((item) => item.filePath === linkedPath);
    setSearch(row?.fileName ?? linkedPath.split(/[\\/]/).pop() ?? linkedPath);
    const openLinked = async () => {
      if (linkedCrash) {
        if (!instanceId) {
          if (!cancelled) setLinkedNotice("Select the instance from the crash analysis before reviewing an update.");
          return;
        }
        setLinkedNotice("Checking the crash snapshot against the current pack...");
        try {
          if (!await api.crash.validate(instanceId, linkedCrash)) {
            if (!cancelled) setLinkedNotice("The crash snapshot is stale. Analyze the report again before reviewing an update.");
            return;
          }
        } catch {
          if (!cancelled) setLinkedNotice("Could not verify the crash snapshot. Analyze the report again before reviewing an update.");
          return;
        }
      }
      if (!cancelled) {
        if (row) setActiveRow(row);
        setLinkedNotice(row ? null : "No saved update result for this mod. Run Check Updates to look for a compatible release.");
      }
    };
    void openLinked().finally(() => {
      if (!cancelled) setSearchParams((params) => { params.delete("mod"); params.delete("crash"); return params; }, { replace: true });
    });
    return () => { cancelled = true; };
  }, [linkedPath, linkedCrash, instanceId, loadingSavedCheck, rows, setSearchParams]);

  const handleCheck = async () => {
    if (!instanceId || checkProgress.active || updateRunning) return;

    setLinkedNotice(null);
    cancelCheckRef.current = false;
    setRunError(null);
    setSelectedIds(new Set());

    let targets: UpdateTarget[] = [];
    try {
      targets = await api.updates.listTargets(instanceId);
    } catch (error) {
      setRunError(error instanceof Error ? error.message : String(error));
      return;
    }

    const nextRows: UpdateRow[] = [];
    setCheckProgress({
      active: true,
      current: 0,
      total: targets.length,
      fileName: targets[0]?.fileName ?? "",
    });

    for (let index = 0; index < targets.length; index += 1) {
      const target = targets[index];
      if (cancelCheckRef.current) {
        setCheckProgress({ active: false, current: 0, total: 0, fileName: "" });
        return;
      }
      setCheckProgress({
        active: true,
        current: index,
        total: targets.length,
        fileName: target.fileName,
      });
      try {
        nextRows.push(
          await api.updates.checkTarget({
            instanceId,
            itemId: target.itemId,
          })
        );
      } catch (error) {
        nextRows.push(buildErrorRow(target, error));
      }
    }

    if (!cancelCheckRef.current) {
      const saved = await api.updates.saveCheck(instanceId, nextRows);
      useModUpdateJob.setState({ updatedRows: [] });
      setRows(saved.rows);
      setLastCheckedAt(saved.checkedAt);
      setChecked(true);
    }
    setCheckProgress({ active: false, current: 0, total: 0, fileName: "" });
  };

  const handleCancelCheck = () => {
    cancelCheckRef.current = true;
  };

  const handleConfirm = (row: UpdateRow, candidate: UpdateCandidate) => {
    confirmMatch.mutate(
      {
        itemId: row.itemId,
        projectId: candidate.projectId,
        projectUrl: candidate.projectUrl,
      },
      {
        onSuccess: async () => {
          if (!instanceId) return;
          const updated = await api.updates.checkTarget({
            instanceId,
            itemId: row.itemId,
          });
          setRows((current) =>
            current.map((existing) => (existing.itemId === updated.itemId ? updated : existing))
          );
          setActiveRow(updated);
        },
      }
    );
  };

  const handleUpdateRows = (targets: UpdateRow[]) => {
    if (!instanceId) return;
    setActiveRow(null);
    setChangeRequests(targets.filter(canReplaceArtifact).map((row) => ({
      kind: "update", instanceId, targetModId: row.itemId,
      downloadUrl: row.latestFile!.url, fileName: row.latestFile!.fileName,
      expectedSha256: row.latestFile!.sha256, versionId: row.latestVersionId,
    })));
  };

  const toggleSelected = (row: UpdateRow, checked: boolean) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (checked) {
        next.add(row.itemId);
      } else {
        next.delete(row.itemId);
      }
      return next;
    });
  };

  const toggleAllVisible = (checked: boolean) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      filteredRows.filter(canReplaceArtifact).forEach((row) => {
        if (checked) next.add(row.itemId);
        else next.delete(row.itemId);
      });
      return next;
    });
  };

  return (
    <div className="flex flex-col gap-5">
      <PageShell
        title="Updates"
        description={
          rows.length > 0
            ? `${counts.updates} available, ${counts.unknown} unknown, ${counts.errors} errors${lastCheckedAt ? ` - last checked ${formatDateTime(lastCheckedAt)}` : ""}`
            : "Check selected-instance content against Modrinth"
        }
        controls={
          <>
            <ThemedSelect
              className="min-w-[11rem]"
              value={instanceId ?? ""}
              onValueChange={(value) => setSelectedInstance(value || null)}
              aria-label="Select instance"
              disabled={checkProgress.active}
              options={[{ value: "", label: "Select instance" }, ...instances.map((instance) => ({ value: instance.id, label: instance.name }))]}
            />
            <Button
              variant="outline"
              disabled={!selectedInstance || checkProgress.active || updateRunning}
              onClick={handleCheck}
            >
              <RefreshCw className={`h-4 w-4 ${checkProgress.active ? "animate-spin" : ""}`} />
              Check Updates
            </Button>
            {selectedRows.length > 0 && (
              <Button
                disabled={checkProgress.active || updateRunning}
                onClick={() => handleUpdateRows(selectedRows)}
              >
                <Download className="h-4 w-4" />
                Update Selected
              </Button>
            )}
          </>
        }
      />

      {runError && (
        <div className="rounded-md border border-red-900/50 bg-red-950/30 px-4 py-3 text-sm text-red-300">
          {runError}
        </div>
      )}
      {linkedNotice && <p role="status" className="rounded-md border border-[var(--color-border)] p-3 text-sm">{linkedNotice}</p>}

      <PageToolbar
        search={
          <PageSearchBar
            value={search}
            onChange={setSearch}
            placeholder="Search updates by file, version, source..."
            activityLabel="updates"
            activityContext={selectedInstance?.name}
          />
        }
        filters={
          <div className="flex flex-wrap items-center gap-2">
            <ThemedSelect
              className="min-w-[10rem]"
              value={statusFilter}
              onValueChange={(value) => setStatusFilter(value as StatusFilter)}
              aria-label="Filter update status"
              disabled={checkProgress.active}
              options={[{ value: "all", label: "All statuses" }, { value: "updateAvailable", label: "Update available" }, { value: "upToDate", label: "Up to date" }, { value: "unknown", label: "Unknown" }, { value: "error", label: "Error" }]}
            />
            <span className="text-sm text-[var(--color-muted-foreground)]">
              {filteredRows.length} of {rows.length} shown
            </span>
          </div>
        }
      />

      <UpdatesTable
        rows={filteredRows}
        loading={loadingSavedCheck}
        checked={checked}
        selectedIds={selectedIds}
        busy={checkProgress.active || updateRunning}
        onToggle={toggleSelected}
        onToggleAll={toggleAllVisible}
        onConfirm={handleConfirm}
        onOpenDetails={setActiveRow}
      />

      <UpdateDetailsDialog
        row={activeRow}
        onClose={() => setActiveRow(null)}
        onConfirm={handleConfirm}
        onUpdate={(row) => handleUpdateRows([row])}
      />
      {changeRequests.length > 0 && <ChangePlanDialog requests={changeRequests} updateRows={rows} instance={selectedInstance} onClose={() => { setChangeRequests([]); setSelectedIds(new Set()); setActiveRow(null); }} />}

      <ProgressOverlay
        open={checkProgress.active}
        title="Checking updates"
        description="Looking up compatible Modrinth versions for the selected instance."
        current={checkProgress.current}
        total={checkProgress.total}
        fileName={checkProgress.fileName}
        cancelLabel="Cancel Check"
        onCancel={handleCancelCheck}
      />

    </div>
  );
}

function UpdatesTable({
  rows,
  loading,
  checked,
  selectedIds,
  busy,
  onToggle,
  onToggleAll,
  onConfirm,
  onOpenDetails,
}: {
  rows: UpdateRow[];
  loading: boolean;
  checked: boolean;
  selectedIds: Set<string>;
  busy: boolean;
  onToggle: (row: UpdateRow, checked: boolean) => void;
  onToggleAll: (checked: boolean) => void;
  onConfirm: (row: UpdateRow, candidate: UpdateCandidate) => void;
  onOpenDetails: (row: UpdateRow) => void;
}) {
  const selectableRows = rows.filter(canReplaceArtifact);
  const selectedVisibleCount = selectableRows.filter((row) => selectedIds.has(row.itemId)).length;
  const selectionState = selectedVisibleCount === 0 ? "empty" : selectedVisibleCount === selectableRows.length ? "checked" : "partial";

  if (loading) {
    return <TableSkeleton columns={5} />;
  }

  if (rows.length === 0) {
    return (
      <div className="flex h-52 flex-col items-center justify-center gap-2 rounded-lg border border-[var(--color-border)] text-[var(--color-muted-foreground)]">
        <ShieldAlert className="h-5 w-5" />
        <p>{checked ? "No update rows match the current filters." : "Choose an instance and run an update check."}</p>
      </div>
    );
  }

  return (
    <div className="overflow-hidden rounded-lg border border-[var(--color-border)]">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-[var(--color-border)] bg-[var(--color-muted)]">
            <th className="w-12 px-1 py-1 text-left font-medium">
              <SelectionCheckbox
                state={selectionState}
                aria-label="Select all available updates shown"
                disabled={selectableRows.length === 0 || busy}
                onClick={() => onToggleAll(selectionState !== "checked")}
              />
            </th>
            <th className="px-4 py-3 text-left font-medium">Content</th>
            <th className="px-4 py-3 text-left font-medium">Version</th>
            <th className="px-4 py-3 text-left font-medium">Status</th>
            <th className="px-4 py-3 text-left font-medium">Source</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const selectable = canReplaceArtifact(row);
            return (
              <tr
                key={`${row.itemType}-${row.itemId}`}
                className={`cursor-pointer border-b border-[var(--color-border)]/50 ${selectedIds.has(row.itemId) ? "bg-[var(--color-primary)]/10 hover:bg-[var(--color-primary)]/15" : "hover:bg-[var(--color-muted)]/50"}`}
                onClick={() => onOpenDetails(row)}
              >
                <td className="px-1 py-1 align-middle" onClick={(event) => event.stopPropagation()}>
                  <SelectionCheckbox
                    state={selectedIds.has(row.itemId) ? "checked" : "empty"}
                    aria-label={`Select ${row.fileName}`}
                    disabled={!selectable || busy}
                    onClick={() => onToggle(row, !selectedIds.has(row.itemId))}
                  />
                </td>
                <td className="px-4 py-3 align-top">
                  <div className="flex flex-col gap-1">
                    <div className="flex items-center gap-2">
                      <span className="font-medium">{row.fileName}</span>
                      <Badge variant="secondary">{formatItemType(row.itemType)}</Badge>
                    </div>
                    <span className="max-w-[360px] truncate text-xs text-[var(--color-muted-foreground)]">
                      {row.filePath}
                    </span>
                    {row.matchConfidence === "candidate" && row.candidates[0] && (
                      <button
                        type="button"
                        className="mt-1 flex w-fit items-center gap-1 text-xs text-[var(--color-primary)] hover:underline"
                        onClick={(event) => {
                          event.stopPropagation();
                          onConfirm(row, row.candidates[0]);
                        }}
                      >
                        <Check className="h-3 w-3" />
                        Confirm {row.candidates[0].title}
                      </button>
                    )}
                    {row.message && (
                      <span className="text-xs text-[var(--color-muted-foreground)]">{row.message}</span>
                    )}
                  </div>
                </td>
                <td className="px-4 py-3 align-top">
                  <div className="flex flex-col gap-1">
                    <span>{row.currentVersion || "Unknown"}</span>
                    <span className="text-xs text-[var(--color-muted-foreground)]">
                      Latest: {row.latestVersion || "Unknown"}
                    </span>
                    {row.releaseDate && (
                      <span className="text-xs text-[var(--color-muted-foreground)]">
                        {formatDate(row.releaseDate)}
                      </span>
                    )}
                  </div>
                </td>
                <td className="px-4 py-3 align-top">
                  <Badge variant={statusVariant(row.status)}>{formatStatus(row.status)}</Badge>
                </td>
                <td className="px-4 py-3 align-top">
                  <div className="flex items-center gap-2">
                    <span>{row.source}</span>
                    <PlatformLinkButton url={row.projectUrl} />
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function UpdateDetailsDialog({
  row,
  onClose,
  onConfirm,
  onUpdate,
}: {
  row: UpdateRow | null;
  onClose: () => void;
  onConfirm: (row: UpdateRow, candidate: UpdateCandidate) => void;
  onUpdate: (row: UpdateRow) => void;
}) {
  const canUpdate = row ? canReplaceArtifact(row) : false;

  return (
    <Dialog open={!!row} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-2xl">
        {row && (
          <>
            <DialogHeader>
              <div className="flex items-start justify-between gap-3 pr-8">
                <div>
                  <DialogTitle>{row.fileName}</DialogTitle>
                  <DialogDescription>
                    {formatItemType(row.itemType)} update details from {row.source}
                  </DialogDescription>
                </div>
                <div className="flex shrink-0 gap-2">
                  {row.projectUrl && (
                    <Button variant="outline" size="sm" asChild>
                      <a href={row.projectUrl} target="_blank" rel="noreferrer">
                        <ExternalLink className="h-4 w-4" />
                        View
                      </a>
                    </Button>
                  )}
                  <Button
                    size="sm"
                    disabled={!canUpdate}
                    onClick={() => onUpdate(row)}
                  >
                    <Download className="h-4 w-4" />
                    Update
                  </Button>
                </div>
              </div>
            </DialogHeader>

            <div className="grid gap-3 text-sm sm:grid-cols-2">
              <Detail label="Current" value={row.currentVersion || "Unknown"} />
              <Detail label="Latest compatible" value={row.latestVersion || "Unknown"} />
              <Detail label="Status" value={formatStatus(row.status)} />
              <Detail label="Match" value={formatMatch(row)} />
              <Detail label="Released" value={row.releaseDate ? formatDate(row.releaseDate) : "Unknown"} />
              <Detail label="File" value={row.filePath} wide />
            </div>

            {row.matchConfidence === "candidate" && row.candidates.length > 0 && (
              <div className="rounded-md border border-[var(--color-border)] p-3">
                <p className="mb-2 text-sm font-medium">Candidate match</p>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-sm text-[var(--color-muted-foreground)]">
                    {row.candidates[0].title}
                  </span>
                  <Button size="sm" variant="outline" onClick={() => onConfirm(row, row.candidates[0])}>
                    <Check className="h-4 w-4" />
                    Confirm
                  </Button>
                </div>
              </div>
            )}

            <div>
              <p className="mb-2 text-sm font-medium">Changelog</p>
              <div className="max-h-72 overflow-auto rounded-md border border-[var(--color-border)] bg-[var(--color-background)] p-3 text-sm leading-6 text-[var(--color-muted-foreground)]">
                {row.changelog?.trim() || "No changelog was provided for this compatible version."}
              </div>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Detail({ label, value, wide = false }: { label: string; value: string; wide?: boolean }) {
  return (
    <div className={wide ? "sm:col-span-2" : ""}>
      <p className="text-xs uppercase text-[var(--color-muted-foreground)]">{label}</p>
      <p className="mt-1 break-all text-[var(--color-foreground)]">{value}</p>
    </div>
  );
}

function ProgressOverlay({
  open,
  title,
  description,
  current,
  total,
  fileName,
  cancelLabel,
  onCancel,
}: {
  open: boolean;
  title: string;
  description: string;
  current: number;
  total: number;
  fileName: string;
  cancelLabel?: string;
  onCancel?: () => void;
}) {
  if (!open) return null;
  const completed = total === 0 ? 0 : Math.min(current + 1, total);
  const value = total === 0 ? 0 : Math.round((completed / total) * 100);

  return (
    <div className="fixed inset-0 z-[80] grid place-items-center bg-black/75 p-4">
      <div className="w-full max-w-md rounded-lg border border-[var(--color-border)] bg-[var(--color-card)] p-5 shadow-xl">
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">{title}</h2>
            <p className="mt-1 text-sm text-[var(--color-muted-foreground)]">{description}</p>
          </div>
          {onCancel && (
            <Button variant="ghost" size="icon" onClick={onCancel} aria-label={cancelLabel}>
              <X className="h-4 w-4" />
            </Button>
          )}
        </div>
        <div className="space-y-3">
          <Progress value={value} />
          <div className="flex justify-between gap-3 text-sm">
            <span className="min-w-0 truncate text-[var(--color-foreground)]">{fileName || "Preparing..."}</span>
            <span className="shrink-0 text-[var(--color-muted-foreground)]">
              {completed} / {total}
            </span>
          </div>
          {onCancel && (
            <Button variant="outline" className="w-full" onClick={onCancel}>
              {cancelLabel}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

function buildErrorRow(target: UpdateTarget, error: unknown): UpdateRow {
  return {
    itemId: target.itemId,
    itemType: target.itemType,
    fileName: target.fileName,
    filePath: "",
    currentVersion: null,
    latestVersion: null,
    latestVersionId: null,
    source: "Modrinth",
    projectId: null,
    projectUrl: null,
    releaseDate: null,
    status: "error",
    matchConfidence: "unknown",
    confirmed: false,
    candidates: [],
    latestFile: null,
    changelog: null,
    message: error instanceof Error ? error.message : String(error),
  };
}

function formatItemType(value: UpdateItemType) {
  const labels: Record<UpdateItemType, string> = {
    mod: "Mod",
  };
  return labels[value];
}

function formatStatus(value: UpdateStatus) {
  const labels: Record<UpdateStatus, string> = {
    updateAvailable: "Update available",
    upToDate: "Up to date",
    unknown: "Unknown",
    error: "Error",
  };
  return labels[value];
}

function mergeUpdatedRows(rows: UpdateRow[], updatedRows: UpdateRow[]) {
  const updatedById = new Map(updatedRows.map((row) => [row.itemId, row]));
  return rows.map((row) => updatedById.get(row.itemId) ?? row);
}

function canReplaceArtifact(row: UpdateRow) {
  return (
    row.status === "updateAvailable" &&
    !!row.latestFile &&
    !!row.latestVersionId &&
    !!row.projectId &&
    row.matchConfidence === "exact" &&
    row.confirmed &&
    row.itemType === "mod"
  );
}

function formatMatch(row: UpdateRow) {
  if (row.matchConfidence === "exact") return row.confirmed ? "Exact, confirmed" : "Exact";
  if (row.matchConfidence === "candidate") return "Candidate";
  return "Unknown";
}

function statusVariant(value: UpdateStatus) {
  if (value === "updateAvailable") return "warning";
  if (value === "upToDate") return "success";
  if (value === "error") return "destructive";
  return "secondary";
}

function formatDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(date);
}

function formatDateTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}
