import { useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { save } from "@tauri-apps/plugin-dialog";
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  FolderOpen,
  FolderSearch,
  RefreshCw,
  Heart,
  Layers,
  Package,
  ScrollText,
  PackageOpen,
} from "lucide-react";
import { EmptyState } from "@/components/ui/empty-state";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { ThemedSelect } from "@/components/ui/themed-select";
import { Skeleton } from "@/components/ui/skeleton";
import { ExportZipDialog } from "@/components/instances/ExportZipDialog";
import { PageShell } from "@/components/layout/PageShell";
import { Dot, Legend, Panel, SegmentBar, scaleSegments, type Tone } from "@/components/layout/Panel";
import { useCategories } from "@/hooks/useCategories";
import { useInstances } from "@/hooks/useInstances";
import { useMods } from "@/hooks/useMods";
import { usePacks } from "@/hooks/usePacks";
import { useAppStore } from "@/store/app";
import { startPackHealthJob, usePackHealthJob } from "@/store/pack-health-job";
import { startInstanceExportZipJob, useExportZipJob } from "@/store/export-zip-job";
import { api } from "@/lib/api";
import { categoryColor } from "@/lib/category-color";
import { buildExportDefaultPath } from "@/lib/export-paths";
import { getResolvedConfigPath } from "@/lib/instance-paths";
import { formatDate } from "@/lib/utils";
import type {
  ConfigTreeNode,
  Instance,
  MinecraftScanResult,
  ModFile,
} from "@/lib/types";

