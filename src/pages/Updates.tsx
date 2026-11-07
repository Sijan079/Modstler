import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronDown,
  ChevronRight,
  Download,
  ExternalLink,
  Filter,
  ListX,
  RefreshCw,
  ShieldAlert,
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
import { Tooltip } from "@/components/ui/tooltip";
import { TableSkeleton } from "@/components/ui/skeleton";
import { SelectionCheckbox } from "@/components/ui/selection-checkbox";
import { useInstances } from "@/hooks/useInstances";
import { useMods } from "@/hooks/useMods";
import { useSessionPageState } from "@/hooks/useSessionPageState";
import { ChangePlanDialog } from "@/components/mods/ChangePlanDialog";
import {
  useConfirmUpdateMatch,
} from "@/hooks/useUpdates";
import { api } from "@/lib/api";
import { useAppStore } from "@/store/app";
import { useModUpdateJob } from "@/store/mod-update-job";
import { useModChangeJobLock } from "@/store/mod-change-job-lock";
import { startUpdateCheckJob, useUpdateCheckJob } from "@/store/update-check-job";
import { normalizeSourceUrl } from "@/lib/mod-source-url";
import { readTableColumnWidths, saveTableColumnWidths } from "@/lib/table-column-widths";
import type {
  ModFile,
  UpdateCandidate,
  UpdateItemType,
  UpdateRow,
  UpdateStatus,
  ChangeRequest,
} from "@/lib/types";

type StatusFilter = "all" | UpdateStatus;
type UpdateSort = "priority" | "name" | "latest";
const updatesPageSize = 25;
const statusPriority: Record<UpdateStatus, number> = { updateAvailable: 0, error: 1, upToDate: 2, unknown: 3 };
const minimumColumnWidths = [48, 180, 115, 120, 70, 60];
const columnWidthsKey = "modly:table-widths:updates:v1";
const updateColumns = [
  { label: "Content", width: "w-[40%]" },
  { label: "Version", width: "w-[18%]" },
  { label: "Status", width: "w-[20%]" },
  { label: "Link", width: "w-[10%]" },
];

function resizeUpdateColumns(widths: number[], index: number, delta: number): number[] {
  const next = [...widths];
  const neighbors = [...Array.from({ length: 4 - index }, (_, offset) => index + offset + 1), ...Array.from({ length: index - 1 }, (_, offset) => index - offset - 1)];
  const minChange = Math.min(0, minimumColumnWidths[index] - widths[index]);
  const maxChange = neighbors.reduce((space, neighbor) => space + Math.max(0, widths[neighbor] - minimumColumnWidths[neighbor]), 0);
  const change = Math.max(minChange, Math.min(delta, maxChange));
  next[index] += change;
  if (change < 0) {
    next[neighbors[0]] -= change;
  } else {
    let remaining = change;
    for (const neighbor of neighbors) {
      const taken = Math.min(remaining, Math.max(0, next[neighbor] - minimumColumnWidths[neighbor]));
      next[neighbor] -= taken;
      remaining -= taken;
      if (remaining === 0) break;
    }
  }
  return next;
}

