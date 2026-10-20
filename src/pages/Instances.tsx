import { useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { open, save } from "@tauri-apps/plugin-dialog";
import { CheckCircle2, FolderOpen, Loader2, Plus, Import, XCircle } from "lucide-react";
import { PageShell } from "@/components/layout/PageShell";
import { PageSearchBar } from "@/components/layout/PageSearchBar";
import { PageToolbar } from "@/components/layout/PageToolbar";
import { ExportZipDialog } from "@/components/instances/ExportZipDialog";
import { InstanceCard } from "@/components/instances/InstanceCard";
import { InstanceEditDialog } from "@/components/instances/InstanceEditDialog";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import {
  useInstances,
  useCreateInstance,
  useDeleteInstance,
} from "@/hooks/useInstances";
import { useCategories } from "@/hooks/useCategories";
import { useMods } from "@/hooks/useMods";
import { useAppStore, filterInstances } from "@/store/app";
import { startModAuditJob } from "@/store/mod-audit-job";
import { useConfigsStore } from "@/store/configsStore";
import { api } from "@/lib/api";
import { buildExportDefaultPath } from "@/lib/export-paths";
import { getResolvedConfigPath } from "@/lib/instance-paths";
import type {
  ExportInstanceZipInput,
  Instance,
  UpdateInstanceInput,
} from "@/lib/types";

type PreloadState =
  | { status: "idle"; step: string; error: null }
  | { status: "loading"; step: string; error: null }
  | { status: "error"; step: string; error: string };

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
  const deleteMutation = useDeleteInstance();
  const { selectedInstanceId, setSelectedInstance } = useAppStore();
  const setConfigTree = useConfigsStore((state) => state.setConfigTree);
  const [instanceSearch, setInstanceSearch] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [editingInstance, setEditingInstance] = useState<Instance | null>(null);
  const [pendingExportInstance, setPendingExportInstance] = useState<Instance | null>(null);
  const [pendingDeleteInstance, setPendingDeleteInstance] = useState<Instance | null>(null);
  const [deleteInstanceName, setDeleteInstanceName] = useState("");
  const [deleteInstanceFiles, setDeleteInstanceFiles] = useState(false);
  const [newDir, setNewDir] = useState("");
  const [preload, setPreload] = useState<PreloadState>({
    status: "idle",
    step: "",
    error: null,
  });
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
    () => filterInstances(instances, instanceSearch),
    [instances, instanceSearch]
  );

  const updateMutation = useMutation({
    mutationFn: (input: UpdateInstanceInput) => api.instances.update(input),
    onSuccess: (instance) => {
      queryClient.invalidateQueries({ queryKey: ["instances"] });
      queryClient.invalidateQueries({ queryKey: ["instance", instance.id] });
    },
  });

  const exportMutation = useMutation({
    mutationFn: (input: ExportInstanceZipInput) => api.instances.exportZip(input),
  });

  const handleCreate = async () => {
    if (!newDir.trim()) {
      window.alert("Please select a game directory.");
      return;
    }

    const instance = await createMutation.mutateAsync({
      name: "",
      gameDir: newDir.trim(),
      loader: "unknown",
      mcVersion: null,
    });

    const settings = await api.settings.get();
    if (settings.autoScanOnInstanceAdd) {
      await preloadInstanceContent(instance, settings.autoAuditAfterScan);
    } else {
      setSelectedInstance(instance.id);
      queryClient.invalidateQueries({ queryKey: ["instances"] });
      resetCreateForm();
    }
  };

  const preloadInstanceContent = async (instance: Instance, auditAfterScan: boolean) => {
    setPreload({
      status: "loading",
      step: "Scanning mods, DSR pack folders, and config files...",
      error: null,
    });
    setSelectedInstance(instance.id);

    try {
      const [
        modsResult,
        resourcePacksResult,
        shaderPacksResult,
        datapacksResult,
        configResult,
      ] =
        await Promise.allSettled([
          api.mods.scan(instance.id),
          api.packs.scan(instance.id, "resourcePack"),
          api.packs.scan(instance.id, "shaderPack"),
          api.packs.scan(instance.id, "datapack"),
          api.configs.scanTree(getResolvedConfigPath(instance)),
        ]);

      const failures = [
        preloadFailure("Mods", modsResult),
        preloadFailure("DSR resource packs", resourcePacksResult),
        preloadFailure("DSR shader packs", shaderPacksResult),
        preloadFailure("DSR datapacks", datapacksResult),
        preloadFailure("Configs", configResult),
      ].filter(Boolean);

      if (configResult.status === "fulfilled") {
        setConfigTree(configResult.value);
      }

      await Promise.allSettled([
        ...SHARED_INSTANCE_QUERY_KEYS.map((queryKey) =>
          queryClient.invalidateQueries({ queryKey })
        ),
        queryClient.invalidateQueries({ queryKey: ["instances"] }),
        queryClient.invalidateQueries({ queryKey: ["mods", instance.id] }),
        queryClient.invalidateQueries({
          queryKey: ["mod-integrity-audit", instance.id],
        }),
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
        startModAuditJob(instance.id, queryClient);
      }

      if (failures.length > 0) {
        setPreload({
          status: "error",
          step: "The instance was created, but some content could not be pre-loaded.",
          error: failures.join("\n"),
        });
        return;
      }

      setPreload({ status: "idle", step: "", error: null });
      resetCreateForm();
    } catch (error) {
      setPreload({
        status: "error",
        step: "The instance was created, but content pre-loading failed.",
        error: String(error),
      });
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
        queryKey: ["mod-integrity-audit", instance.id],
      }),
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
      startModAuditJob(instance.id, queryClient);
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

    await exportMutation.mutateAsync({
      instanceId: instance.id,
      outputPath: exportPath,
      ...options,
    });
    setPendingExportInstance(null);
  };

  const confirmDelete = (instance: Instance) => {
    setPendingDeleteInstance(instance);
    setDeleteInstanceName("");
    setDeleteInstanceFiles(false);
  };

  const handleDelete = async () => {
    if (!pendingDeleteInstance) return;
    await deleteMutation.mutateAsync({
      id: pendingDeleteInstance.id,
      deleteFiles: deleteInstanceFiles,
    });

    if (selectedInstanceId === pendingDeleteInstance.id) {
      setSelectedInstance(null);
    }
    if (editingInstance?.id === pendingDeleteInstance.id) {
      setEditingInstance(null);
    }
    setPendingDeleteInstance(null);
    setDeleteInstanceName("");
    setDeleteInstanceFiles(false);
  };

  const description =
    instances.length > 0 ? (
      <>
        Manage modpack profiles and instance folders
        <span className="ml-1 text-[var(--color-foreground)]">
          - {filtered.length} of {instances.length} shown
        </span>
      </>
    ) : (
      "Manage modpack profiles and instance folders"
    );

  return (
    <div className="flex flex-col gap-5">
      <PageShell
        title="Instances"
        description={description}
        controls={
          <>
            <Button variant="outline" onClick={handleImport} disabled={importProgress.active}>
              {importProgress.active ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Import className="h-4 w-4" />
              )}
              {importProgress.active ? "Importing ZIP" : "Import ZIP"}
            </Button>
            <Button onClick={() => setShowCreate(true)} disabled={importProgress.active}>
              <Plus className="h-4 w-4" />
              New Instance
            </Button>
          </>
        }
      />

      <PageToolbar
        search={
          <PageSearchBar
            value={instanceSearch}
            onChange={setInstanceSearch}
            placeholder="Search instances by name, path, version..."
            activityLabel="instances"
          />
        }
      />

      {showCreate && (
        <Card>
          <CardHeader>
            <CardTitle>Create Instance</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <div className="space-y-2">
                <Label>Game Directory *</Label>
                <div className="flex gap-2">
                  <Input
                    value={newDir}
                    onChange={(e) => setNewDir(e.target.value)}
                    placeholder="C:\\Games\\MyModpack"
                    aria-required="true"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    onClick={handlePickCreateDir}
                    aria-label="Select game directory"
                    title="Select game directory"
                  >
                    <FolderOpen className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            </div>
            <p className="text-xs text-[var(--color-muted-foreground)]">
              Modly creates the instance, then reads this folder to detect its name, loader, and Minecraft version. You can edit any detected value afterward.
            </p>
            <div className="flex gap-2">
              <Button
                onClick={handleCreate}
                disabled={createMutation.isPending || preload.status === "loading"}
              >
                Create
              </Button>
              <Button
                variant="ghost"
                onClick={() => setShowCreate(false)}
                disabled={preload.status === "loading"}
              >
                Cancel
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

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
      <InstancePreloadOverlay
        state={preload}
        onClose={() => setPreload({ status: "idle", step: "", error: null })}
      />

      {isLoading ? (
        <InstanceGridSkeleton />
      ) : filtered.length === 0 ? (
        <Card>
          <CardContent className="flex h-48 flex-col items-center justify-center gap-2 p-6">
            <p className="text-[var(--color-muted-foreground)]">
              {instances.length > 0
                ? "No instances match your search"
                : "No instances yet"}
            </p>
            {instances.length === 0 ? (
              <Button onClick={() => setShowCreate(true)}>
                <Plus className="h-4 w-4" />
                Create instance
              </Button>
            ) : (
              <Button variant="outline" onClick={() => setInstanceSearch("")}>
                Clear search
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
              onClick={() => {
                setSelectedInstance(instance.id);
              }}
              onEdit={() => setEditingInstance(instance)}
              onExport={() => setPendingExportInstance(instance)}
              onOpenFolder={() => api.files.openInExplorer(instance.gameDir)}
              onDuplicate={async () => {
                const name = `${instance.name} (Copy)`;
                const dir = `${instance.gameDir}_copy`;
                await api.instances.duplicate(instance.id, name, dir);
                queryClient.invalidateQueries({ queryKey: ["instances"] });
              }}
              onDelete={() => {
                confirmDelete(instance);
              }}
            />
          ))}
        </div>
      )}
      <ConfirmDialog
        open={pendingDeleteInstance !== null}
        title="Delete instance"
        description={`Type "${pendingDeleteInstance?.name ?? ""}" to confirm deletion.`}
        confirmLabel={deleteInstanceFiles ? "Delete Instance and Files" : "Delete Instance"}
        onConfirm={() => {
          void handleDelete();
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
          deleteMutation.isPending
        }
      >
        <div className="space-y-4">
          <p className="text-sm text-[var(--color-muted-foreground)]">
            This removes the instance from the app.
          </p>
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
          <label className="flex items-start gap-3 rounded-md border border-[var(--color-border)] bg-[var(--color-muted)]/40 px-3 py-3 text-sm">
            <input
              type="checkbox"
              className="mt-0.5 h-4 w-4 rounded border border-[var(--color-input)] bg-[var(--color-card)]"
              checked={deleteInstanceFiles}
              onChange={(event) => setDeleteInstanceFiles(event.target.checked)}
            />
            <span className="text-[var(--color-muted-foreground)]">
              Also delete the instance files from disk at
              <span className="mt-1 block break-all text-[var(--color-foreground)]">
                {pendingDeleteInstance?.gameDir ?? ""}
              </span>
            </span>
          </label>
        </div>
      </ConfirmDialog>
      <ExportZipDialog
        instance={pendingExportInstance}
        open={pendingExportInstance !== null}
        mods={exportMods}
        categories={exportCategories}
        exporting={exportMutation.isPending}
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
        onExport={async (instance) => {
          setPendingExportInstance(instance);
        }}
        exporting={exportMutation.isPending}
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

function InstancePreloadOverlay({
  state,
  onClose,
}: {
  state: PreloadState;
  onClose: () => void;
}) {
  if (state.status === "idle") return null;

  const loading = state.status === "loading";

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 px-4"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="instance-preload-title"
      aria-describedby="instance-preload-description"
    >
      <div className="w-full max-w-md rounded-lg border border-[var(--color-border)] bg-[var(--color-card)] p-6 shadow-2xl">
        <div className="flex items-start gap-4">
          <div className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-[var(--color-muted)]">
            {loading ? (
              <Loader2 className="h-5 w-5 animate-spin text-[var(--color-primary)]" />
            ) : state.error ? (
              <XCircle className="h-5 w-5 text-[var(--color-destructive)]" />
            ) : (
              <CheckCircle2 className="h-5 w-5 text-[var(--color-accent)]" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <h2 id="instance-preload-title" className="text-base font-semibold">
              {loading ? "Loading instance" : "Load failed"}
            </h2>
            <p
              id="instance-preload-description"
              className="mt-2 text-sm text-[var(--color-muted-foreground)]"
            >
              {state.step}
            </p>
            {loading && (
              <div className="mt-5 h-2 overflow-hidden rounded-full bg-[var(--color-muted)]">
                <div className="h-full w-1/2 animate-[splash-progress_1.15s_ease-in-out_infinite] rounded-full bg-gradient-to-r from-[var(--color-primary)] to-[var(--color-accent)]" />
              </div>
            )}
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