export function DashboardPage() {
  const queryClient = useQueryClient();
  const { selectedInstanceId, setSelectedInstance } = useAppStore();
  const { data: instances = [], isLoading: instancesLoading } = useInstances();
  const selectedInstance =
    instances.find((instance) => instance.id === selectedInstanceId) ??
    instances[0] ??
    null;

  const instanceId = selectedInstance?.id ?? null;
  const { data: mods = [], isLoading: modsLoading } = useMods(instanceId);
  const { data: categories = [], isLoading: categoriesLoading } = useCategories(instanceId);
  const { data: latestHealthCheck = null } = useQuery({
    queryKey: ["pack-health-saved", instanceId],
    queryFn: () => api.mods.healthLatest(instanceId!),
    enabled: !!instanceId,
  });
  const { data: resourcePacks = [], isLoading: resourcePacksLoading } = usePacks(instanceId, "resourcePack");
  const { data: shaderPacks = [], isLoading: shaderPacksLoading } = usePacks(instanceId, "shaderPack");
  const { data: datapacks = [], isLoading: datapacksLoading } = usePacks(instanceId, "datapack");
  const healthRunning = usePackHealthJob((job) => job.status === "running");
  const [exportDialogOpen, setExportDialogOpen] = useState(false);
  const [attentionOpen, setAttentionOpen] = useState(false);
  const resolvedConfigPath = selectedInstance
    ? getResolvedConfigPath(selectedInstance)
    : null;

  const { data: scanSummary, isLoading: scanSummaryLoading } = useQuery({
    queryKey: ["dashboard-scan-summary", selectedInstance?.gameDir],
    queryFn: () => api.scan.path(selectedInstance!.gameDir),
    enabled: !!selectedInstance,
    staleTime: 60_000,
  });

  const { data: configTree = [], isLoading: configTreeLoading } = useQuery({
    queryKey: ["dashboard-config-tree", resolvedConfigPath],
    queryFn: () => api.configs.scanTree(resolvedConfigPath!),
    enabled: !!resolvedConfigPath,
    staleTime: 60_000,
  });

  const { data: logs = [] } = useQuery({
    queryKey: ["logs"],
    queryFn: () => api.files.logs(500),
    staleTime: 10_000,
  });

  const scanAllMutation = useMutation({
    mutationFn: async (instance: Instance) => {
      const settings = await api.settings.get();
      const [modScan] = await Promise.allSettled([
        api.mods.scan(instance.id),
        api.packs.scan(instance.id, "resourcePack"),
        api.packs.scan(instance.id, "shaderPack"),
        api.packs.scan(instance.id, "datapack"),
        api.configs.scanTree(getResolvedConfigPath(instance)),
        api.scan.path(instance.gameDir),
      ]);
      if (settings.autoAuditAfterScan && modScan.status === "fulfilled") startPackHealthJob(instance, queryClient);
    },
    onSuccess: async (_, instance) => {
      await Promise.allSettled([
        queryClient.invalidateQueries({ queryKey: ["instances"] }),
        queryClient.invalidateQueries({ queryKey: ["mods", instance.id] }),
        queryClient.invalidateQueries({ queryKey: ["pack-health", instance.id] }),
        queryClient.invalidateQueries({ queryKey: ["packs", instance.id] }),
        queryClient.invalidateQueries({
          queryKey: ["dashboard-scan-summary", instance.gameDir],
        }),
        queryClient.invalidateQueries({
          queryKey: ["dashboard-config-tree", getResolvedConfigPath(instance)],
        }),
        queryClient.invalidateQueries({ queryKey: ["logs"] }),
      ]);
    },
  });

  const exportRunning = useExportZipJob((job) => job.status === "running");

  const recentActivity = useMemo(() => logs.slice(0, 10), [logs]);
  const dashboardLoading =
    !!selectedInstance &&
    (modsLoading ||
      categoriesLoading ||
      resourcePacksLoading ||
      shaderPacksLoading ||
      datapacksLoading ||
      scanSummaryLoading ||
      configTreeLoading);
  const planningStats = useMemo(
    () =>
      getPlanningStats(
        mods,
        resourcePacks.length,
        shaderPacks.length,
        datapacks.length,
        configTree
      ),
    [mods, resourcePacks.length, shaderPacks.length, datapacks.length, configTree]
  );
  const attentionItems = useMemo(
    () =>
      selectedInstance
        ? getAttentionItems({
            instance: selectedInstance,
            scanSummary,
            configCount: planningStats.configCount,
            unknownMods: planningStats.unknownMods,
            disabledMods: planningStats.disabledMods,
            uncategorizedMods: planningStats.uncategorizedMods,
            duplicateFiles: planningStats.duplicateFiles,
          })
        : [],
    [planningStats, scanSummary, selectedInstance]
  );

  const { data: updateCheck = null, isLoading: updateCheckLoading } = useQuery({
    queryKey: ["update-check-saved", instanceId],
    queryFn: () => api.updates.latest(instanceId!),
    enabled: !!instanceId,
  });
  const { data: latestCrash = null } = useQuery({
    queryKey: ["crash-latest", instanceId],
    queryFn: () => api.crash.latest(instanceId!),
    enabled: !!instanceId,
  });
  const findings = useMemo(() => latestHealthCheck?.result.findings ?? [], [latestHealthCheck]);
  // Pack Health now reports crashes itself; the saved analysis row only covers older health checks.
  const separateCrash = findings.some((finding) => finding.category === "Crashes") ? null : latestCrash;
  const severity = useMemo(() => ({
    error: findings.filter((finding) => finding.severity === "error").length,
    warning: findings.filter((finding) => finding.severity === "warning").length + attentionItems.length + (separateCrash ? 1 : 0),
    info: findings.filter((finding) => finding.severity === "info").length,
  }), [attentionItems.length, findings, separateCrash]);
  const healthTone: Tone | null = !latestHealthCheck ? null : severity.error ? "error" : severity.warning ? "warning" : "good";
  const healthLabel = !latestHealthCheck ? "Not checked" : severity.error ? "Needs attention" : severity.warning ? "Needs review" : "Healthy";
  const categoryBreakdown = useMemo(() => {
    const counts = new Map<string, { name: string; color: string | null; count: number }>();
    let uncategorized = 0;
    for (const mod of mods) {
      if (!mod.enabled) continue;
      if (mod.categories.length === 0) uncategorized += 1;
      for (const category of mod.categories) {
        const entry = counts.get(category.id) ?? { name: category.name, color: categoryColor(category), count: 0 };
        entry.count += 1;
        counts.set(category.id, entry);
      }
    }
    const rows = [...counts.entries()].map(([id, entry]) => ({ id, ...entry })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    if (uncategorized > 0) rows.push({ id: "uncategorized", name: "Uncategorized", color: null, count: uncategorized });
    return rows;
  }, [mods]);
  const newestMod = useMemo(
    () => mods.reduce<ModFile | null>((newest, mod) => (!newest || mod.installedAt > newest.installedAt ? mod : newest), null),
    [mods]
  );
  const modNames = useMemo(() => new Map(mods.map((mod) => [mod.filePath, mod.metadata?.name ?? mod.fileName])), [mods]);
  const availableUpdates = useMemo(() => updateCheck?.rows.filter((row) => row.status === "updateAvailable") ?? [], [updateCheck]);
  const oldestUpdate = useMemo(
    () => availableUpdates.reduce<(typeof availableUpdates)[number] | null>((oldest, row) =>
      !oldest || (row.releaseDate && (!oldest.releaseDate || row.releaseDate < oldest.releaseDate)) ? row : oldest, null),
    [availableUpdates]
  );
  const attentionRows = useMemo(() => {
    const rows: { key: string; label: string; detail: string; tone: Tone; to: string }[] = [];
    if (!latestHealthCheck) rows.push({ key: "health", label: "Pack Health", detail: "Not checked", tone: "note", to: "/health" });
    for (const severityLevel of ["error", "warning"] as const) {
      for (const finding of findings) {
        if (finding.severity === severityLevel) rows.push({ key: finding.id, label: finding.category, detail: finding.title, tone: severityLevel, to: `/health?category=${finding.category}` });
      }
    }
    if (separateCrash) rows.push({ key: "crash", label: "Diagnostics", detail: `${separateCrash.exceptionType ?? "Saved crash analysis"} · ${plural(separateCrash.candidates.length, "Lead")}`, tone: "warning", to: "/logs" });
    for (const item of attentionItems) rows.push({ key: item.title, label: "Pack", detail: item.title, tone: "warning", to: "/mods" });
    return rows;
  }, [attentionItems, findings, separateCrash, latestHealthCheck]);


  return (
    <div className="flex flex-col gap-6">
      <PageShell
        title="Dashboard"
        controls={selectedInstance && (
          <>
            <ThemedSelect
              className="min-w-[11rem]"
              value={instanceId ?? ""}
              onValueChange={(value) => setSelectedInstance(value || null)}
              aria-label="Select instance"
              options={instances.map((instance) => ({ value: instance.id, label: instance.name }))}
            />
            <Button variant="outline" onClick={() => api.files.openInExplorer(selectedInstance.gameDir)}>
              <FolderOpen className="h-4 w-4" />
              Open folder
            </Button>
            <Button variant="outline" onClick={() => setExportDialogOpen(true)} disabled={exportRunning}>
              <Archive className="h-4 w-4" />
              Export ZIP
            </Button>
            <Button onClick={() => scanAllMutation.mutate(selectedInstance)} disabled={scanAllMutation.isPending}>
              <RefreshCw className={`h-4 w-4 ${scanAllMutation.isPending ? "animate-spin" : ""}`} />
              Scan all
            </Button>
          </>
        )}
      />

      {instancesLoading ? (
        <DashboardSkeleton />
      ) : !selectedInstance ? (
        <EmptyDashboard />
      ) : dashboardLoading ? (
        <DashboardSkeleton />
      ) : (
        <>
          <div className="flex flex-wrap items-stretch gap-4">
            <StatCard
              icon={<Package className="h-4 w-4" />}
              label="Mods"
              value={mods.length}
              extension={newestMod && (
                <>
                  <span className="block max-w-56 truncate text-sm font-medium">{newestMod.metadata?.name ?? newestMod.fileName}</span>
                  <span className="mt-1 block text-xs text-[var(--color-muted-foreground)]">{formatDay(newestMod.installedAt)}</span>
                </>
              )}
            />
            <StatCard
              icon={<Layers className="h-4 w-4" />}
              label="Packs"
              value={resourcePacks.length + shaderPacks.length + datapacks.length}
              extension={
                <span className="grid grid-cols-[auto_auto] gap-x-4 gap-y-1 text-sm">
                  <span className="text-[var(--color-muted-foreground)]">Resource</span><span className="text-right tabular-nums">{resourcePacks.length}</span>
                  <span className="text-[var(--color-muted-foreground)]">Shader</span><span className="text-right tabular-nums">{shaderPacks.length}</span>
                  <span className="text-[var(--color-muted-foreground)]">Data</span><span className="text-right tabular-nums">{datapacks.length}</span>
                </span>
              }
            />
            <StatCard
              icon={<Download className="h-4 w-4" />}
              label="Updates"
              value={updateCheckLoading ? null : updateCheck ? availableUpdates.length : "–"}
              highlight={availableUpdates.length > 0}
              extension={oldestUpdate && (
                <>
                  <span className="block max-w-56 truncate text-sm font-medium">{modNames.get(oldestUpdate.filePath) ?? oldestUpdate.fileName}</span>
                  <span className="mt-1 block text-xs tabular-nums text-[var(--color-muted-foreground)]">{oldestUpdate.currentVersion ?? "?"} → {oldestUpdate.latestVersion ?? "?"}</span>
                  {oldestUpdate.releaseDate && <span className="block text-xs text-[var(--color-muted-foreground)]">{formatDay(oldestUpdate.releaseDate)}</span>}
                </>
              )}
            />
          </div>

          <section className="rounded-sm border border-[var(--color-border)] bg-[var(--color-card)] p-8">
            <div className="min-w-0">
              <div className="mb-6 flex items-center gap-3">
                {healthTone === "error" || healthTone === "warning"
                  ? <AlertTriangle className="h-6 w-6" style={{ color: healthTone === "error" ? "var(--color-destructive)" : "var(--color-warning)" }} />
                  : healthTone === "good" ? <CheckCircle2 className="h-6 w-6 text-[var(--color-success)]" /> : <Heart className="h-6 w-6 text-[var(--color-muted-foreground)]" />}
                <span className="text-2xl font-semibold">{healthLabel}</span>
                <Button variant="ghost" size="sm" className="ml-auto" onClick={() => startPackHealthJob(selectedInstance, queryClient)} disabled={healthRunning}>
                  <Heart className={`h-4 w-4 ${healthRunning ? "animate-pulse" : ""}`} />
                  Check
                </Button>
              </div>
              <SegmentBar segments={scaleSegments([["error", severity.error], ["warning", severity.warning], ["note", severity.info]])} label={`${severity.error} errors, ${severity.warning} warnings, ${severity.info} notes`} />
              {(latestHealthCheck || attentionRows.length > 0) && (
                <div className="mt-4 flex flex-wrap items-center gap-4">
                  {(latestHealthCheck || severity.warning > 0) && <Legend items={[["error", plural(severity.error, "Error")], ["warning", plural(severity.warning, "Warning")], ["note", plural(severity.info, "Note")]]} />}
                  {attentionRows.length > 0 && (
                    <Button variant="ghost" size="sm" className="ml-auto" aria-expanded={attentionOpen} aria-controls="attention-list" onClick={() => setAttentionOpen((open) => !open)}>
                      View Detailed
                      <ChevronDown className={`h-4 w-4 transition-transform duration-150 motion-reduce:transition-none ${attentionOpen ? "rotate-180" : ""}`} />
                    </Button>
                  )}
                </div>
              )}
              {attentionRows.length > 0 && (
                <div
                  id="attention-list"
                  inert={!attentionOpen}
                  className={`grid transition-[grid-template-rows,opacity,margin] duration-200 ease-out motion-reduce:transition-none ${attentionOpen ? "mt-6 grid-rows-[1fr] opacity-100" : "mt-0 grid-rows-[0fr] opacity-0"}`}
                >
                  <div className="min-h-0 overflow-hidden">
                    <div className="max-h-[336px] overflow-y-auto border-t border-[var(--color-border)]">
                      {attentionRows.map((row) => (
                        <Link key={row.key} to={row.to} className="grid min-h-14 grid-cols-[10px_minmax(0,1fr)_120px_16px] items-center gap-4 border-b border-[var(--color-border)] text-sm last:border-b-0 hover:text-[var(--color-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-ring)]">
                          <Dot tone={row.tone} />
                          <span className="truncate font-medium">{row.detail}</span>
                          <span className="truncate text-[var(--color-muted-foreground)]">{row.label}</span>
                          <ChevronRight aria-hidden="true" className="h-4 w-4 text-[var(--color-muted-foreground)]" />
                        </Link>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </section>

          <div className="flex flex-wrap gap-6">
            <Panel className="flex-[3_1_480px]" bodyClassName="max-h-[336px] overflow-y-auto" title="Recent activity" action={<Button asChild variant="ghost" size="sm"><Link to="/logs"><ScrollText aria-hidden="true" className="h-4 w-4" />View Logs</Link></Button>}>
              {recentActivity.length === 0 ? (
                <EmptyState icon={ScrollText} title="No activity." className="min-h-32 py-6" />
              ) : (
                recentActivity.map((log) => (
                  <div key={log.id} className="grid h-11 grid-cols-[auto_minmax(0,1fr)] items-center gap-4 whitespace-nowrap border-b border-[var(--color-border)] text-sm last:border-b-0">
                    <span className="tabular-nums text-[var(--color-muted-foreground)]" title={formatDate(log.createdAt)}>{formatShortDateTime(log.createdAt)}</span>
                    <span
                      className="truncate"
                      style={log.level === "error" ? { color: "var(--color-destructive)" } : log.level === "warn" ? { color: "var(--color-warning)" } : undefined}
                      title={log.message}
                    >
                      {log.message}
                    </span>
                  </div>
                ))
              )}
            </Panel>

            <Panel className="flex-[2_1_320px]" bodyClassName="max-h-[336px] overflow-y-auto" title="Composition">
              {categoryBreakdown.length === 0 ? (
                <EmptyState icon={PackageOpen} title="No enabled mods." className="min-h-32 py-6" />
              ) : (
                <>
                  <div role="img" aria-label={categoryBreakdown.map((row) => `${row.name} ${row.count}`).join(", ")} className="flex gap-1 pb-2 pt-6">
                    {categoryBreakdown.map((row) => (
                      <span key={row.id} className="h-6" style={{ flexGrow: row.count, background: row.color ?? "var(--color-muted-foreground)" }} />
                    ))}
                  </div>
                  {categoryBreakdown.map((row) => (
                    <div key={row.id} className="flex h-11 items-center justify-between gap-4 border-b border-[var(--color-border)] text-sm last:border-b-0">
                      <span className="inline-flex min-w-0 items-center gap-3">
                        <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0" style={{ background: row.color ?? "var(--color-muted-foreground)" }} />
                        <span className={`truncate ${row.color ? "" : "text-[var(--color-muted-foreground)]"}`}>{row.name}</span>
                      </span>
                      <span className="tabular-nums">{row.count}</span>
                    </div>
                  ))}
                </>
              )}
            </Panel>
          </div>

          <ExportZipDialog
            instance={selectedInstance}
            open={exportDialogOpen}
            mods={mods}
            categories={categories}
            onOpenChange={setExportDialogOpen}
            onConfirm={async (instance, options) => {
              const settings = await api.settings.get();
              const outputPath = await save({
                defaultPath: buildExportDefaultPath(settings.exportModpackDir, `${instance.name}.zip`),
                filters: [{ name: "ZIP Archive", extensions: ["zip"] }],
              });
              if (!outputPath) return;
              startInstanceExportZipJob(instance, { instanceId: instance.id, outputPath, ...options }, queryClient);
              setExportDialogOpen(false);
            }}
          />
        </>
      )}
    </div>
  );
}

function StatCard({ icon, label, value, extension, highlight = false }: {
  icon: ReactNode;
  label: string;
  value: ReactNode | null;
  extension?: ReactNode;
  highlight?: boolean;
}) {
  return (
    <div
      tabIndex={extension ? 0 : undefined}
      className={`group flex rounded-sm border bg-[var(--color-card)] transition-colors duration-150 hover:border-[var(--color-primary)] hover:bg-[var(--color-secondary)] focus-visible:border-[var(--color-primary)] focus-visible:outline-none ${
        highlight ? "border-[var(--color-primary)]" : "border-[var(--color-border)]"
      }`}
    >
      <div className="flex w-36 flex-col justify-between gap-2 px-5 py-4">
        <span className="flex items-center gap-2 text-sm text-[var(--color-muted-foreground)] transition-colors group-hover:text-[var(--color-foreground)]">
          <span className={highlight ? "text-[var(--color-primary)]" : ""}>{icon}</span>
          {label}
        </span>
        {value === null
          ? <Skeleton className="h-8 w-12" />
          : <span className={`block text-[28px] font-semibold leading-8 tabular-nums ${highlight ? "text-[var(--color-primary)]" : ""}`}>{value}</span>}
      </div>
      {extension && (
        <div className="grid grid-cols-[0fr] opacity-0 transition-[grid-template-columns,opacity] duration-200 ease-out group-hover:grid-cols-[1fr] group-hover:opacity-100 group-focus-visible:grid-cols-[1fr] group-focus-visible:opacity-100 motion-reduce:transition-none">
          <div className="overflow-hidden">
            <div className="flex h-full flex-col justify-center whitespace-nowrap border-l border-[var(--color-border)] px-5 py-4">{extension}</div>
          </div>
        </div>
      )}
    </div>
  );
}

function DashboardSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading dashboard" className="space-y-5">
      <Card><CardContent className="grid gap-4 p-4 lg:grid-cols-[minmax(0,1fr)_18rem]"><div className="space-y-4"><div className="flex gap-3"><Skeleton className="h-8 w-52" /><Skeleton className="h-8 w-28" /></div><Skeleton className="h-4 w-3/4" /><div className="grid gap-3 sm:grid-cols-3"><Skeleton className="h-24" /><Skeleton className="h-24" /><Skeleton className="h-24" /></div></div><Skeleton className="h-40" /></CardContent></Card>
      <div className="grid gap-5 lg:grid-cols-2"><Skeleton className="h-64" /><Skeleton className="h-64" /></div>
    </div>
  );
}

function EmptyDashboard() {
  return (
    <EmptyState framed icon={FolderSearch} title="No instances." action={<Button asChild><Link to="/instances">Open Instances</Link></Button>} />
  );
}

function formatShortDateTime(iso: string) {
  return new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function formatDay(iso: string) {
  return new Date(iso).toLocaleDateString();
}

function plural(count: number, word: string) {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

function getPlanningStats(
  mods: ModFile[],
  resourcePackCount: number,
  shaderPackCount: number,
  datapackCount: number,
  configTree: ConfigTreeNode[]
) {
  const fileNames = new Map<string, number>();
  for (const mod of mods) {
    fileNames.set(mod.fileName.toLowerCase(), (fileNames.get(mod.fileName.toLowerCase()) ?? 0) + 1);
  }

  return {
    enabledMods: mods.filter((mod) => mod.enabled).length,
    disabledMods: mods.filter((mod) => !mod.enabled).length,
    unknownMods: mods.filter((mod) => !mod.metadata || mod.metadata.loader === "unknown").length,
    uncategorizedMods: mods.filter((mod) => mod.categories.length === 0).length,
    duplicateFiles: Array.from(fileNames.values()).filter((count) => count > 1).length,
    resourcePackCount,
    shaderPackCount,
    datapackCount,
    configCount: countConfigFiles(configTree),
  };
}

function getAttentionItems({
  instance,
  scanSummary,
  configCount,
  unknownMods,
  disabledMods,
  uncategorizedMods,
  duplicateFiles,
}: {
  instance: Instance;
  scanSummary: MinecraftScanResult | undefined;
  configCount: number;
  unknownMods: number;
  disabledMods: number;
  uncategorizedMods: number;
  duplicateFiles: number;
}) {
  const items: Array<{ tone: "good" | "warn"; title: string; detail: string }> = [];
  const detectedKinds = new Set(scanSummary?.detectedPaths.map((path) => path.kind) ?? []);

  if (scanSummary && !scanSummary.minecraftDir) {
    items.push({
      tone: "warn",
      title: "Instance folder missing",
      detail: instance.gameDir,
    });
  }
  if (scanSummary && !detectedKinds.has("mods")) {
    items.push({
      tone: "warn",
      title: "Mods folder not detected",
      detail: "Check the instance path.",
    });
  }
  if (unknownMods > 0) {
    items.push({
      tone: "warn",
      title: `${unknownMods} mod${unknownMods === 1 ? "" : "s"} need metadata review`,
      detail: "Metadata is incomplete.",
    });
  }
  if (uncategorizedMods > 0) {
    items.push({
      tone: "warn",
      title: `${uncategorizedMods} uncategorized mod${uncategorizedMods === 1 ? "" : "s"}`,
      detail: "No category assigned.",
    });
  }
  if (disabledMods > 0) {
    items.push({
      tone: "warn",
      title: `${disabledMods} disabled mod${disabledMods === 1 ? "" : "s"} in this pack`,
      detail: "Disabled files are present.",
    });
  }
  if (duplicateFiles > 0) {
    items.push({
      tone: "warn",
      title: "Duplicate mod filenames detected",
      detail: "Duplicate names found.",
    });
  }
  if (configCount === 0) {
    items.push({
      tone: "warn",
      title: "No config files found",
      detail: "Config folder is empty.",
    });
  }

  return items;
}

function countConfigFiles(nodes: ConfigTreeNode[]): number {
  return nodes.reduce((count, node) => {
    if (!node.isDir) return count + 1;
    return count + countConfigFiles(node.children);
  }, 0);
}
