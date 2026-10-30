import { useMemo, useState } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { open, save } from "@tauri-apps/plugin-dialog";
import { FolderOpen, Info, Loader2, Menu, Plus, Import, XCircle } from "lucide-react";
import { PageShell } from "@/components/layout/PageShell";
import { PageSearchBar } from "@/components/layout/PageSearchBar";
import { PageToolbar } from "@/components/layout/PageToolbar";
import { ExportZipDialog } from "@/components/instances/ExportZipDialog";
import { InstanceCard } from "@/components/instances/InstanceCard";
import { InstancePackProfile } from "@/components/instances/InstancePackProfile";
import { InstanceEditDialog } from "@/components/instances/InstanceEditDialog";
import { InstanceFilters } from "@/components/instances/InstanceFilters";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SelectionCheckbox } from "@/components/ui/selection-checkbox";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tooltip } from "@/components/ui/tooltip";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import {
  useInstances,
  useCreateInstance,
} from "@/hooks/useInstances";
import { useCategories } from "@/hooks/useCategories";
import { useMods } from "@/hooks/useMods";
import { useSessionPageState } from "@/hooks/useSessionPageState";
import { useAppStore, filterInstances } from "@/store/app";
import { startPackHealthJob } from "@/store/pack-health-job";
import { useConfigsStore } from "@/store/configsStore";
import { startInstanceLoadJob, useInstanceLoadJob } from "@/store/instance-load-job";
import { startDeleteInstanceJob, startDuplicateInstanceJob, useInstanceFileJob } from "@/store/instance-file-job";
import { startInstanceExportZipJob } from "@/store/export-zip-job";
import { api } from "@/lib/api";
import { buildExportDefaultPath } from "@/lib/export-paths";
import { getResolvedConfigPath } from "@/lib/instance-paths";
import type {
  ExportInstanceZipInput,
  Instance,
  LoaderType,
  UpdateInstanceInput,
} from "@/lib/types";

type ImportProgressState =
  | { active: false; current: 0; total: 0; fileName: ""; error: null }
  | { active: true; current: number; total: number; fileName: string; error: null }
  | { active: true; current: number; total: number; fileName: string; error: string };

const SHARED_INSTANCE_QUERY_KEYS = [["instances"], ["logs"]] as const;

function resetCreateDraft(
  setShowCreate: (value: boolean) => void,
  setNewDir: (value: string) => void,
) {
  setShowCreate(false);
  setNewDir("");
}