export function UpdatesPage() {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const linkedPath = searchParams.get("mod");
  const linkedCrash = searchParams.get("crash");
  const { data: instances = [] } = useInstances();
  const { selectedInstanceId, setSelectedInstance } = useAppStore();
  const instanceId = selectedInstanceId ?? instances[0]?.id ?? null;
  const selectedInstance = instances.find((instance) => instance.id === instanceId) ?? null;
  const { data: mods = [] } = useMods(instanceId);
  const checkJob = useUpdateCheckJob();
  const activeModChangeJob = useModChangeJobLock((job) => job.activeJob);
  const updateJobInstanceId = useModUpdateJob((job) => job.instanceId);
  const updateJobUpdatedRows = useModUpdateJob((job) => job.updatedRows);
  const confirmMatch = useConfirmUpdateMatch();
  const checkRunning = checkJob.status === "running" && checkJob.instanceId === instanceId;

  const [rows, setRows] = useState<UpdateRow[]>([]);
  const [lastCheckedAt, setLastCheckedAt] = useState<string | null>(null);
  const [lastCheckedInstanceId, setLastCheckedInstanceId] = useState<string | null>(null);
  const [checked, setChecked] = useState(false);
  const [search, setSearch] = useSessionPageState("updates.search", "");
  const [statusFilter, setStatusFilter] = useSessionPageState<StatusFilter>("updates.status", "all");
  const [sort, setSort] = useSessionPageState<UpdateSort>("updates.sort", "priority");
  const [page, setPage] = useState(1);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [activeRow, setActiveRow] = useState<UpdateRow | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [linkedNotice, setLinkedNotice] = useState<string | null>(null);
  const [loadingSavedCheck, setLoadingSavedCheck] = useState(true);
  const [changeRequests, setChangeRequests] = useState<ChangeRequest[]>([]);
  const sourceByModId = useMemo(
    () => new Map(mods.map((mod) => [mod.id, installedSource(mod)])),
    [mods]
  );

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
          sourceByModId.get(row.itemId)?.url,
          sourceByModId.get(row.itemId)?.label,
          row.message,
        ]
          .filter(Boolean)
          .some((value) => value!.toLowerCase().includes(query));
      return matchesStatus && matchesSearch;
    }).sort((a, b) => {
      if (sort === "name") return a.fileName.localeCompare(b.fileName, undefined, { numeric: true });
      if (sort === "latest") return (Date.parse(b.releaseDate ?? "") || 0) - (Date.parse(a.releaseDate ?? "") || 0) || a.fileName.localeCompare(b.fileName, undefined, { numeric: true });
      return statusPriority[a.status] - statusPriority[b.status];
    });
  }, [rows, search, statusFilter, sort, sourceByModId]);
  const pageCount = Math.max(1, Math.ceil(filteredRows.length / updatesPageSize));
  const currentPage = Math.min(page, pageCount);
  const pageRows = filteredRows.slice((currentPage - 1) * updatesPageSize, currentPage * updatesPageSize);

  const selectedRows = useMemo(
    () => rows.filter((row) => selectedIds.has(row.itemId) && row.latestFile),
    [rows, selectedIds]
  );
  const updatableRows = useMemo(() => rows.filter(canReplaceArtifact), [rows]);
  const availableCount = useMemo(() => rows.filter((row) => row.status === "updateAvailable").length, [rows]);

  useEffect(() => { setPage(1); }, [search, statusFilter, sort, instanceId]);
  useEffect(() => { setPage((current) => Math.min(current, pageCount)); }, [pageCount]);

  useEffect(() => {
    let mounted = true;
    setRows([]);
    setLastCheckedAt(null);
    setLastCheckedInstanceId(null);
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
        if (!mounted) return;
        const check = useUpdateCheckJob.getState();
        const latest = check.instanceId === instanceId && check.saved && (!saved || check.saved.checkedAt >= saved.checkedAt) ? check.saved : saved;
        if (!latest) return;
        const job = useModUpdateJob.getState();
        setRows(job.instanceId === instanceId ? mergeUpdatedRows(latest.rows, job.updatedRows) : latest.rows);
        setLastCheckedAt(latest.checkedAt);
        setLastCheckedInstanceId(instanceId);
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
    if (checkJob.instanceId !== instanceId || !checkJob.saved) return;
    setRows(checkJob.saved.rows);
    setLastCheckedAt(checkJob.saved.checkedAt);
    setLastCheckedInstanceId(instanceId);
    setChecked(true);
  }, [checkJob.instanceId, checkJob.saved, instanceId]);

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

  const handleCheck = () => {
    if (!instanceId || !selectedInstance || activeModChangeJob) return;
    setLinkedNotice(null);
    setRunError(null);
    setSelectedIds(new Set());
    if (!startUpdateCheckJob(instanceId, selectedInstance.name, queryClient)) {
      setRunError("Another mod change is running. See its status in Workers.");
    }
  };

  const handleConfirm = (row: UpdateRow, candidate: UpdateCandidate) => {
    if (activeModChangeJob) return;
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
    if (!instanceId || activeModChangeJob) return;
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
      pageRows.filter(canReplaceArtifact).forEach((row) => {
        if (checked) next.add(row.itemId);
        else next.delete(row.itemId);
      });
      return next;
    });
  };

  return (
    <div className="flex flex-col gap-5">
      <PageShell
        title={
          <span className="flex flex-wrap items-center gap-3">
            <ThemedSelect
              appearance="heading"
              value={instanceId ?? ""}
              onValueChange={(value) => setSelectedInstance(value || null)}
              aria-label="Select instance"
              disabled={instances.length === 0}
              placeholder="Select instance"
              options={instances.map((instance) => ({ value: instance.id, label: instance.name }))}
            />
            {lastCheckedAt && lastCheckedInstanceId === instanceId && (
              <Tooltip content={`${availableCount} update${availableCount === 1 ? "" : "s"} available\nLast checked: ${formatLastChecked(lastCheckedAt)}`}>
                <span tabIndex={0} aria-label={`${availableCount} update${availableCount === 1 ? "" : "s"} available, last checked ${formatLastChecked(lastCheckedAt)}`} className={`inline-flex items-center rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] ${availableCount > 0 ? "text-amber-400" : "text-emerald-400"}`}>
                  <CheckCircle2 aria-hidden="true" className="h-5 w-5" />
                </span>
              </Tooltip>
            )}
          </span>
        }
        controls={
          <>
            {updatableRows.length > 0 && (
              <Button
                variant="ghost"
                className="bg-transparent hover:bg-transparent hover:text-[var(--color-primary)]"
                disabled={!!activeModChangeJob}
                onClick={() => handleUpdateRows(updatableRows)}
              >
                <Download className="h-4 w-4" />
                Update all ({updatableRows.length})
              </Button>
            )}
            <Button
              variant="ghost"
              className="bg-transparent hover:bg-transparent hover:text-[var(--color-primary)]"
              disabled={!selectedInstance || !!activeModChangeJob}
              onClick={handleCheck}
            >
              <RefreshCw className={`h-4 w-4 ${checkRunning ? "animate-spin" : ""}`} />
              Check Updates
            </Button>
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
          <div className="flex min-h-11 min-w-[12rem] max-w-lg flex-1 items-center gap-2">
            <PageSearchBar
              value={search}
              onChange={setSearch}
              placeholder="Search updates by file, version, source..."
              activityLabel="updates"
              activityContext={selectedInstance?.name}
              clearable
            />
            <UpdateFilters status={statusFilter} onStatusChange={setStatusFilter} sort={sort} onSortChange={setSort} disabled={!instanceId} />
          </div>
        }
        filters={selectedRows.length > 0 ? (
          <>
            <Tooltip content="Clear selection">
              <Button variant="ghost" size="icon" className="h-11 w-11 bg-transparent text-[var(--color-muted-foreground)] hover:bg-transparent hover:text-[var(--color-primary)]" aria-label={`Clear selection of ${selectedIds.size} mod${selectedIds.size === 1 ? "" : "s"}`} onClick={() => setSelectedIds(new Set())}>
                <span aria-hidden="true" className="relative inline-flex h-5 w-5">
                  <ListX className="h-4 w-4" />
                  <span className="absolute left-3 top-3 whitespace-nowrap font-mono text-[10px] font-semibold leading-none tracking-tight">{selectedIds.size}</span>
                </span>
              </Button>
            </Tooltip>
            <Tooltip content={`Update ${selectedRows.length} selected mod${selectedRows.length === 1 ? "" : "s"}`}>
              <Button variant="ghost" size="icon" className="h-11 w-11 bg-transparent text-[var(--color-muted-foreground)] hover:bg-transparent hover:text-[var(--color-primary)]" disabled={!!activeModChangeJob} aria-label={`Update ${selectedRows.length} selected mod${selectedRows.length === 1 ? "" : "s"}`} onClick={() => handleUpdateRows(selectedRows)}>
                <Download aria-hidden="true" className="h-4 w-4" />
              </Button>
            </Tooltip>
          </>
        ) : undefined}
      />

      <UpdatesTable
        rows={pageRows}
        filteredCount={filteredRows.length}
        totalCount={rows.length}
        page={currentPage}
        pageSize={updatesPageSize}
        pageCount={pageCount}
        onPageChange={setPage}
        sourceByModId={sourceByModId}
        loading={loadingSavedCheck}
        checked={checked}
        selectedIds={selectedIds}
        busy={!!activeModChangeJob}
        onToggle={toggleSelected}
        onToggleAll={toggleAllVisible}
        onConfirm={handleConfirm}
        onOpenDetails={setActiveRow}
        onUpdate={(row) => handleUpdateRows([row])}
      />

      <UpdateDetailsDialog
        row={activeRow}
        busy={!!activeModChangeJob}
        onClose={() => setActiveRow(null)}
        onConfirm={handleConfirm}
        onUpdate={(row) => handleUpdateRows([row])}
      />
      {changeRequests.length > 0 && <ChangePlanDialog requests={changeRequests} updateRows={rows} mods={mods} instance={selectedInstance} onClose={() => { setChangeRequests([]); setSelectedIds(new Set()); setActiveRow(null); }} />}

    </div>
  );
}

