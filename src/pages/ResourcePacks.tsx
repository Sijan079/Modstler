import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { open, save } from "@tauri-apps/plugin-dialog";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Check, ChevronDown, ChevronLeft, ChevronRight, Copy, Eye, EyeOff, FileDown, Filter, ListX, Menu, Plus, RefreshCw, Trash2 } from "lucide-react";
import { PageSearchBar } from "@/components/layout/PageSearchBar";
import { PageShell } from "@/components/layout/PageShell";
import { PageToolbar } from "@/components/layout/PageToolbar";
import { PackEditDialog } from "@/components/mods/PackEditDialog";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { ThemedSelect } from "@/components/ui/themed-select";
import { PlatformLinkButton } from "@/components/ui/platform-link-button";
import { TableSkeleton } from "@/components/ui/skeleton";
import { SelectionCheckbox } from "@/components/ui/selection-checkbox";
import { Tooltip } from "@/components/ui/tooltip";
import { useInstances } from "@/hooks/useInstances";
import { useSessionPageState } from "@/hooks/useSessionPageState";
import {
  usePacks,
  useScanPacks,
  useUpdatePackMetadata,
} from "@/hooks/usePacks";
import { api } from "@/lib/api";
import { buildExportDefaultPath } from "@/lib/export-paths";
import { getResolvedPackPath } from "@/lib/instance-paths";
import { readTableColumnWidths, saveTableColumnWidths } from "@/lib/table-column-widths";
import type { DirectoryEntry, PackItem, PackType } from "@/lib/types";
import { useAppStore } from "@/store/app";
import { startPacksExportZipJob, useExportZipJob } from "@/store/export-zip-job";
import { startPackCopyBatchJob, startPackDeleteBatchJob, startPackScanJob, startPackToggleBatchJob, usePackWorkerJob } from "@/store/pack-worker-job";

type DisplayRow =
  | { kind: "pack"; item: PackItem }
  | { kind: "file"; file: DirectoryEntry };

const pageSize = 25;
type PackSort = "nameAsc" | "nameDesc" | "installedNewest" | "installedOldest";
const minimumColumnWidths = [48, 160, 100, 70, 120];
const columnWidthsKey = "modly:table-widths:packs:v2";

function rowFile(row: DisplayRow) {
  return row.kind === "pack" ? { path: row.item.filePath, name: row.item.fileName, enabled: row.item.enabled } : { path: row.file.path, name: row.file.name, enabled: true };
}

function rowKey(row: DisplayRow) {
  return row.kind === "pack" ? row.item.id : row.file.path;
}

function resizeColumns(widths: number[], index: number, delta: number): number[] {
  const next = [...widths];
  const minimumChange = Math.min(0, minimumColumnWidths[index] - widths[index]);
  const availableSpace = widths.slice(index + 1).reduce((space, width, offset) =>
    space + Math.max(0, width - minimumColumnWidths[index + offset + 1]), 0);
  const change = Math.max(minimumChange, Math.min(delta, availableSpace));
  next[index] += change;
  if (change < 0) next[index + 1] -= change;
  else {
    let remaining = change;
    for (let nextIndex = index + 1; nextIndex < next.length && remaining > 0; nextIndex += 1) {
      const taken = Math.min(remaining, Math.max(0, next[nextIndex] - minimumColumnWidths[nextIndex]));
      next[nextIndex] -= taken;
      remaining -= taken;
    }
  }
  return next;
}

