import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { open, save } from "@tauri-apps/plugin-dialog";
import {
  Copy,
  Eye,
  EyeOff,
  FileDown,
  Flag,
  FlagOff,
  ListX,
  LoaderCircle,
  Menu,
  Pencil,
  Plus,
  RefreshCw,
  ShieldCheck,
  ShieldX,
  Trash2,
  Upload,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Tooltip } from "@/components/ui/tooltip";
import { ThemedSelect } from "@/components/ui/themed-select";
import { ChangePlanDialog } from "@/components/mods/ChangePlanDialog";
import { PageShell } from "@/components/layout/PageShell";
import { PageSearchBar } from "@/components/layout/PageSearchBar";
import { PageToolbar } from "@/components/layout/PageToolbar";
import { ModTable } from "@/components/mods/ModTable";
import { ExportZipDialog, type ExportZipDialogOptions } from "@/components/instances/ExportZipDialog";
import { ModEditDialog } from "@/components/mods/ModEditDialog";
import { BulkModEditDialog } from "@/components/mods/BulkModEditDialog";
import { ModFilters } from "@/components/mods/ModFilters";
import { CategoryManager } from "@/components/mods/CategoryManager";
import { useInstances } from "@/hooks/useInstances";
import {
  useLatestModIntegrityAudit,
  useMods,
  useSetModsToBeDeleted,
  useToggleMod,
  useUpdateModMetadata,
  useBulkUpdateModMetadata,
} from "@/hooks/useMods";
import { useCategories } from "@/hooks/useCategories";
import { useAppStore, filterMods, type ModListFilters } from "@/store/app";
import { api } from "@/lib/api";
import { useModDeletionJob } from "@/store/mod-deletion-job";
import { startModScanJob, useModScanJob } from "@/store/mod-scan-job";
import { startModAuditJob, useModAuditJob } from "@/store/mod-audit-job";
import { useModChangeJobLock } from "@/store/mod-change-job-lock";
import { buildExportDefaultPath } from "@/lib/export-paths";
import type {
  ExportModsZipInput,
  ChangeRequest,
  Instance,
  ModFile,
} from "@/lib/types";

const defaultFilters: ModListFilters = {
  categoryId: null,
  loader: "all",
  side: "all",
  status: "all",
  deletion: "all",
  sort: "nameAsc",
};
const modsPageSize = 25;

export function ModsPage() {
  const { data: instances = [] } = useInstances();
  const { selectedInstanceId, setSelectedInstance } = useAppStore();
  const instanceId = selectedInstanceId ?? instances[0]?.id ?? null;

  // Selecting from this page keeps the route mounted. Reset the complete
  // instance-scoped workspace so it behaves like returning from Instances.
  return (
    <ModsWorkspace
      key={instanceId ?? "no-instance"}
      instances={instances}
      instanceId={instanceId}
      setSelectedInstance={setSelectedInstance}
    />
  );
}