export function InstancesPage() {
  const queryClient = useQueryClient();
  const { data: instances = [], isLoading } = useInstances();
  const createMutation = useCreateInstance();
  const { selectedInstanceId, setSelectedInstance } = useAppStore();
  const setConfigTree = useConfigsStore((state) => state.setConfigTree);
  const [instanceSearch, setInstanceSearch] = useSessionPageState("instances.search", "");
  const [loaderFilter, setLoaderFilter] = useSessionPageState<LoaderType | "all">("instances.loader", "all");
  const [versionFilter, setVersionFilter] = useSessionPageState("instances.version", "");
  const [showCreate, setShowCreate] = useState(false);
  const [editingInstance, setEditingInstance] = useState<Instance | null>(null);
  const [pendingExportInstance, setPendingExportInstance] = useState<Instance | null>(null);
  const [pendingDeleteInstance, setPendingDeleteInstance] = useState<Instance | null>(null);
  const [deleteInstanceName, setDeleteInstanceName] = useState("");
  const [deleteInstanceFiles, setDeleteInstanceFiles] = useState(false);
  const [newDir, setNewDir] = useState("");
  const instanceLoadRunning = useInstanceLoadJob((job) => job.status === "running");
  const instanceFileRunning = useInstanceFileJob((job) => job.status === "running");
  const [importProgress, setImportProgress] = useState<ImportProgressState>({
    active: false,
    current: 0,
    total: 0,
    fileName: "",
    error: null,
  });
  const exportInstanceId = pendingExportInstance?.id ?? null;
  const { data: exportMods = [] } = useMods(exportInstanceId);
  const { data: exportCategories = [] } = useCategories(exportInstanceId);
  const resetCreateForm = () =>
    resetCreateDraft(setShowCreate, setNewDir);

  const filtered = useMemo(
    () => filterInstances(instances, instanceSearch).filter((instance) =>
      (loaderFilter === "all" || instance.loader === loaderFilter) &&
      (versionFilter === "" || (versionFilter === "__unset__" ? !instance.mcVersion : instance.mcVersion === versionFilter))
    ),
    [instances, instanceSearch, loaderFilter, versionFilter]
  );
  const selectedInstance = instances.find((instance) => instance.id === selectedInstanceId) ?? null;

  const updateMutation = useMutation({
    mutationFn: (input: UpdateInstanceInput) => api.instances.update(input),
    onSuccess: (instance) => {
      queryClient.invalidateQueries({ queryKey: ["instances"] });
      queryClient.invalidateQueries({ queryKey: ["instance", instance.id] });
    },
  });

  const handleCreate = async () => {
    if (!newDir.trim()) {
      window.alert("Please select a game directory.");
      return;
    }

    const settings = await api.settings.get();
    const instance = await createMutation.mutateAsync({
      name: "",
      gameDir: newDir.trim(),
      loader: "unknown",
      mcVersion: null,
    });

    setSelectedInstance(instance.id);
    resetCreateForm();
    if (settings.autoScanOnInstanceAdd) {
      startInstanceLoadJob(instance, settings.autoAuditAfterScan, queryClient);
    } else {
      void queryClient.invalidateQueries({ queryKey: ["instances"] });
    }
  };

  const scanImportedInstanceContent = async (
    instance: Instance,
    auditAfterScan: boolean
  ) => {
    setSelectedInstance(instance.id);

    const [modsResult, resourcePacksResult, shaderPacksResult, datapacksResult, configResult] =
      await Promise.allSettled([
        api.mods.scan(instance.id),
        api.packs.scan(instance.id, "resourcePack"),
        api.packs.scan(instance.id, "shaderPack"),
        api.packs.scan(instance.id, "datapack"),
        api.configs.scanTree(getResolvedConfigPath(instance)),
      ]);

    if (configResult.status === "fulfilled") {
      setConfigTree(configResult.value);
    }

    const failures = [
      preloadFailure("Mods", modsResult),
      preloadFailure("Resource packs", resourcePacksResult),
      preloadFailure("Shader packs", shaderPacksResult),
      preloadFailure("Datapacks", datapacksResult),
      preloadFailure("Configs", configResult),
    ].filter(Boolean);

    await Promise.allSettled([
      queryClient.invalidateQueries({ queryKey: ["instances"] }),
      ...SHARED_INSTANCE_QUERY_KEYS
        .filter(([key]) => key !== "instances")
        .map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      queryClient.invalidateQueries({ queryKey: ["instance", instance.id] }),
      queryClient.invalidateQueries({ queryKey: ["mods", instance.id] }),
      queryClient.invalidateQueries({
        queryKey: ["packs", instance.id, "resourcePack"],
      }),
      queryClient.invalidateQueries({
        queryKey: ["packs", instance.id, "shaderPack"],
      }),
      queryClient.invalidateQueries({
        queryKey: ["packs", instance.id, "datapack"],
      }),
      queryClient.invalidateQueries({ queryKey: ["categories", instance.id] }),
      queryClient.prefetchQuery({
        queryKey: ["mods", instance.id],
        queryFn: () => api.mods.list(instance.id),
      }),
      queryClient.prefetchQuery({
        queryKey: ["packs", instance.id, "resourcePack"],
        queryFn: () => api.packs.list(instance.id, "resourcePack"),
      }),
      queryClient.prefetchQuery({
        queryKey: ["packs", instance.id, "shaderPack"],
        queryFn: () => api.packs.list(instance.id, "shaderPack"),
      }),
      queryClient.prefetchQuery({
        queryKey: ["packs", instance.id, "datapack"],
        queryFn: () => api.packs.list(instance.id, "datapack"),
      }),
    ]);

    if (auditAfterScan && modsResult.status === "fulfilled") {
      startPackHealthJob(instance, queryClient);
    }

    if (failures.length > 0) {
      throw new Error(
        `The ZIP imported, but some content could not be read:\n${failures.join("\n")}`
      );
    }
  };

  const handlePickCreateDir = async () => {
    const selected = await open({ directory: true, multiple: false });
    if (selected && typeof selected === "string") {
      setNewDir(selected);
    }
  };

  const handleImport = async () => {
    const file = await open({
      multiple: false,
      filters: [{ name: "ZIP", extensions: ["zip"] }],
    });
    if (!file || typeof file !== "string") return;

    const settings = await api.settings.get();
    const dest =
      settings.instancesDir ??
      (await api.scan.defaultPath())?.replace(".minecraft", "modpacks") ??
      "";

    const name = prompt("Instance name:", "Imported Modpack");
    if (!name) return;

    setImportProgress({
      active: true,
      current: 0,
      total: 4,
      fileName: "Preparing import destination...",
      error: null,
    });

    try {
      setImportProgress({
        active: true,
        current: 1,
        total: 4,
        fileName: "Importing ZIP archive and Modly metadata...",
        error: null,
      });
      const importedInstance = await api.instances.importZip(name, file, dest);

      setImportProgress({
        active: true,
        current: 2,
        total: 4,
        fileName: "Reading imported mods, packs, and configs...",
        error: null,
      });
      await scanImportedInstanceContent(importedInstance, settings.autoAuditAfterScan);

      setImportProgress({
        active: true,
        current: 3,
        total: 4,
        fileName: "Refreshing imported instances...",
        error: null,
      });
      await queryClient.invalidateQueries({ queryKey: ["instances"] });

      setImportProgress({
        active: false,
        current: 0,
        total: 0,
        fileName: "",
        error: null,
      });
    } catch (error) {
      setImportProgress({
        active: true,
        current: 3,
        total: 4,
        fileName: "Import failed",
        error: String(error),
      });
    }
  };

  const handleExport = async (
    instance: Instance,
    options: Omit<ExportInstanceZipInput, "instanceId" | "outputPath">
  ) => {
    const settings = await api.settings.get();
    const exportPath = await save({
      defaultPath: buildExportDefaultPath(
        settings.exportModpackDir,
        `${instance.name}.zip`
      ),
      filters: [{ name: "ZIP Archive", extensions: ["zip"] }],
    });
    if (!exportPath) {
      setPendingExportInstance(null);
      return;
    }

    startInstanceExportZipJob(instance, {
      instanceId: instance.id,
      outputPath: exportPath,
      ...options,
    }, queryClient);
    setPendingExportInstance(null);
  };

  const confirmDelete = (instance: Instance) => {
    setPendingDeleteInstance(instance);
    setDeleteInstanceName("");
    setDeleteInstanceFiles(false);
  };

  const handleDelete = () => {
    if (!pendingDeleteInstance) return;
    if (!startDeleteInstanceJob(pendingDeleteInstance, deleteInstanceFiles, queryClient)) return;
    if (editingInstance?.id === pendingDeleteInstance.id) {
      setEditingInstance(null);
    }
    setPendingDeleteInstance(null);
    setDeleteInstanceName("");
    setDeleteInstanceFiles(false);
  };

  return (
    <div className="flex flex-col gap-5">
      <PageShell
        title="Instances"
        controls={
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <Button variant="ghost" className="bg-transparent hover:bg-transparent data-[state=open]:text-[var(--color-primary)]" aria-label="Instance actions">
                <Menu aria-hidden="true" className="h-4 w-4" />
                Actions
              </Button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content align="end" sideOffset={6} className="modly-dropdown-motion z-50 w-48 rounded-md border border-[var(--color-border)] bg-[var(--color-card)] p-1 ring-1 ring-white/25 shadow-[0_0_14px_rgba(255,255,255,0.18)]">
                <DropdownMenu.Item disabled={importProgress.active || instanceLoadRunning} onSelect={() => setShowCreate(true)} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-sm px-3 py-2 text-sm outline-none data-[highlighted]:text-[var(--color-primary)] data-[disabled]:pointer-events-none data-[disabled]:opacity-50">
                  <Plus aria-hidden="true" className="h-4 w-4" />New Instance
                </DropdownMenu.Item>
                <DropdownMenu.Item disabled={importProgress.active} onSelect={() => void handleImport()} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-sm px-3 py-2 text-sm outline-none data-[highlighted]:text-[var(--color-primary)] data-[disabled]:pointer-events-none data-[disabled]:opacity-50">
                  <Import aria-hidden="true" className="h-4 w-4" />Import ZIP
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        }
      />

      <PageToolbar
        search={
          <div className="flex min-w-[12rem] max-w-lg flex-1 items-center gap-2">
            <PageSearchBar
              value={instanceSearch}
              onChange={setInstanceSearch}
              placeholder="Search instances by name, path, version..."
              clearable
              activityLabel="instances"
            />
            <InstanceFilters
              instances={instances}
              loader={loaderFilter}
              version={versionFilter}
              onLoaderChange={setLoaderFilter}
              onVersionChange={setVersionFilter}
              onClear={() => { setInstanceSearch(""); setLoaderFilter("all"); setVersionFilter(""); }}
              showClear={instanceSearch.trim().length > 0 || loaderFilter !== "all" || versionFilter !== ""}
            />
          </div>
        }
      />

      <Dialog open={showCreate} onOpenChange={(open) => {
        if (createMutation.isPending) return;
        if (open) setShowCreate(true);
        else resetCreateForm();
      }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create Instance</DialogTitle>
            <DialogDescription className="sr-only">Select a game directory to create an instance.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="new-instance-game-dir">Game Directory *</Label>
              <div className="relative">
                <Input
                  id="new-instance-game-dir"
                  value={newDir}
                  onChange={(e) => setNewDir(e.target.value)}
                  placeholder="C:\\Games\\MyModpack"
                  aria-required="true"
                  className="pr-11"
                />
                <span className="absolute right-0.5 top-1/2 -translate-y-1/2">
                  <Tooltip content="Browse game directory">
                    <Button type="button" variant="ghost" size="icon" className="h-8 w-8 bg-transparent text-[var(--color-muted-foreground)] hover:bg-transparent hover:text-[var(--color-primary)]" onClick={handlePickCreateDir} aria-label="Browse game directory">
                      <FolderOpen aria-hidden="true" className="h-4 w-4" />
                    </Button>
                  </Tooltip>
                </span>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button
                variant="ghost"
                onClick={resetCreateForm}
                disabled={createMutation.isPending}
              >
                Cancel
              </Button>
              <Button
                onClick={() => void handleCreate()}
                disabled={createMutation.isPending || instanceLoadRunning}
              >
                Create
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <ImportProgressOverlay
        state={importProgress}
        onClose={() =>
          setImportProgress({
            active: false,
            current: 0,
            total: 0,
            fileName: "",
            error: null,
          })
        }
      />
      {isLoading ? (
        <InstanceGridSkeleton />
      ) : filtered.length === 0 ? (
        <Card>
          <CardContent className="flex h-48 flex-col items-center justify-center gap-2 p-6">
            <p className="text-[var(--color-muted-foreground)]">
              {instances.length > 0
                ? "No instances match your search or filters"
                : "No instances yet"}
            </p>
            {instances.length === 0 ? (
              <Button onClick={() => setShowCreate(true)}>
                <Plus className="h-4 w-4" />
                Create instance
              </Button>
            ) : (
              <Button variant="outline" onClick={() => { setInstanceSearch(""); setLoaderFilter("all"); setVersionFilter(""); }}>
                Clear filters
              </Button>
            )}
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((instance) => (
            <InstanceCard
              key={instance.id}
              instance={instance}
              selected={selectedInstanceId === instance.id}
              fileJobRunning={instanceFileRunning}
              onClick={() => {
                setSelectedInstance(instance.id);
              }}
              onEdit={() => setEditingInstance(instance)}
              onExport={() => setPendingExportInstance(instance)}
              onOpenFolder={() => api.files.openInExplorer(instance.gameDir)}
              onDuplicate={() => { startDuplicateInstanceJob(instance, queryClient); }}
              onDelete={() => {
                confirmDelete(instance);
              }}
            />
          ))}
        </div>
      )}
      {selectedInstance && <InstancePackProfile instanceId={selectedInstance.id} instanceName={selectedInstance.name} />}
      <ConfirmDialog
        open={pendingDeleteInstance !== null}
        title="Delete Instance"
        description={`Type "${pendingDeleteInstance?.name ?? ""}" to confirm deletion.`}
        confirmLabel={deleteInstanceFiles ? "Delete Instance and Files" : "Delete Instance"}
        onConfirm={() => {
          handleDelete();
        }}
        onOpenChange={(open) => {
          if (!open) {
            setPendingDeleteInstance(null);
            setDeleteInstanceName("");
            setDeleteInstanceFiles(false);
          }
        }}
        confirmDisabled={
          !pendingDeleteInstance ||
          deleteInstanceName.trim() !== pendingDeleteInstance.name ||
          instanceFileRunning
        }
      >
        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="delete-instance-name">Instance name</Label>
            <Input
              id="delete-instance-name"
              value={deleteInstanceName}
              onChange={(event) => setDeleteInstanceName(event.target.value)}
              placeholder={pendingDeleteInstance?.name ?? ""}
              autoFocus
            />
          </div>
          <div className="flex min-h-11 items-center gap-1">
            <SelectionCheckbox state={deleteInstanceFiles ? "checked" : "empty"} onClick={() => setDeleteInstanceFiles((value) => !value)} aria-label="Include Instance files?" />
            <button type="button" onClick={() => setDeleteInstanceFiles((value) => !value)} className="flex min-h-11 items-center text-left text-sm text-[var(--color-foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
              Include Instance files?
            </button>
            <Tooltip content="Deletes the instance's game folder, including any mods, configs, worlds, resource packs, shader packs, and datapacks stored there. Custom folders outside it are kept.">
              <button type="button" className="inline-flex h-10 w-10 items-center justify-center text-[var(--color-muted-foreground)] hover:text-[var(--color-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]" aria-label="Instance files are files in the game folder, such as mods, configs, worlds, resource packs, shader packs, and datapacks. Custom folders outside it are kept.">
                <Info aria-hidden="true" className="h-4 w-4" />
              </button>
            </Tooltip>
          </div>
        </div>
      </ConfirmDialog>
      <ExportZipDialog
        instance={pendingExportInstance}
        open={pendingExportInstance !== null}
        mods={exportMods}
        categories={exportCategories}
        onOpenChange={(open) => !open && setPendingExportInstance(null)}
        onConfirm={handleExport}
      />
      <InstanceEditDialog
        instance={editingInstance}
        open={!!editingInstance}
        onOpenChange={(open) => !open && setEditingInstance(null)}
        onSave={async (input) => {
          const updated = await updateMutation.mutateAsync(input);
          setSelectedInstance(updated.id);
          setEditingInstance(null);
        }}
        saving={updateMutation.isPending}
      />
    </div>
  );
}
function InstanceGridSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading instances" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {Array.from({ length: 6 }, (_, index) => (
        <Card key={index}>
          <CardHeader className="pb-2">
            <div className="flex items-start justify-between">
              <div className="flex items-center gap-3">
                <Skeleton className="h-10 w-10" />
                <div className="space-y-2"><Skeleton className="h-4 w-28" /><Skeleton className="h-3 w-20" /></div>
              </div>
              <Skeleton className="h-6 w-14" />
            </div>
          </CardHeader>
          <CardContent className="space-y-4"><Skeleton className="h-3 w-32" /><div className="flex gap-2"><Skeleton className="h-8 w-8" /><Skeleton className="h-8 w-8" /><Skeleton className="h-8 w-8" /></div></CardContent>
        </Card>
      ))}
    </div>
  );
}