function UpdatesTable({
  rows,
  filteredCount,
  totalCount,
  page,
  pageSize,
  pageCount,
  onPageChange,
  sourceByModId,
  loading,
  checked,
  selectedIds,
  busy,
  onToggle,
  onToggleAll,
  onConfirm,
  onOpenDetails,
  onUpdate,
}: {
  rows: UpdateRow[];
  filteredCount: number;
  totalCount: number;
  page: number;
  pageSize: number;
  pageCount: number;
  onPageChange: (page: number) => void;
  sourceByModId: Map<string, { label: string; url: string | null }>;
  loading: boolean;
  checked: boolean;
  selectedIds: Set<string>;
  busy: boolean;
  onToggle: (row: UpdateRow, checked: boolean) => void;
  onToggleAll: (checked: boolean) => void;
  onConfirm: (row: UpdateRow, candidate: UpdateCandidate) => void;
  onOpenDetails: (row: UpdateRow) => void;
  onUpdate: (row: UpdateRow) => void;
}) {
  const tableRef = useRef<HTMLTableElement>(null);
  const resizeDrag = useRef<{ index: number; startX: number; widths: number[] } | null>(null);
  const lastWidths = useRef<number[] | null>(null);
  const [columnWidths, setColumnWidths] = useState<number[] | null>(() => readTableColumnWidths(columnWidthsKey, minimumColumnWidths.length));
  const measuredWidths = () => Array.from(tableRef.current?.querySelectorAll("thead th") ?? [], (header) => header.getBoundingClientRect().width);
  const applyResize = (widths: number[], index: number, delta: number) => {
    const next = resizeUpdateColumns(widths, index, delta);
    const total = next.reduce((sum, width) => sum + width, 0);
    lastWidths.current = next.map((width) => width / total * 100);
    setColumnWidths(lastWidths.current);
  };
  const startResize = (index: number, event: PointerEvent<HTMLButtonElement>) => {
    const widths = measuredWidths();
    if (widths.length !== minimumColumnWidths.length) return;
    lastWidths.current = null;
    resizeDrag.current = { index, startX: event.clientX, widths };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.preventDefault();
  };
  const moveResize = (event: PointerEvent<HTMLButtonElement>) => {
    const drag = resizeDrag.current;
    if (drag) applyResize(drag.widths, drag.index, event.clientX - drag.startX);
  };
  const stopResize = (event: PointerEvent<HTMLButtonElement>) => {
    saveTableColumnWidths(columnWidthsKey, lastWidths.current);
    resizeDrag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const resizeWithKeyboard = (index: number, event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const widths = measuredWidths();
    if (widths.length !== minimumColumnWidths.length) return;
    event.preventDefault();
    applyResize(widths, index, event.key === "ArrowRight" ? 16 : -16);
    saveTableColumnWidths(columnWidthsKey, lastWidths.current);
  };
  const selectableRows = rows.filter(canReplaceArtifact);
  const selectedVisibleCount = selectableRows.filter((row) => selectedIds.has(row.itemId)).length;
  const selectionState = selectedVisibleCount === 0 ? "empty" : selectedVisibleCount === selectableRows.length ? "checked" : "partial";
  const firstItem = filteredCount === 0 ? 0 : (page - 1) * pageSize + 1;
  const lastItem = Math.min(page * pageSize, filteredCount);
  const firstPage = Math.max(1, page - 2);
  const lastPage = Math.min(pageCount, page + 2);
  const visiblePages = Array.from({ length: lastPage - firstPage + 1 }, (_, index) => firstPage + index);
  const footer = (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--color-border)] px-4 py-3 text-sm">
      <span className="text-[var(--color-muted-foreground)]">
        {firstItem}–{lastItem} of {filteredCount} updates{filteredCount !== totalCount ? ` (${totalCount} total)` : ""}
      </span>
      <nav className="flex max-w-full items-center gap-0.5 overflow-x-auto" aria-label="Update table pages">
        <button type="button" className="flex h-11 w-11 items-center justify-center rounded-md bg-transparent text-[var(--color-muted-foreground)] hover:text-[var(--color-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] disabled:opacity-40" disabled={page <= 1} onClick={() => onPageChange(page - 1)} aria-label="Previous page"><ChevronLeft aria-hidden="true" className="h-4 w-4" /></button>
        {visiblePages.map((number) => (
          <button key={number} type="button" className={`h-11 min-w-11 rounded-md bg-transparent px-1 font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] ${number === page ? "text-[var(--color-primary)]" : "text-[var(--color-muted-foreground)] hover:text-[var(--color-primary)]"}`} onClick={() => onPageChange(number)} aria-label={`Page ${number}`} aria-current={number === page ? "page" : undefined}>{number}</button>
        ))}
        <button type="button" className="flex h-11 w-11 items-center justify-center rounded-md bg-transparent text-[var(--color-muted-foreground)] hover:text-[var(--color-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] disabled:opacity-40" disabled={page >= pageCount} onClick={() => onPageChange(page + 1)} aria-label="Next page"><ChevronRight aria-hidden="true" className="h-4 w-4" /></button>
      </nav>
    </div>
  );

  if (loading) {
    return <TableSkeleton columns={6} />;
  }

  if (rows.length === 0) {
    return (
      <div className="rounded-lg border border-[var(--color-border)]">
        <div className="flex h-52 flex-col items-center justify-center gap-2 text-[var(--color-muted-foreground)]">
          <ShieldAlert className="h-5 w-5" />
          <p>{checked ? "No update rows match the current filters." : "Choose an instance and run an update check."}</p>
        </div>
        {footer}
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-[var(--color-border)]">
      <div className="overflow-x-auto">
      <table ref={tableRef} className="w-full min-w-[600px] table-fixed text-sm">
        {columnWidths && <colgroup>{columnWidths.map((width, index) => <col key={index} style={{ width: `${width}%` }} />)}</colgroup>}
        <thead>
          <tr className="border-b border-[var(--color-border)] bg-[var(--color-muted)]">
            <th className={`${columnWidths ? "" : "w-12"} px-1 py-1 text-left font-medium`}>
              <SelectionCheckbox
                state={selectionState}
                aria-label="Select all available updates shown"
                disabled={selectableRows.length === 0 || busy}
                onClick={() => onToggleAll(selectionState !== "checked")}
              />
            </th>
            {updateColumns.map((column, index) => (
              <th key={column.label} scope="col" className={`relative px-4 py-3 text-left font-medium ${columnWidths ? "" : column.width}`}>
                {column.label}
                <button type="button" className="group/resize absolute inset-y-0 -right-2 z-10 w-5 cursor-col-resize touch-none focus-visible:outline-none" aria-label={`Resize ${column.label} column`} aria-keyshortcuts="ArrowLeft ArrowRight" onPointerDown={(event) => startResize(index + 1, event)} onPointerMove={moveResize} onPointerUp={stopResize} onPointerCancel={stopResize} onKeyDown={(event) => resizeWithKeyboard(index + 1, event)}>
                  <span aria-hidden="true" className="absolute inset-y-0 right-2 w-px bg-[var(--color-muted-foreground)]/60 group-hover/resize:bg-[var(--color-primary)] group-focus-visible/resize:bg-[var(--color-primary)]" />
                </button>
              </th>
            ))}
            <th className={`${columnWidths ? "" : "w-14"} px-2 py-3`}><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const selectable = canReplaceArtifact(row);
            const website = sourceByModId.get(row.itemId);
            return (
              <tr
                key={`${row.itemType}-${row.itemId}`}
                className={`group cursor-pointer border-b border-[var(--color-border)]/50 ${selectedIds.has(row.itemId) ? "bg-[var(--color-primary)]/10 hover:bg-[var(--color-primary)]/15" : "hover:bg-[var(--color-muted)]/50"}`}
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
                <td className="overflow-hidden px-4 py-3 align-middle">
                  <div className="flex flex-col gap-1">
                    <span className="truncate font-medium">{row.fileName}</span>
                    {row.matchConfidence === "candidate" && row.candidates[0] && (
                      <button
                        type="button"
                        disabled={busy}
                        className="mt-1 flex max-w-full items-center gap-1 overflow-hidden text-xs text-[var(--color-primary)] hover:underline"
                        onClick={(event) => {
                          event.stopPropagation();
                          onConfirm(row, row.candidates[0]);
                        }}
                      >
                        <Check className="h-3 w-3 shrink-0" />
                        <span className="truncate">Confirm {row.candidates[0].title}</span>
                      </button>
                    )}
                    {row.message && (
                      <span className="truncate text-xs text-[var(--color-muted-foreground)]">{row.message}</span>
                    )}
                  </div>
                </td>
                <td className="overflow-hidden px-4 py-3 align-middle">
                  <div className="flex flex-col gap-1">
                    <span className="truncate">{row.latestVersion || "Unknown"}</span>
                    {row.releaseDate && (
                      <span className="truncate text-xs text-[var(--color-muted-foreground)]">
                        {formatDate(row.releaseDate)}
                      </span>
                    )}
                  </div>
                </td>
                <td className="overflow-hidden px-4 py-3 align-middle">
                  <Badge variant={statusVariant(row.status)} className="max-w-full"><span className="truncate">{formatStatus(row.status)}</span></Badge>
                </td>
                <td className="overflow-hidden px-4 py-3 align-middle" onClick={(event) => event.stopPropagation()}>
                  <Tooltip content={website?.label ?? "No link"}>
                    <PlatformLinkButton url={website?.url ?? null} nativeTitle={false} />
                  </Tooltip>
                </td>
                <td className="px-2 py-3 align-middle" onClick={(event) => event.stopPropagation()}>
                  {selectable && (
                    <Tooltip content={`Update ${row.fileName}`}>
                      <Button type="button" variant="ghost" size="icon" className="h-11 w-11 bg-transparent text-[var(--color-muted-foreground)] opacity-0 transition-opacity hover:bg-transparent hover:text-[var(--color-primary)] focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100" disabled={busy} aria-label={`Update ${row.fileName}`} onClick={() => onUpdate(row)}>
                        <Download aria-hidden="true" className="h-4 w-4" />
                      </Button>
                    </Tooltip>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      </div>
      {footer}
    </div>
  );
}

function UpdateDetailsDialog({
  row,
  busy,
  onClose,
  onConfirm,
  onUpdate,
}: {
  row: UpdateRow | null;
  busy: boolean;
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
                    {formatItemType(row.itemType)} · Update lookup: {row.source}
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
                    disabled={!canUpdate || busy}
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
            </div>

            {row.matchConfidence === "candidate" && row.candidates.length > 0 && (
              <div className="rounded-md border border-[var(--color-border)] p-3">
                <p className="mb-2 text-sm font-medium">Candidate match</p>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-sm text-[var(--color-muted-foreground)]">
                    {row.candidates[0].title}
                  </span>
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => onConfirm(row, row.candidates[0])}>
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

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-xs uppercase text-[var(--color-muted-foreground)]">{label}</p>
      <p className="mt-1 break-all text-[var(--color-foreground)]">{value}</p>
    </div>
  );
}

function UpdateFilterSection({ label, value, options, expanded, onToggle, onChange }: { label: string; value: string; options: readonly (readonly [string, string])[]; expanded: boolean; onToggle: () => void; onChange: (value: string) => void }) {
  const selected = options.find(([option]) => option === value)?.[1];
  return (
    <div className="border-b border-[var(--color-border)] py-1 last:border-b-0">
      <DropdownMenu.Item aria-expanded={expanded} onSelect={(event) => { event.preventDefault(); onToggle(); }} className="group flex min-h-10 cursor-pointer items-center gap-2 rounded px-2 text-sm text-[var(--color-foreground)] outline-none data-[highlighted]:text-[var(--color-primary)]">
        <span className="font-medium">{label}</span>
        <span className="ml-auto truncate text-xs text-[var(--color-muted-foreground)] group-data-[highlighted]:text-[var(--color-primary)]">{selected}</span>
        <ChevronDown aria-hidden="true" className={`h-4 w-4 shrink-0 transition-transform motion-reduce:transition-none ${expanded ? "rotate-180" : ""}`} />
      </DropdownMenu.Item>
      <div className={`grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none ${expanded ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`} aria-hidden={!expanded} inert={!expanded}>
        <div className="min-h-0 overflow-hidden">
          <DropdownMenu.RadioGroup value={value} onValueChange={onChange} className="pb-1 pl-2">
            {options.map(([option, text]) => (
              <DropdownMenu.RadioItem key={option} value={option} onSelect={(event) => event.preventDefault()} className="relative flex min-h-9 cursor-pointer select-none items-center rounded px-2 pr-8 text-sm text-[var(--color-foreground)] outline-none data-[highlighted]:text-[var(--color-primary)] data-[state=checked]:text-[var(--color-primary)]">
                {text}
                <DropdownMenu.ItemIndicator className="absolute right-2 text-[var(--color-primary)]"><Check aria-hidden="true" className="h-4 w-4" /></DropdownMenu.ItemIndicator>
              </DropdownMenu.RadioItem>
            ))}
          </DropdownMenu.RadioGroup>
        </div>
      </div>
    </div>
  );
}

function UpdateFilters({ status, onStatusChange, sort, onSortChange, disabled }: { status: StatusFilter; onStatusChange: (value: StatusFilter) => void; sort: UpdateSort; onSortChange: (value: UpdateSort) => void; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const [openSection, setOpenSection] = useState<string | null>(null);
  const toggleSection = (section: string) => setOpenSection((current) => current === section ? null : section);
  return (
    <DropdownMenu.Root modal={false} onOpenChange={(next) => { setOpen(next); if (!next) setOpenSection(null); }}>
      <DropdownMenu.Trigger asChild>
        <Button variant={open || status !== "all" || sort !== "priority" ? "default" : "ghost"} size="icon" disabled={disabled} aria-label="Filter and sort updates">
          <Filter aria-hidden="true" className="h-4 w-4" />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={6} className="modly-dropdown-motion z-50 max-h-72 w-[min(18rem,calc(100vw-2rem))] overflow-y-auto rounded-md border border-[var(--color-border)] bg-[var(--color-card)] p-2 ring-1 ring-white/25 shadow-[0_0_14px_rgba(255,255,255,0.18)] outline-none">
          <UpdateFilterSection label="Status" value={status} onChange={(next) => onStatusChange(next as StatusFilter)} expanded={openSection === "status"} onToggle={() => toggleSection("status")} options={[["all", "All statuses"], ["updateAvailable", "Update available"], ["error", "Error"], ["upToDate", "Up to date"], ["unknown", "Unknown"]]} />
          <UpdateFilterSection label="Sort" value={sort} onChange={(next) => onSortChange(next as UpdateSort)} expanded={openSection === "sort"} onToggle={() => toggleSection("sort")} options={[["priority", "Status priority"], ["name", "Name"], ["latest", "Latest updated"]]} />
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function installedSource(mod: ModFile): { label: string; url: string | null } {
  const url = normalizeSourceUrl(mod.sourceUrl);
  if (!url) return { label: "Unknown", url: null };
  try {
    const hostname = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    const label = hostname === "modrinth.com" ? "Modrinth"
      : hostname === "curseforge.com" ? "CurseForge"
      : hostname === "github.com" ? "GitHub"
      : hostname;
    return { label, url };
  } catch {
    return { label: "Unknown", url: null };
  }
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

function formatLastChecked(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const today = new Date();
  if (date.getFullYear() === today.getFullYear() && date.getMonth() === today.getMonth() && date.getDate() === today.getDate()) {
    return new Intl.DateTimeFormat(undefined, { timeStyle: "short" }).format(date);
  }
  return formatDate(value);
}