function ModsWorkspace({
  instances,
  instanceId,
  setSelectedInstance,
}: {
  instances: Instance[];
  instanceId: string | null;
  setSelectedInstance: (id: string | null) => void;
}) {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const linkedPath = searchParams.get("mod");
  const linkedPlan = searchParams.get("plan");
  const linkedCrash = searchParams.get("crash");
  const selectedInstance = instances.find((instance) => instance.id === instanceId) ?? null;

  const { data: mods = [], isLoading } = useMods(instanceId);
  const { data: categories = [] } = useCategories(instanceId);
  const scanRunning = useModScanJob((job) => job.status === "running");
  const auditRunning = useModAuditJob((job) => job.status === "running");
  const activeModChangeJob = useModChangeJobLock((job) => job.activeJob);
  const { data: latestIntegrityAudit = null } = useLatestModIntegrityAudit(instanceId);
  const toggleMutation = useToggleMod();
  const bulkToggleMutation = useMutation({
    mutationFn: ({ instanceId, modIds, enabled }: { instanceId: string; modIds: string[]; enabled: boolean }) =>
      Promise.allSettled(modIds.map((modId) => api.mods.toggle(instanceId, modId, enabled))),
    onSuccess: (_, { instanceId }) => {
      void queryClient.invalidateQueries({ queryKey: ["mods", instanceId] });
    },
  });
  const deletionMarkMutation = useSetModsToBeDeleted();
  const deletionRunning = useModDeletionJob((job) => job.status === "running");
  const updateMetaMutation = useUpdateModMetadata();
  const bulkUpdateMetaMutation = useBulkUpdateModMetadata();
  const exportZipMutation = useMutation({
    mutationFn: (input: ExportModsZipInput) => api.instances.exportModsZip(input),
  });

  const [modSearch, setModSearch] = useState("");
  const [filters, setFilters] = useState<ModListFilters>(defaultFilters);
  const [page, setPage] = useState(1);
  const [dragOver, setDragOver] = useState(false);
  const [editingMod, setEditingMod] = useState<ModFile | null>(null);
  const [linkedNotice, setLinkedNotice] = useState<string | null>(null);
  const [selectedModIds, setSelectedModIds] = useState<string[]>([]);
  const [bulkEditOpen, setBulkEditOpen] = useState(false);
  const [bulkToggleError, setBulkToggleError] = useState<string | null>(null);
  const [exportDialogOpen, setExportDialogOpen] = useState(false);
  const [changeRequests, setChangeRequests] = useState<ChangeRequest[]>([]);
  const [copySource, setCopySource] = useState<ModFile | null>(null);
  const [copyDestinationId, setCopyDestinationId] = useState("");
  const [copyReview, setCopyReview] = useState<{ mod: ModFile; destination: Instance } | null>(null);
  const [backupsOpen, setBackupsOpen] = useState(false);
  const [backups, setBackups] = useState<import("@/lib/types").ChangeBackup[]>([]);
  const [restoreTarget, setRestoreTarget] = useState<import("@/lib/types").ChangeBackup | null>(null);
  const [backupError, setBackupError] = useState<string | null>(null);
  const [toolsOpen, setToolsOpen] = useState(false);
  useEffect(() => {
    if (!linkedPath || isLoading) return;
    let cancelled = false;
    const mod = mods.find((item) => item.filePath === linkedPath);
    setModSearch(mod?.fileName ?? linkedPath.split(/[\\/]/).pop() ?? linkedPath);
    const openLinked = async () => {
      if (!mod) setLinkedNotice("This mod is no longer in the selected instance. Rescan the pack or choose its current file from the list.");
      else if (linkedPlan === "remove") {
        if (linkedCrash) {
          setLinkedNotice("Checking the crash snapshot against the current pack...");
          try {
            if (!await api.crash.validate(mod.instanceId, linkedCrash)) {
              if (!cancelled) setLinkedNotice("The crash snapshot is stale. Analyze the report again before reviewing removal.");
              return;
            }
          } catch {
            if (!cancelled) setLinkedNotice("Could not verify the crash snapshot. Analyze the report again before reviewing removal.");
            return;
          }
        }
        if (!cancelled) { setLinkedNotice(null); setChangeRequests([{ kind: "remove", instanceId: mod.instanceId, targetModId: mod.id }]); }
      } else if (!cancelled) { setLinkedNotice(null); setEditingMod(mod); }
    };
    void openLinked().finally(() => {
      if (!cancelled) setSearchParams((params) => { params.delete("mod"); params.delete("plan"); params.delete("crash"); return params; }, { replace: true });
    });
    return () => { cancelled = true; };
  }, [linkedPath, linkedPlan, linkedCrash, isLoading, mods, setSearchParams]);

  const filteredMods = useMemo(
    () => filterMods(mods, modSearch, filters),
    [mods, modSearch, filters]
  );
  const pageCount = Math.max(1, Math.ceil(filteredMods.length / modsPageSize));
  const currentPage = Math.min(page, pageCount);
  const pageMods = filteredMods.slice((currentPage - 1) * modsPageSize, currentPage * modsPageSize);
  const selectedHasDeletionMark = mods.some((mod) => mod.toBeDeleted && selectedModIds.includes(mod.id));
  const selectedDisabledMods = mods.filter((mod) => !mod.enabled && selectedModIds.includes(mod.id));
  const selectedEnabledMods = mods.filter((mod) => mod.enabled && selectedModIds.includes(mod.id));
  const enableSelected = selectedDisabledMods.length > 0;
  const toggleSelectedMods = () => {
    if (!instanceId) return;
    const modIds = (enableSelected ? selectedDisabledMods : selectedEnabledMods).map((mod) => mod.id);
    if (modIds.length === 0) return;
    setBulkToggleError(null);
    bulkToggleMutation.mutate({ instanceId, modIds, enabled: enableSelected }, {
      onSuccess: (results) => {
        const failedCount = results.filter((result) => result.status === "rejected").length;
        if (failedCount > 0) {
          setBulkToggleError(`Could not ${enableSelected ? "enable" : "disable"} ${failedCount} mod${failedCount === 1 ? "" : "s"}.`);
        }
      },
    });
  };
  useEffect(() => { setPage(1); }, [modSearch, filters]);
  useEffect(() => { setPage((current) => Math.min(current, pageCount)); }, [pageCount]);
  useEffect(() => {
    const availableIds = new Set(mods.map((mod) => mod.id));
    setSelectedModIds((current) => current.filter((id) => availableIds.has(id)));
  }, [mods]);
  useEffect(() => {
    setSelectedModIds([]);
    setBulkEditOpen(false);
  }, [instanceId]);
  const exportableMods = useMemo(
    () => filteredMods.filter((mod) => mod.enabled),
    [filteredMods]
  );
  const copyRequests = useMemo<ChangeRequest[]>(() => copyReview ? [{
    kind: "add",
    instanceId: copyReview.destination.id,
    sourcePath: copyReview.mod.filePath,
    fileName: copyReview.mod.fileName.replace(/\.disabled$/i, ""),
  }] : [], [copyReview]);
  const hasActiveFilters =
    filters.categoryId !== null ||
    filters.loader !== "all" ||
    filters.side !== "all" ||
    filters.status !== "all" ||
    filters.deletion !== "all" ||
    filters.sort !== "nameAsc";

  const clearSearchAndFilters = () => {
    setModSearch("");
    setFilters(defaultFilters);
  };

  const handleCategoryDeleted = (categoryId: string) => {
    setFilters((current) =>
      current.categoryId === categoryId
        ? { ...current, categoryId: null }
        : current
    );
  };

  const handleAddMods = async () => {
    if (!instanceId) return;
    setToolsOpen(false);
    const files = await open({
      multiple: true,
      filters: [{ name: "Mod JAR", extensions: ["jar"] }],
    });
    if (!files) return;
    const paths = Array.isArray(files) ? files : [files];
    setChangeRequests(paths.filter((path): path is string => typeof path === "string")
      .map((sourcePath) => ({ kind: "add", instanceId, sourcePath })));
  };

  const handleExportModList = async () => {
    if (!instanceId) return;

    const selectedInstance = instances.find((instance) => instance.id === instanceId);
    if (!selectedInstance) return;

    const settings = await api.settings.get();
    const exportPath = await save({
      defaultPath: buildExportDefaultPath(
        settings.exportModlistDir,
        `${selectedInstance.name}-modlist.html`
      ),
      filters: [{ name: "HTML Document", extensions: ["html"] }],
    });

    if (!exportPath) return;

    const activeCategory =
      categories.find((category) => category.id === filters.categoryId)?.name ?? null;

    const exportedMods = settings.includeDisabledModsInExports ? filteredMods : exportableMods;

    await api.mods.exportHtml({
      instanceName: selectedInstance.name,
      appliedSearch: modSearch,
      statusFilter: filters.status,
      loaderFilter: filters.loader,
      sideFilter: filters.side,
      categoryFilter: activeCategory,
      totalCount: mods.length,
      mods: exportedMods,
      outputPath: exportPath,
    });

    alert(`Exported ${exportedMods.length} mods to:\n${exportPath}\n\nA matching CSS file was created beside it.`);
  };

  const handleIntegrityAudit = () => {
    if (!instanceId) return;
    setToolsOpen(false);
    startModAuditJob(instanceId, queryClient);
  };

  const handleScan = () => {
    if (!instanceId) return;
    setToolsOpen(false);
    startModScanJob(instanceId, queryClient);
  };

  const handleMenuExportModList = async () => {
    setToolsOpen(false);
    await handleExportModList();
  };

  const handleOpenExportModsZip = () => {
    if (!selectedInstance) return;
    setToolsOpen(false);
    setExportDialogOpen(true);
  };

  const handleConfirmExportModsZip = async (
    instance: NonNullable<typeof selectedInstance>,
    options: ExportZipDialogOptions
  ) => {
    const settings = await api.settings.get();
    const exportPath = await save({
      defaultPath: buildExportDefaultPath(
        settings.exportModpackDir,
        `${instance.name}-mods.zip`
      ),
      filters: [{ name: "ZIP Archive", extensions: ["zip"] }],
    });
    if (!exportPath) return;

    await exportZipMutation.mutateAsync({
      instanceId: instance.id,
      outputPath: exportPath,
      modAudience: options.modAudience,
      modCategoryId: options.modCategoryId,
      modState: options.modState,
    });
    setExportDialogOpen(false);
  };

  const confirmDeleteMod = (mod: ModFile) => {
    setEditingMod(null);
    setChangeRequests([{ kind: "remove", instanceId: mod.instanceId, targetModId: mod.id }]);
  };
  const confirmDeleteSelectedMods = () => {
    if (!instanceId) return;
    setChangeRequests(selectedModIds.map((targetModId) => ({ kind: "remove", instanceId, targetModId })));
  };
  const copyMod = (mod: ModFile) => {
    setCopySource(mod);
    setCopyDestinationId("");
  };
  const reviewCopy = () => {
    const destination = instances.find((instance) => instance.id === copyDestinationId);
    if (!copySource || !destination || destination.id === copySource.instanceId) return;
    setCopyReview({ mod: copySource, destination });
    setCopySource(null);
  };
  const showBackups = async () => {
    if (!instanceId) return;
    setToolsOpen(false);
    setBackupError(null);
    setRestoreTarget(null);
    try { setBackups(await api.changes.backups(instanceId)); setBackupsOpen(true); }
    catch (error) { setBackupError(String(error)); setBackupsOpen(true); }
  };
  const restoreBackup = async (id: string) => {
    if (!instanceId) return;
    setBackupError(null);
    try {
      const result = await api.changes.restore(instanceId, id);
      if (!result.verified) throw new Error("Restore verification failed");
      setBackups(await api.changes.backups(instanceId));
      setRestoreTarget(null);
      await queryClient.invalidateQueries();
      setBackupError(result.warnings.join(" ") || null);
    } catch (error) { setBackupError(String(error)); }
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
            {latestIntegrityAudit && (
              <Tooltip content={`${latestIntegrityAudit.status === "clean" ? "Healthy" : "Not healthy"} · ${formatAuditDate(latestIntegrityAudit.auditedAt)}`}>
                <span tabIndex={0} aria-label={`Security audit: ${latestIntegrityAudit.status === "clean" ? "Healthy" : "Not healthy"}, ${formatAuditDate(latestIntegrityAudit.auditedAt)}`} className={`inline-flex items-center rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] ${latestIntegrityAudit.status === "clean" ? "text-emerald-400" : "text-red-400"}`}>
                  {latestIntegrityAudit.status === "clean" ? <ShieldCheck aria-hidden="true" className="h-5 w-5" /> : <ShieldX aria-hidden="true" className="h-5 w-5" />}
                </span>
              </Tooltip>
            )}
          </span>
        }
        controls={
          <>
            <div className="relative">
              <Button
                variant="ghost"
                className={toolsOpen ? "bg-transparent text-[var(--color-primary)] hover:bg-transparent" : "bg-transparent hover:bg-transparent"}
                onClick={() => setToolsOpen((open) => !open)}
                disabled={!instanceId}
                aria-expanded={toolsOpen}
                aria-haspopup="menu"
                aria-label="Open mod tools"
              >
                <Menu className="h-4 w-4" />
                Tools
              </Button>
              <div
                role="menu"
                aria-hidden={!toolsOpen}
                inert={!toolsOpen}
                data-state={toolsOpen ? "open" : "closed"}
                className="modly-tools-menu absolute right-0 top-11 z-40 w-56 rounded-md border border-[var(--color-border)] bg-[var(--color-card)] p-1 ring-1 ring-white/25 shadow-[0_0_14px_rgba(255,255,255,0.18)]"
              >
                  <ToolMenuItem icon={Plus} label="Add Mods" onClick={handleAddMods} />
                  <ToolMenuItem
                    icon={RefreshCw}
                    label={scanRunning ? "Scanning..." : "Scan Mods"}
                    disabled={!instanceId || !!activeModChangeJob}
                    spinning={scanRunning}
                    onClick={handleScan}
                  />
                  <ToolMenuItem
                    icon={ShieldCheck}
                    label={auditRunning ? "Auditing..." : "Security Audit"}
                    disabled={!instanceId || !!activeModChangeJob || mods.length === 0}
                    spinning={auditRunning}
                    onClick={handleIntegrityAudit}
                  />
                  <ToolMenuItem
                    icon={FileDown}
                    label="Export Modlist"
                    disabled={!instanceId || exportableMods.length === 0}
                    onClick={handleMenuExportModList}
                  />
                  <ToolMenuItem
                    icon={FileDown}
                    label="Export ZIP"
                    disabled={!instanceId || mods.length === 0 || exportZipMutation.isPending}
                    onClick={handleOpenExportModsZip}
                  />
                  <ToolMenuItem icon={RefreshCw} label="Restore mod change" disabled={!instanceId} onClick={showBackups} />
              </div>
            </div>
          </>
        }
      />
      {linkedNotice && <p role="status" className="rounded-md border border-[var(--color-border)] p-3 text-sm">{linkedNotice}</p>}
      {bulkToggleError && <p role="alert" className="text-sm text-[var(--color-destructive)]">{bulkToggleError}</p>}

      <CategoryManager
        instanceId={instanceId}
        onCategoryDeleted={handleCategoryDeleted}
      />

      <PageToolbar
        search={
          <div className="flex min-w-[12rem] max-w-lg flex-1 items-center gap-2">
            <PageSearchBar
              value={modSearch}
              onChange={setModSearch}
              placeholder="Search mods by name, file, version, category..."
              activityLabel="mods"
              activityContext={selectedInstance?.name}
            />
            <ModFilters
              filters={filters}
              onChange={setFilters}
              categories={categories}
              instanceId={instanceId}
              onClear={clearSearchAndFilters}
              showClear={hasActiveFilters || modSearch.trim().length > 0}
            />
          </div>
        }
        filters={selectedModIds.length > 0 ? (
          <>
            <Tooltip content="Clear selection">
              <Button variant="ghost" size="icon" className="h-11 w-11 bg-transparent text-[var(--color-muted-foreground)] hover:bg-transparent hover:text-[var(--color-primary)]" aria-label={`Clear selection of ${selectedModIds.length} mod${selectedModIds.length === 1 ? "" : "s"}`} onClick={() => setSelectedModIds([])}>
                <span aria-hidden="true" className="relative inline-flex h-5 w-5">
                  <ListX className="h-4 w-4" />
                  <span className="absolute left-3 top-3 whitespace-nowrap font-mono text-[10px] font-semibold leading-none tracking-tight">{selectedModIds.length}</span>
                </span>
              </Button>
            </Tooltip>
            <Tooltip content={selectedHasDeletionMark ? "Clear mark" : "Mark to be deleted"}>
              <Button variant="ghost" size="icon" className="h-11 w-11 bg-transparent text-[var(--color-muted-foreground)] hover:bg-transparent hover:text-[var(--color-primary)]" aria-label={selectedHasDeletionMark ? "Clear deletion mark from selected mods" : "Mark selected mods to be deleted"} disabled={deletionMarkMutation.isPending} onClick={() => instanceId && deletionMarkMutation.mutate({ instanceId, modIds: selectedModIds, marked: !selectedHasDeletionMark })}>{selectedHasDeletionMark ? <FlagOff aria-hidden="true" className="h-4 w-4" /> : <Flag aria-hidden="true" className="h-4 w-4" />}</Button>
            </Tooltip>
            <Tooltip content={enableSelected ? "Enable selected" : "Disable selected"}>
              <Button variant="ghost" size="icon" className="h-11 w-11 bg-transparent text-[var(--color-muted-foreground)] hover:bg-transparent hover:text-[var(--color-primary)]" aria-label={`${enableSelected ? "Enable" : "Disable"} selected mods`} disabled={bulkToggleMutation.isPending} onClick={toggleSelectedMods}>{bulkToggleMutation.isPending ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : enableSelected ? <Eye aria-hidden="true" className="h-4 w-4" /> : <EyeOff aria-hidden="true" className="h-4 w-4" />}</Button>
            </Tooltip>
            <Tooltip content="Bulk edit">
              <Button variant="ghost" size="icon" className="h-11 w-11 bg-transparent text-[var(--color-muted-foreground)] hover:bg-transparent hover:text-[var(--color-primary)]" aria-label="Bulk edit selected mods" onClick={() => setBulkEditOpen(true)}><Pencil aria-hidden="true" className="h-4 w-4" /></Button>
            </Tooltip>
            <Tooltip content="Delete selected">
              <Button variant="ghost" size="icon" className="h-11 w-11 bg-transparent text-[var(--color-muted-foreground)] hover:bg-transparent hover:text-[var(--color-destructive)]" aria-label="Delete selected mods" disabled={deletionRunning} onClick={confirmDeleteSelectedMods}><Trash2 aria-hidden="true" className="h-4 w-4" /></Button>
            </Tooltip>
          </>
        ) : undefined}
      />

      <div
        className={`rounded-lg border-2 border-dashed p-2 transition-colors ${
          dragOver
            ? "border-[var(--color-primary)] bg-[var(--color-primary)]/5"
            : "border-[var(--color-border)]"
        }`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
        }}
      >
        <div className="mb-2 flex items-center justify-center gap-2 py-3 text-sm text-[var(--color-muted-foreground)]">
          <Upload className="h-4 w-4" />
          Drop .jar files here
        </div>
        <ModTable
          mods={pageMods}
          totalCount={mods.length}
          filteredCount={filteredMods.length}
          page={currentPage}
          pageSize={modsPageSize}
          pageCount={pageCount}
          onPageChange={setPage}
          loading={isLoading}
          onEdit={setEditingMod}
          onToggle={(modId, enabled) => {
            if (instanceId) {
              toggleMutation.mutate({ instanceId, modId, enabled });
            }
          }}
          onDelete={confirmDeleteMod}
          deleting={deletionRunning}
          onCopy={copyMod}
          copyDisabled={instances.length < 2}
          selectedModIds={selectedModIds}
          onSelectionChange={(modId, selected) => {
            setSelectedModIds((current) =>
              selected ? [...new Set([...current, modId])] : current.filter((id) => id !== modId)
            );
          }}
          onSelectAll={(selected) => {
            const visibleIds = pageMods.map((mod) => mod.id);
            setSelectedModIds((current) =>
              selected
                ? [...new Set([...current, ...visibleIds])]
                : current.filter((id) => !visibleIds.includes(id))
            );
          }}
        />
      </div>

      {changeRequests.length > 0 && <ChangePlanDialog requests={changeRequests} instance={selectedInstance} mods={mods} onClose={() => setChangeRequests([])} onApplied={() => { void queryClient.invalidateQueries(); }} />}
      <Dialog open={copySource !== null} onOpenChange={(open) => { if (!open) setCopySource(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Copy mod to instance</DialogTitle>
            <DialogDescription>{copySource?.metadata?.name ?? copySource?.fileName} stays in this instance.</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <label htmlFor="copy-mod-destination" className="text-sm font-medium">Destination instance</label>
            <ThemedSelect
              id="copy-mod-destination"
              className="w-full"
              value={copyDestinationId}
              onValueChange={setCopyDestinationId}
              options={[{ value: "", label: "Select instance" }, ...instances.filter((instance) => instance.id !== copySource?.instanceId).map((instance) => ({ value: instance.id, label: instance.name }))]}
            />
          </div>
          {copySource && !copySource.enabled && <p className="text-sm text-[var(--color-muted-foreground)]">The copy will be enabled in the destination.</p>}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setCopySource(null)}>Cancel</Button>
            <Button disabled={!copyDestinationId} onClick={reviewCopy}><Copy className="h-4 w-4" />Review copy</Button>
          </div>
        </DialogContent>
      </Dialog>
      {copyReview && <ChangePlanDialog
        requests={copyRequests}
        instance={copyReview.destination}
        copyDestinationName={copyReview.destination.name}
        copySourceDisabled={!copyReview.mod.enabled}
        onClose={() => setCopyReview(null)}
      />}
      <Dialog open={backupsOpen} onOpenChange={(open) => { setBackupsOpen(open); if (!open) setRestoreTarget(null); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>Restore mod change</DialogTitle><DialogDescription>Review applied changes and interrupted operations before restoring files and metadata.</DialogDescription></DialogHeader>
          {backupError && <p role="alert" className="text-sm text-[var(--color-destructive)]">{backupError}</p>}
          {backups.length === 0 && <p className="text-sm text-[var(--color-muted-foreground)]">No restorable changes.</p>}
          {backups.map((backup) => <div key={backup.id} className="flex items-center justify-between gap-3 border-t border-[var(--color-border)] py-2 text-sm"><span>{backup.kind} · {backup.oldMod?.fileName ?? backup.newMod?.fileName}<br /><Badge variant={backup.status === "rollbackFailed" ? "destructive" : "outline"}>{backup.status === "rollbackFailed" ? "Rollback incomplete" : backup.status === "pending" ? "Interrupted or in progress" : "Applied"}</Badge> · {new Date(backup.createdAt).toLocaleString()}</span><Button variant="outline" onClick={() => setRestoreTarget(backup)}>Review</Button></div>)}
          {restoreTarget && <div className="space-y-2 rounded-md border border-[var(--color-border)] p-3 text-sm"><strong>Restore {restoreTarget.oldMod?.fileName ?? restoreTarget.newMod?.fileName}</strong>{restoreTarget.status !== "applied" && <p role="alert">This operation did not reach a verified applied state. Inspect the listed files before restoring; Modly will refuse to overwrite changed files.</p>}{restoreTarget.newFilePath && <p>Remove current file: <code className="break-all">{restoreTarget.newFilePath}</code></p>}{restoreTarget.oldFilePath && <p>Restore original file: <code className="break-all">{restoreTarget.oldFilePath}</code></p>}<p className="text-[var(--color-muted-foreground)]">Current files must still match this backup. Dependency and world safety require review after restoration.</p><div className="flex justify-end gap-2"><Button variant="outline" onClick={() => setRestoreTarget(null)}>Cancel</Button><Button onClick={() => restoreBackup(restoreTarget.id)}>Restore original</Button></div></div>}
        </DialogContent>
      </Dialog>

      <ModEditDialog
        mod={editingMod}
        mods={mods}
        categories={categories}
        open={editingMod !== null}
        onOpenChange={(open) => !open && setEditingMod(null)}
        saving={updateMetaMutation.isPending}
        onSave={(input) => {
          updateMetaMutation.mutate(input, {
            onSuccess: () => setEditingMod(null),
          });
        }}
      />
      <BulkModEditDialog
        instanceId={instanceId}
        selectedCount={selectedModIds.length}
        categories={categories}
        open={bulkEditOpen}
        saving={bulkUpdateMetaMutation.isPending}
        onOpenChange={setBulkEditOpen}
        onSave={(input) => {
          bulkUpdateMetaMutation.mutate(
            { ...input, modIds: selectedModIds },
            {
              onSuccess: () => {
                setBulkEditOpen(false);
                setSelectedModIds([]);
              },
            }
          );
        }}
      />
      <ExportZipDialog
        instance={selectedInstance}
        open={exportDialogOpen}
        mode="mods"
        mods={mods}
        categories={categories}
        exporting={exportZipMutation.isPending}
        onOpenChange={setExportDialogOpen}
        onConfirm={handleConfirmExportModsZip}
      />
    </div>
  );
}

function ToolMenuItem({
  icon: Icon,
  label,
  disabled,
  spinning = false,
  onClick,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  disabled?: boolean;
  spinning?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onClick}
      className="flex min-h-11 w-full items-center gap-2 rounded-sm px-3 py-2 text-left text-sm text-[var(--color-foreground)] hover:text-[var(--color-primary)] focus-visible:text-[var(--color-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-ring)] disabled:pointer-events-none disabled:opacity-50"
    >
      <Icon className={`h-4 w-4 ${spinning ? "animate-spin" : ""}`} />
      {label}
    </button>
  );
}

function formatAuditDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return `${date.getFullYear()}/${String(date.getMonth() + 1).padStart(2, "0")}/${String(date.getDate()).padStart(2, "0")}`;
}