function preloadFailure(
  label: string,
  result: PromiseSettledResult<unknown>
): string | null {
  if (result.status === "fulfilled") return null;
  return `${label}: ${String(result.reason)}`;
}

function ImportProgressOverlay({
  state,
  onClose,
}: {
  state: ImportProgressState;
  onClose: () => void;
}) {
  if (!state.active) return null;

  const loading = state.error === null;
  const completed = Math.min(state.current + 1, state.total || 1);
  const value = Math.round((completed / Math.max(state.total, 1)) * 100);

  return (
    <div
      className="fixed inset-0 z-[95] flex items-center justify-center bg-black/75 px-4"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="import-progress-title"
      aria-describedby="import-progress-description"
    >
      <div className="w-full max-w-md rounded-lg border border-[var(--color-border)] bg-[var(--color-card)] p-6 shadow-2xl">
        <div className="flex items-start gap-4">
          <div className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-[var(--color-muted)]">
            {loading ? (
              <Loader2 className="h-5 w-5 animate-spin text-[var(--color-primary)]" />
            ) : (
              <XCircle className="h-5 w-5 text-[var(--color-destructive)]" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <h2 id="import-progress-title" className="text-base font-semibold">
              {loading ? "Importing ZIP" : "Import failed"}
            </h2>
            <p
              id="import-progress-description"
              className="mt-2 text-sm text-[var(--color-muted-foreground)]"
            >
              {loading
                ? "Importing archive..."
                : "Import failed."}
            </p>
            <div className="mt-5 space-y-3">
              <Progress value={loading ? value : 100} />
              <div className="flex justify-between gap-3 text-sm">
                <span className="min-w-0 truncate text-[var(--color-foreground)]">
                  {state.fileName || "Preparing..."}
                </span>
                <span className="shrink-0 text-[var(--color-muted-foreground)]">
                  {completed} / {Math.max(state.total, 1)}
                </span>
              </div>
            </div>
            {state.error && (
              <pre className="mt-4 max-h-32 overflow-auto whitespace-pre-wrap rounded-md border border-[var(--color-border)] bg-[var(--color-background)] p-3 text-xs text-[var(--color-muted-foreground)]">
                {state.error}
              </pre>
            )}
            {!loading && (
              <Button className="mt-5" onClick={onClose}>
                Close
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