export function ResourcePacksPage() {
  const { data: instances = [] } = useInstances();
  const { selectedInstanceId, setSelectedInstance } = useAppStore();
  const instanceId = selectedInstanceId ?? instances[0]?.id ?? null;
  const selectedInstance =
    instances.find((instance) => instance.id === instanceId) ?? null;

  const [packTypeFilter, setPackTypeFilter] = useSessionPageState<PackType>("packs.type", "resourcePack");
  const [search, setSearch] = useSessionPageState("packs.search", "");
  const [sort, setSort] = useSessionPageState<PackSort>("packs.sort", "nameAsc");
  const [page, setPage] = useState(1);
  const [editingItem, setEditingItem] = useState<PackItem | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [selectedRowIds, setSelectedRowIds] = useState<string[]>([]);
  const [copyTargets, setCopyTargets] = useState<DisplayRow[]>([]);
  const [copyDestinationId, setCopyDestinationId] = useState("");
  const [deleteTargets, setDeleteTargets] = useState<DisplayRow[]>([]);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const toolsRef = useRef<HTMLDivElement>(null);
  const queryClient = useQueryClient();
  const exportRunning = useExportZipJob((job) => job.status === "running");
  const packWorkerRunning = usePackWorkerJob((job) => job.status === "running");
  const scanning = usePackWorkerJob((job) => job.status === "running" && job.kind === "scan");

  const { data: packs = [], isLoading: packsLoading, error: packsError } = usePacks(instanceId, packTypeFilter);
  const scanPacks = useScanPacks();
  const updatePackMutation = useUpdatePackMetadata();

  const resolvedPackPath = selectedInstance
    ? getResolvedPackPath(selectedInstance, packTypeFilter)
    : null;

  const { data: fileEntries = [], refetch, isLoading: fileEntriesLoading, error: filesError } = useQuery({
    queryKey: ["pack-files", resolvedPackPath],
    queryFn: () => {
      if (!resolvedPackPath) return [];
      return api.files.listDirectory(resolvedPackPath);
    },
    enabled: !!resolvedPackPath,
  });

  const listRows = useMemo<DisplayRow[]>(() => {
    if (packs.length === 0) {
      return fileEntries.map((file) => ({ kind: "file", file }));
    }

    const knownPaths = new Set(packs.map((item) => item.filePath));
    return [
      ...packs.map((item) => ({ kind: "pack", item }) as DisplayRow),
      ...fileEntries
        .filter((file) => !knownPaths.has(file.path))
        .map((file) => ({ kind: "file", file }) as DisplayRow),
    ];
  }, [fileEntries, packs]);
  const selectedRows = useMemo(() => listRows.filter((row) => selectedRowIds.includes(rowKey(row))), [listRows, selectedRowIds]);
  const enableSelected = selectedRows.some((row) => !rowFile(row).enabled);

  const filteredRows = useMemo(() => {
    const query = search.trim().toLowerCase();
    return listRows.filter((row) => {
      if (!query) return true;
      if (row.kind === "pack") {
        const item = row.item;
        return [
          item.metadata?.displayName,
          item.metadata?.author,
          item.fileName,
          item.filePath,
          item.metadata?.notes,
        ]
          .filter(Boolean)
          .some((value) => value!.toLowerCase().includes(query));
      }

      return [row.file.name, row.file.path]
        .some((value) => value.toLowerCase().includes(query));
    }).sort((left, right) => {
      const leftName = (left.kind === "pack" ? left.item.metadata?.displayName : null) || rowFile(left).name;
      const rightName = (right.kind === "pack" ? right.item.metadata?.displayName : null) || rowFile(right).name;
      const nameOrder = leftName.localeCompare(rightName, undefined, { sensitivity: "base" });
      if (sort === "nameDesc") return -nameOrder;
      if (sort === "installedNewest" || sort === "installedOldest") {
        const leftInstalled = left.kind === "pack" ? left.item.installedAt : "";
        const rightInstalled = right.kind === "pack" ? right.item.installedAt : "";
        if (!leftInstalled) return rightInstalled ? 1 : nameOrder;
        if (!rightInstalled) return -1;
        const dateOrder = leftInstalled.localeCompare(rightInstalled);
        return (sort === "installedNewest" ? -dateOrder : dateOrder) || nameOrder;
      }
      return nameOrder;
    });
  }, [listRows, search, sort]);
  const pageCount = Math.max(1, Math.ceil(filteredRows.length / pageSize));
  const currentPage = Math.min(page, pageCount);
  const pageRows = filteredRows.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  useEffect(() => { setPage(1); }, [search, sort, packTypeFilter, instanceId]);
  useEffect(() => { setSelectedRowIds([]); }, [packTypeFilter, instanceId]);
  useEffect(() => { setPage((current) => Math.min(current, pageCount)); }, [pageCount]);
  useEffect(() => { setScanError(null); setActionError(null); }, [packTypeFilter, instanceId]);
  useEffect(() => {
    if (!toolsOpen) return;
    const onPointerDown = (event: globalThis.PointerEvent) => {
      if (!toolsRef.current?.contains(event.target as Node)) setToolsOpen(false);
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") setToolsOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [toolsOpen]);

  const listTitle =
    packTypeFilter === "resourcePack"
      ? "Resource Packs"
      : packTypeFilter === "shaderPack"
        ? "Shader Packs"
        : "Datapacks";
  const packLabel =
    packTypeFilter === "resourcePack"
      ? "resource"
      : packTypeFilter === "shaderPack"
        ? "shader"
        : "data";
  const emptyMessage = selectedInstance
    ? search.trim()
      ? `No ${packLabel} packs match your search.`
      : `No ${packLabel} packs found for this instance.`
    : `Select an instance to view its ${packLabel} packs.`;
  const handleRefresh = () => {
    if (!selectedInstance) return;
    setToolsOpen(false);
    setScanError(null);
    if (!startPackScanJob(selectedInstance, queryClient)) setScanError("A pack job is already running.");
  };

  const handleAddPacks = async () => {
    if (!instanceId || packWorkerRunning) return;
    setToolsOpen(false);
    const selected = await open({ multiple: true, directory: false, filters: [{ name: "Pack archives", extensions: ["zip", "jar"] }] });
    if (!selected) return;
    const paths = Array.isArray(selected) ? selected : [selected];
    setAdding(true);
    setScanError(null);
    try {
      await api.packs.importFiles(instanceId, packTypeFilter, paths);
      await scanPacks.mutateAsync({ instanceId, packType: packTypeFilter });
      await refetch();
    } catch (error) {
      setScanError(error instanceof Error ? error.message : String(error));
      await refetch();
    } finally {
      setAdding(false);
    }
  };

  const handleExport = async () => {
    if (!selectedInstance) return;
    setToolsOpen(false);
    setScanError(null);
    try {
      const settings = await api.settings.get();
      const outputPath = await save({
        defaultPath: buildExportDefaultPath(settings.exportModpackDir, `${selectedInstance.name}-packs.zip`),
        filters: [{ name: "ZIP Archive", extensions: ["zip"] }],
      });
      if (!outputPath) return;
      if (!startPacksExportZipJob(selectedInstance, {
        instanceId: selectedInstance.id,
        outputPath,
        includeMods: false,
        includeConfigs: false,
        includeResourcePacks: true,
        includeShaderPacks: true,
        includeDatapacks: true,
        includeManifest: false,
        modAudience: "any",
        modCategoryId: null,
        modState: "both",
      }, queryClient)) setScanError("An export is already running.");
    } catch (error) {
      setScanError(error instanceof Error ? error.message : String(error));
    }
  };

  const handleToggle = async (row: DisplayRow) => {
    if (!instanceId) return;
    const file = rowFile(row);
    setActionBusy(true);
    setActionError(null);
    try {
      await api.packs.setEnabled(instanceId, packTypeFilter, file.path, !file.enabled);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["packs", instanceId, packTypeFilter] }),
        refetch(),
      ]);
    } catch (error) {
      setActionError(String(error));
    } finally {
      setActionBusy(false);
    }
  };

  const handleDelete = () => {
    if (!selectedInstance || deleteTargets.length === 0) return;
    setActionError(null);
    if (startPackDeleteBatchJob(selectedInstance, packTypeFilter, deleteTargets.map(rowFile), queryClient)) {
      const deleting = new Set(deleteTargets.map(rowKey));
      setSelectedRowIds((current) => current.filter((id) => !deleting.has(id)));
      setDeleteTargets([]);
    } else setActionError("A pack job is already running.");
  };

  const handleCopy = () => {
    if (!selectedInstance || copyTargets.length === 0 || !copyDestinationId) return;
    setActionError(null);
    const destination = instances.find((instance) => instance.id === copyDestinationId);
    if (!destination) return;
    if (startPackCopyBatchJob(selectedInstance, destination, packTypeFilter, copyTargets.map(rowFile), queryClient)) {
      setCopyTargets([]);
      setCopyDestinationId("");
    } else setActionError("A pack job is already running.");
  };

  const handleToggleSelected = () => {
    if (!selectedInstance) return;
    setActionError(null);
    const items = selectedRows.filter((row) => rowFile(row).enabled !== enableSelected).map(rowFile);
    if (!startPackToggleBatchJob(selectedInstance, packTypeFilter, items, enableSelected, queryClient)) setActionError("A pack job is already running.");
  };

  return (
    <div className="flex flex-col gap-5">
      <PageShell
        title={<ThemedSelect
          appearance="heading"
          value={instanceId ?? ""}
          onValueChange={(value) => setSelectedInstance(value || null)}
          aria-label="Select instance"
          disabled={instances.length === 0}
          placeholder="Select instance"
          options={instances.map((instance) => ({ value: instance.id, label: instance.name }))}
        />}
        controls={
          <>
            <PackTypeSwitcher value={packTypeFilter} onChange={setPackTypeFilter} />
            <div ref={toolsRef} className="relative">
            <Button variant="ghost" className={toolsOpen ? "bg-transparent text-[var(--color-primary)] hover:bg-transparent" : "bg-transparent hover:bg-transparent"} onClick={() => setToolsOpen((value) => !value)} disabled={!selectedInstance} aria-expanded={toolsOpen} aria-haspopup="menu" aria-label="Open pack tools">
              <Menu aria-hidden="true" className="h-4 w-4" /> Tools
            </Button>
            <div role="menu" aria-hidden={!toolsOpen} inert={!toolsOpen} data-state={toolsOpen ? "open" : "closed"} className="modly-tools-menu absolute right-0 top-11 z-40 w-56 rounded-md border border-[var(--color-border)] bg-[var(--color-card)] p-1 ring-1 ring-white/25 shadow-[0_0_14px_rgba(255,255,255,0.18)]">
              <PackToolItem icon={Plus} label={adding ? "Adding..." : "Add Packs"} disabled={adding || packWorkerRunning} onClick={() => void handleAddPacks()} />
              <PackToolItem icon={RefreshCw} label={scanning ? "Scanning..." : "Scan Packs"} disabled={adding || packWorkerRunning} onClick={handleRefresh} spinning={scanning} />
              <PackToolItem icon={FileDown} label="Export ZIP" disabled={exportRunning} onClick={() => void handleExport()} />
            </div>
            </div>
          </>
        }
      />

      <PageToolbar
        search={
          <div className="flex min-w-[12rem] max-w-lg flex-1 items-center gap-2">
            <PageSearchBar
              value={search}
              onChange={setSearch}
              placeholder={`Search ${listTitle.toLowerCase()} by name, author, file...`}
              activityLabel={listTitle.toLowerCase()}
              activityContext={selectedInstance?.name}
              clearable
            />
            <PackSortFilter value={sort} onChange={setSort} />
          </div>
        }
        filters={selectedRows.length > 0 ? <>
          <Tooltip content="Clear selection"><Button variant="ghost" size="icon" className="h-11 w-11 bg-transparent text-[var(--color-muted-foreground)] hover:bg-transparent hover:text-[var(--color-primary)]" aria-label={`Clear selection of ${selectedRows.length} packs`} onClick={() => setSelectedRowIds([])}><span aria-hidden="true" className="relative inline-flex h-5 w-5"><ListX className="h-4 w-4" /><span className="absolute left-3 top-3 whitespace-nowrap font-mono text-[10px] font-semibold leading-none tracking-tight">{selectedRows.length}</span></span></Button></Tooltip>
          <Tooltip content={enableSelected ? "Enable selected" : "Disable selected"}><Button variant="ghost" size="icon" className="h-11 w-11 bg-transparent text-[var(--color-muted-foreground)] hover:bg-transparent hover:text-[var(--color-primary)]" aria-label={`${enableSelected ? "Enable" : "Disable"} selected packs`} disabled={packWorkerRunning || actionBusy} onClick={handleToggleSelected}>{enableSelected ? <Eye aria-hidden="true" className="h-4 w-4" /> : <EyeOff aria-hidden="true" className="h-4 w-4" />}</Button></Tooltip>
          <Tooltip content={instances.length > 1 ? "Copy selected to instance" : "Create another instance to copy packs"}><Button variant="ghost" size="icon" className="h-11 w-11 bg-transparent text-[var(--color-muted-foreground)] hover:bg-transparent hover:text-[var(--color-primary)]" aria-label="Copy selected packs to instance" disabled={instances.length < 2 || packWorkerRunning || actionBusy} onClick={() => { setActionError(null); setCopyDestinationId(""); setCopyTargets(selectedRows); }}><Copy aria-hidden="true" className="h-4 w-4" /></Button></Tooltip>
          <Tooltip content="Delete selected"><Button variant="ghost" size="icon" className="h-11 w-11 bg-transparent text-[var(--color-muted-foreground)] hover:bg-transparent hover:text-[var(--color-destructive)]" aria-label="Delete selected packs" disabled={packWorkerRunning || actionBusy} onClick={() => { setActionError(null); setDeleteTargets(selectedRows); }}><Trash2 aria-hidden="true" className="h-4 w-4" /></Button></Tooltip>
        </> : undefined}
      />
      {(actionError || scanError || filesError || packsError) && <p role="alert" className="text-sm text-[var(--color-destructive)]">{actionError || scanError || String(filesError || packsError)}</p>}

      <PackListPanel
        rows={pageRows}
        packTypeFilter={packTypeFilter}
        instanceId={instanceId}
        loading={(packsLoading || fileEntriesLoading) && listRows.length === 0}
        onEditItem={setEditingItem}
        onToggle={(row) => void handleToggle(row)}
        onCopy={(row) => { setActionError(null); setCopyDestinationId(""); setCopyTargets([row]); }}
        onDelete={(row) => { setActionError(null); setDeleteTargets([row]); }}
        actionBusy={actionBusy || packWorkerRunning}
        selectedRowIds={selectedRowIds}
        onSelectionChange={(id, selected) => setSelectedRowIds((current) => selected ? [...new Set([...current, id])] : current.filter((item) => item !== id))}
        onSelectAll={(selected) => {
          const visibleIds = pageRows.map(rowKey);
          setSelectedRowIds((current) => selected ? [...new Set([...current, ...visibleIds])] : current.filter((id) => !visibleIds.includes(id)));
        }}
        canCopy={instances.length > 1}
        emptyMessage={emptyMessage}
        filteredCount={filteredRows.length}
        totalCount={listRows.length}
        page={currentPage}
        pageCount={pageCount}
        onPageChange={setPage}
      />

      <PackEditDialog
        item={editingItem}
        open={!!editingItem}
        onOpenChange={(open) => !open && setEditingItem(null)}
        onSave={async (input) => {
          if (!editingItem) {
            throw new Error("No item to save");
          }

          const isFileEntry = editingItem.id === editingItem.filePath;
          if (!isFileEntry) {
            await updatePackMutation.mutateAsync(input);
            setEditingItem(null);
            return;
          }

          if (!instanceId) {
            throw new Error("No instance selected");
          }

          await api.packs.scan(instanceId, packTypeFilter);
          const list = await api.packs.list(instanceId, packTypeFilter);
          const found = list.find(
            (item) =>
              item.filePath === editingItem.filePath ||
              item.fileName === editingItem.fileName
          );

          if (!found) {
            throw new Error("Could not create pack record from file; try rescanning.");
          }

          await updatePackMutation.mutateAsync({ ...input, itemId: found.id });
          setEditingItem(null);
        }}
        saving={updatePackMutation.isPending}
      />
      <Dialog open={copyTargets.length > 0} onOpenChange={(open) => { if (!open) setCopyTargets([]); }}>
        <DialogContent aria-describedby={undefined} className="max-w-md">
          <DialogHeader><DialogTitle>Copy {copyTargets.length === 1 ? "Pack" : `${copyTargets.length} Packs`} to Instance</DialogTitle></DialogHeader>
          <ul className="modly-modal-scrollbar max-h-40 list-disc space-y-1 overflow-y-auto pl-7 pr-2 text-sm">{copyTargets.map((row) => <li key={rowKey(row)} className="break-words">{rowFile(row).name}</li>)}</ul>
          <label htmlFor="copy-pack-destination" className="text-sm font-medium">Destination instance</label>
          <ThemedSelect id="copy-pack-destination" className="w-full" value={copyDestinationId} onValueChange={setCopyDestinationId} placeholder="Select instance" options={instances.filter((instance) => instance.id !== instanceId).map((instance) => ({ value: instance.id, label: instance.name }))} />
          {copyTargets.length > 0 && actionError && <p role="alert" className="text-sm text-[var(--color-destructive)]">{actionError}</p>}
          <div className="flex justify-end gap-2"><Button variant="outline" onClick={() => setCopyTargets([])}>Cancel</Button><Button disabled={!copyDestinationId || packWorkerRunning} onClick={handleCopy}><Copy aria-hidden="true" className="h-4 w-4" />Copy ({copyTargets.length})</Button></div>
        </DialogContent>
      </Dialog>
      <Dialog open={deleteTargets.length > 0} onOpenChange={(open) => { if (!open) setDeleteTargets([]); }}>
        <DialogContent aria-describedby={undefined} className="max-w-md">
          <DialogHeader><DialogTitle>Review {deleteTargets.length === 1 ? "Pack" : "Packs"} To Remove</DialogTitle></DialogHeader>
          <ul className="modly-modal-scrollbar max-h-80 list-disc space-y-2 overflow-y-auto pl-7 pr-2 text-sm">{deleteTargets.map((row) => <li key={rowKey(row)} className="break-words font-medium">{rowFile(row).name}{(row.kind === "pack" ? row.item.isDir : row.file.isDir) && <span className="block text-xs font-normal text-[var(--color-muted-foreground)]">Includes folder contents</span>}</li>)}</ul>
          {deleteTargets.length > 0 && actionError && <p role="alert" className="text-sm text-[var(--color-destructive)]">{actionError}</p>}
          <div className="flex justify-end gap-2"><Button variant="outline" onClick={() => setDeleteTargets([])}>Cancel</Button><Button variant="destructive" disabled={packWorkerRunning} onClick={handleDelete}>Remove ({deleteTargets.length})</Button></div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function PackToolItem({ icon: Icon, label, disabled, spinning = false, onClick }: {
  icon: typeof Plus;
  label: string;
  disabled?: boolean;
  spinning?: boolean;
  onClick: () => void;
}) {
  return <button type="button" role="menuitem" disabled={disabled} onClick={onClick} className="flex min-h-11 w-full items-center gap-2 rounded-sm px-3 py-2 text-left text-sm text-[var(--color-foreground)] hover:text-[var(--color-primary)] focus-visible:text-[var(--color-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-ring)] disabled:pointer-events-none disabled:opacity-50">
    <Icon aria-hidden="true" className={`h-4 w-4 ${spinning ? "animate-spin" : ""}`} />{label}
  </button>;
}

function PackSortFilter({ value, onChange }: { value: PackSort; onChange: (value: PackSort) => void }) {
  const [expanded, setExpanded] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const options: Array<{ value: PackSort; label: string }> = [
    { value: "nameAsc", label: "A-Z" },
    { value: "nameDesc", label: "Z-A" },
    { value: "installedNewest", label: "Newest installed" },
    { value: "installedOldest", label: "Oldest installed" },
  ];
  return <DropdownMenu.Root modal={false} onOpenChange={(open) => { setMenuOpen(open); if (!open) setExpanded(false); }}>
    <DropdownMenu.Trigger asChild><Button variant={menuOpen || value !== "nameAsc" ? "default" : "ghost"} size="icon" aria-label="Filter packs"><Filter aria-hidden="true" className="h-4 w-4" /></Button></DropdownMenu.Trigger>
    <DropdownMenu.Portal><DropdownMenu.Content align="end" sideOffset={6} className="modly-dropdown-motion z-50 w-[min(18rem,calc(100vw-2rem))] rounded-md border border-[var(--color-border)] bg-[var(--color-card)] p-2 ring-1 ring-white/25 shadow-[0_0_14px_rgba(255,255,255,0.18)] outline-none">
      <DropdownMenu.Item aria-expanded={expanded} onSelect={(event) => { event.preventDefault(); setExpanded((open) => !open); }} className="group flex min-h-10 cursor-pointer items-center gap-2 rounded px-2 text-sm outline-none data-[highlighted]:text-[var(--color-primary)]"><span className="font-medium">Sort</span><span className="ml-auto text-xs text-[var(--color-muted-foreground)]">{options.find((option) => option.value === value)?.label}</span><ChevronDown aria-hidden="true" className={`h-4 w-4 transition-transform ${expanded ? "rotate-180" : ""}`} /></DropdownMenu.Item>
      <div className={`grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none ${expanded ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`} aria-hidden={!expanded} inert={!expanded}><div className="min-h-0 overflow-hidden"><DropdownMenu.RadioGroup value={value} onValueChange={(next) => onChange(next as PackSort)} className="pl-2">{options.map((option) => <DropdownMenu.RadioItem key={option.value} value={option.value} onSelect={(event) => event.preventDefault()} className="relative flex min-h-9 cursor-pointer items-center rounded px-2 pr-7 text-sm outline-none data-[highlighted]:text-[var(--color-primary)] data-[state=checked]:text-[var(--color-primary)]">{option.label}<DropdownMenu.ItemIndicator className="absolute right-2"><Check aria-hidden="true" className="h-4 w-4" /></DropdownMenu.ItemIndicator></DropdownMenu.RadioItem>)}</DropdownMenu.RadioGroup></div></div>
    </DropdownMenu.Content></DropdownMenu.Portal>
  </DropdownMenu.Root>;
}

function PackTypeSwitcher({ value, onChange }: { value: PackType; onChange: (value: PackType) => void }) {
  const options: Array<{ value: PackType; label: string }> = [
    { value: "resourcePack", label: "Resource Packs" },
    { value: "shaderPack", label: "Shader Packs" },
    { value: "datapack", label: "Datapacks" },
  ];
  const selectedIndex = options.findIndex((option) => option.value === value);
  return <div role="group" aria-label="Pack type" className="relative grid w-[min(24rem,calc(100vw-3rem))] grid-cols-3 overflow-hidden rounded-md border border-[var(--color-border)] bg-[var(--color-card)] text-sm font-medium">
    <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-0 w-1/3 bg-[var(--color-primary)] transition-transform duration-200 ease-out motion-reduce:transition-none" style={{ transform: `translateX(${selectedIndex * 100}%)` }} />
    {options.map((option) => <button key={option.value} type="button" aria-pressed={value === option.value} onClick={() => onChange(option.value)} className={`relative z-10 min-h-11 px-2 text-center leading-tight transition-colors duration-200 motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-ring)] ${value === option.value ? "text-white" : "text-[var(--color-muted-foreground)] hover:text-[var(--color-foreground)]"}`}>{option.label}</button>)}
  </div>;
}

function PackListPanel({
  rows,
  packTypeFilter,
  instanceId,
  loading,
  onEditItem,
  onToggle,
  onCopy,
  onDelete,
  actionBusy,
  selectedRowIds,
  onSelectionChange,
  onSelectAll,
  canCopy,
  emptyMessage,
  filteredCount,
  totalCount,
  page,
  pageCount,
  onPageChange,
}: {
  rows: DisplayRow[];
  packTypeFilter: PackType;
  instanceId: string | null;
  loading: boolean;
  onEditItem: (item: PackItem) => void;
  onToggle: (row: DisplayRow) => void;
  onCopy: (row: DisplayRow) => void;
  onDelete: (row: DisplayRow) => void;
  actionBusy: boolean;
  selectedRowIds: string[];
  onSelectionChange: (id: string, selected: boolean) => void;
  onSelectAll: (selected: boolean) => void;
  canCopy: boolean;
  emptyMessage: string;
  filteredCount: number;
  totalCount: number;
  page: number;
  pageCount: number;
  onPageChange: (page: number) => void;
}) {
  return (
    <div className="overflow-hidden rounded-lg border border-[var(--color-border)]">
        <PackTable
          rows={rows}
          loading={loading}
          instanceId={instanceId}
          packTypeFilter={packTypeFilter}
          onEditItem={onEditItem}
          onToggle={onToggle}
          onCopy={onCopy}
          onDelete={onDelete}
          actionBusy={actionBusy}
          selectedRowIds={selectedRowIds}
          onSelectionChange={onSelectionChange}
          onSelectAll={onSelectAll}
          canCopy={canCopy}
          emptyMessage={emptyMessage}
          filteredCount={filteredCount}
          totalCount={totalCount}
          page={page}
          pageCount={pageCount}
          onPageChange={onPageChange}
        />
    </div>
  );
}

function PackTable({
  rows,
  loading,
  instanceId,
  packTypeFilter,
  onEditItem,
  onToggle,
  onCopy,
  onDelete,
  actionBusy,
  selectedRowIds,
  onSelectionChange,
  onSelectAll,
  canCopy,
  emptyMessage,
  filteredCount,
  totalCount,
  page,
  pageCount,
  onPageChange,
}: {
  rows: DisplayRow[];
  loading: boolean;
  instanceId: string | null;
  packTypeFilter: PackType;
  onEditItem: (item: PackItem) => void;
  onToggle: (row: DisplayRow) => void;
  onCopy: (row: DisplayRow) => void;
  onDelete: (row: DisplayRow) => void;
  actionBusy: boolean;
  selectedRowIds: string[];
  onSelectionChange: (id: string, selected: boolean) => void;
  onSelectAll: (selected: boolean) => void;
  canCopy: boolean;
  emptyMessage: string;
  filteredCount: number;
  totalCount: number;
  page: number;
  pageCount: number;
  onPageChange: (page: number) => void;
}) {
  const tableRef = useRef<HTMLTableElement>(null);
  const resizeDrag = useRef<{ index: number; startX: number; widths: number[] } | null>(null);
  const lastWidths = useRef<number[] | null>(null);
  const [columnWidths, setColumnWidths] = useState<number[] | null>(() => readTableColumnWidths(columnWidthsKey, minimumColumnWidths.length));
  const measuredWidths = () => Array.from(tableRef.current?.querySelectorAll("thead th") ?? [], (header) => header.getBoundingClientRect().width);
  const applyResize = (widths: number[], index: number, delta: number) => {
    const next = resizeColumns(widths, index, delta);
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
  const selectedVisibleCount = rows.filter((row) => selectedRowIds.includes(rowKey(row))).length;
  const selectionState = selectedVisibleCount === 0 ? "empty" : selectedVisibleCount === rows.length ? "checked" : "partial";
  const firstItem = filteredCount === 0 ? 0 : (page - 1) * pageSize + 1;
  const lastItem = Math.min(page * pageSize, filteredCount);
  const firstPage = Math.max(1, page - 2);
  const lastPage = Math.min(pageCount, page + 2);
  const visiblePages = Array.from({ length: lastPage - firstPage + 1 }, (_, index) => firstPage + index);
  const footer = <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--color-border)] px-4 py-3 text-sm">
    <span className="text-[var(--color-muted-foreground)]">{firstItem}–{lastItem} of {filteredCount} packs{filteredCount !== totalCount ? ` (${totalCount} total)` : ""}</span>
    <nav className="flex max-w-full items-center gap-0.5 overflow-x-auto" aria-label="Pack table pages">
      <button type="button" className="flex h-11 w-11 items-center justify-center rounded-md bg-transparent text-[var(--color-muted-foreground)] hover:text-[var(--color-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] disabled:opacity-40" disabled={page <= 1} onClick={() => onPageChange(page - 1)} aria-label="Previous page"><ChevronLeft aria-hidden="true" className="h-4 w-4" /></button>
      {visiblePages.map((number) => <button key={number} type="button" className={`h-11 min-w-11 rounded-md bg-transparent px-1 font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] ${number === page ? "text-[var(--color-primary)]" : "text-[var(--color-muted-foreground)] hover:text-[var(--color-primary)]"}`} onClick={() => onPageChange(number)} aria-label={`Page ${number}`} aria-current={number === page ? "page" : undefined}>{number}</button>)}
      <button type="button" className="flex h-11 w-11 items-center justify-center rounded-md bg-transparent text-[var(--color-muted-foreground)] hover:text-[var(--color-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] disabled:opacity-40" disabled={page >= pageCount} onClick={() => onPageChange(page + 1)} aria-label="Next page"><ChevronRight aria-hidden="true" className="h-4 w-4" /></button>
    </nav>
  </div>;

  if (loading) {
    return <TableSkeleton columns={5} />;
  }

  if (rows.length === 0) {
    return (
      <><div className="flex h-48 flex-col items-center justify-center gap-2 text-[var(--color-muted-foreground)]"><p>{emptyMessage}</p></div>{footer}</>
    );
  }

  const handleEditFile = (file: DirectoryEntry) => {
    onEditItem({
      id: file.path,
      instanceId: instanceId ?? "",
      packType: packTypeFilter,
      fileName: file.name,
      filePath: file.path,
      installedAt: "",
      isDir: file.isDir,
      enabled: true,
      metadata: {
        displayName: file.name,
        author: "",
        websiteUrl: null,
        notes: "",
      },
    });
  };

  return (
    <>
      <div className="overflow-x-auto">
      <table ref={tableRef} className="w-full min-w-[600px] table-fixed text-sm">
        {columnWidths && <colgroup>{columnWidths.map((width, index) => <col key={index} style={{ width: `${width}%` }} />)}</colgroup>}
        <thead>
          <tr className="border-b border-[var(--color-border)] bg-[var(--color-muted)]">
            <th className={`${columnWidths ? "" : "w-12"} px-1 py-1 text-left font-medium`}><SelectionCheckbox state={selectionState} aria-label="Select all packs on this page" onClick={() => onSelectAll(selectionState !== "checked")} /></th>
            {(["Name", "Author", "Link", "Actions"] as const).map((label, index) => <th key={label} scope="col" className={`relative px-4 py-3 text-left font-medium ${columnWidths ? "" : index === 0 ? "w-[40%]" : index === 1 ? "w-[20%]" : index === 2 ? "w-[12%]" : "w-[20%]"}`}>
              {label === "Actions" ? <span className="sr-only">Actions</span> : label}
              {index < 3 && <button type="button" className="group/resize absolute inset-y-0 -right-2 z-10 w-5 cursor-col-resize touch-none focus-visible:outline-none" aria-label={`Resize ${label} column`} aria-keyshortcuts="ArrowLeft ArrowRight" onPointerDown={(event) => startResize(index + 1, event)} onPointerMove={moveResize} onPointerUp={stopResize} onPointerCancel={stopResize} onKeyDown={(event) => resizeWithKeyboard(index + 1, event)}><span aria-hidden="true" className="absolute inset-y-0 right-2 w-px bg-[var(--color-muted-foreground)]/60 group-hover/resize:bg-[var(--color-primary)] group-focus-visible/resize:bg-[var(--color-primary)]" /></button>}
            </th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            if (row.kind === "pack") {
              const item = row.item;
              return (
                <tr
                  key={item.id}
                  className={`group/pack cursor-pointer border-b border-[var(--color-border)]/50 ${selectedRowIds.includes(rowKey(row)) ? "bg-[var(--color-primary)]/10 hover:bg-[var(--color-primary)]/15" : "hover:bg-[var(--color-muted)]/50"} ${!item.enabled ? "text-[var(--color-muted-foreground)]" : ""}`}
                  onClick={() => onEditItem(item)}
                >
                  <td className="px-1 py-1" onClick={(event) => event.stopPropagation()}><SelectionCheckbox state={selectedRowIds.includes(rowKey(row)) ? "checked" : "empty"} aria-label={`Select ${item.metadata?.displayName || item.fileName}`} onClick={() => onSelectionChange(rowKey(row), !selectedRowIds.includes(rowKey(row)))} /></td>
                  <td className="overflow-hidden px-4 py-3 font-medium">
                    <button type="button" className="flex w-full min-w-0 flex-col gap-1 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]" onClick={(event) => { event.stopPropagation(); onEditItem(item); }} aria-label={`Edit ${item.metadata?.displayName || item.fileName}`}>
                      <span className="block w-full truncate">{item.metadata?.displayName || item.fileName}</span>
                      {!item.enabled && <span className="sr-only">Disabled</span>}
                      <span className="block w-full truncate text-xs text-[var(--color-muted-foreground)]">
                        {item.fileName}{!item.enabled && " · Disabled"}
                      </span>
                    </button>
                  </td>
                  <td className="overflow-hidden px-4 py-3 text-[var(--color-muted-foreground)]">
                    <span className="block truncate">{item.metadata?.author || "-"}</span>
                  </td>
                  <td className="px-4 py-3">
                    {item.metadata?.websiteUrl ? <Tooltip content="Open pack page"><PlatformLinkButton url={item.metadata.websiteUrl} nativeTitle={false} /></Tooltip> : <span className="text-[var(--color-muted-foreground)]">-</span>}
                  </td>
                  <td className="px-2 py-2"><PackRowActions row={row} actionBusy={actionBusy} canCopy={canCopy} onToggle={onToggle} onCopy={onCopy} onDelete={onDelete} /></td>
                </tr>
              );
            }

            const file = row.file;
            return (
              <tr
                key={file.path}
                className={`group/pack cursor-pointer border-b border-[var(--color-border)]/50 ${selectedRowIds.includes(rowKey(row)) ? "bg-[var(--color-primary)]/10 hover:bg-[var(--color-primary)]/15" : "hover:bg-[var(--color-muted)]/50"}`}
                onClick={() => handleEditFile(file)}
              >
                <td className="px-1 py-1" onClick={(event) => event.stopPropagation()}><SelectionCheckbox state={selectedRowIds.includes(rowKey(row)) ? "checked" : "empty"} aria-label={`Select ${file.name}`} onClick={() => onSelectionChange(rowKey(row), !selectedRowIds.includes(rowKey(row)))} /></td>
                <td className="overflow-hidden px-4 py-3 font-medium">
                  <button type="button" className="block w-full truncate rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]" onClick={(event) => { event.stopPropagation(); handleEditFile(file); }} aria-label={`Edit ${file.name}`}>{file.name}</button>
                </td>
                <td className="px-4 py-3 text-[var(--color-muted-foreground)]">
                  -
                </td>
                <td className="px-4 py-3 text-[var(--color-muted-foreground)]">
                  -
                </td>
                <td className="px-2 py-2"><PackRowActions row={row} actionBusy={actionBusy} canCopy={canCopy} onToggle={onToggle} onCopy={onCopy} onDelete={onDelete} /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
      </div>
      {footer}
    </>
  );
}

function PackRowActions({ row, actionBusy, canCopy, onToggle, onCopy, onDelete }: {
  row: DisplayRow;
  actionBusy: boolean;
  canCopy: boolean;
  onToggle: (row: DisplayRow) => void;
  onCopy: (row: DisplayRow) => void;
  onDelete: (row: DisplayRow) => void;
}) {
  const file = rowFile(row);
  const actions = [
    { label: file.enabled ? "Disable pack" : "Enable pack", icon: file.enabled ? EyeOff : Eye, disabled: actionBusy, action: onToggle },
    { label: "Copy to instance", icon: Copy, disabled: actionBusy || !canCopy, action: onCopy },
    { label: "Delete pack", icon: Trash2, disabled: actionBusy, action: onDelete },
  ];
  return <div className="flex items-center gap-1 whitespace-nowrap opacity-0 transition-opacity group-hover/pack:opacity-100 group-focus-within/pack:opacity-100 [@media(hover:none)]:opacity-100">
    {actions.map(({ label, icon: Icon, disabled, action }) => <Tooltip key={label} content={label === "Copy to instance" && !canCopy ? "Create another instance to copy this pack" : label}>
      <button type="button" className={`flex h-8 w-8 items-center justify-center rounded text-[var(--color-muted-foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] disabled:opacity-40 ${label === "Delete pack" ? "hover:text-[var(--color-destructive)] focus-visible:text-[var(--color-destructive)]" : "hover:text-[var(--color-primary)] focus-visible:text-[var(--color-primary)]"}`} disabled={disabled} aria-label={`${label}: ${file.name}`} onClick={(event) => { event.stopPropagation(); action(row); }}><Icon aria-hidden="true" className="h-4 w-4" /></button>
    </Tooltip>)}
  </div>;
}
