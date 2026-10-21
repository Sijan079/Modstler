import { useEffect, useMemo, useState } from "react";
import { Check, CircleAlert, Loader2, RefreshCw, Save } from "lucide-react";
import { PageShell } from "@/components/layout/PageShell";
import { PageSearchBar } from "@/components/layout/PageSearchBar";
import { Button } from "@/components/ui/button";
import { ThemedSelect } from "@/components/ui/themed-select";
import { Tooltip } from "@/components/ui/tooltip";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SelectionCheckbox } from "@/components/ui/selection-checkbox";
import { ConfigEditor } from "@/components/configs/ConfigEditor";
import { ConfigTree } from "@/components/configs/ConfigTree";
import { FileTabs } from "@/components/configs/FileTabs";
import { Skeleton } from "@/components/ui/skeleton";
import { useInstances } from "@/hooks/useInstances";
import { useSessionPageState } from "@/hooks/useSessionPageState";
import { api } from "@/lib/api";
import { getResolvedConfigPath } from "@/lib/instance-paths";
import type { ConfigTreeNode } from "@/lib/types";
import { useAppStore } from "@/store/app";
import { useConfigsStore } from "@/store/configsStore";
import { useConfigAutosave } from "@/store/config-autosave";
import { startConfigScanJob, useConfigScanJob } from "@/store/config-scan-job";

export default function ConfigsPage() {
  const [configSearch, setConfigSearch] = useSessionPageState("configs.search", "");
  const [isScanningConfigs, setIsScanningConfigs] = useState(true);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [selectedUnused, setSelectedUnused] = useState<string[]>([]);
  const [removingUnused, setRemovingUnused] = useState(false);
  const [removalError, setRemovalError] = useState<string | null>(null);
  const scanJob = useConfigScanJob();
  const configDrafts = useConfigAutosave((state) => state.drafts);
  const { data: instances = [] } = useInstances();
  const { selectedInstanceId, setSelectedInstance } = useAppStore();
  const {
    configTree,
    openTabs,
    activeTabPath,
    setConfigTree,
    openFile,
    closeFile,
    setActiveTabPath,
    reset,
  } = useConfigsStore();
  const instanceId = selectedInstanceId ?? instances[0]?.id ?? null;
  const selectedInstance = useMemo(
    () => instances.find((instance) => instance.id === instanceId) ?? null,
    [instances, instanceId]
  );
  const filteredConfigTree = useMemo(
    () => filterConfigTree(configTree, configSearch),
    [configTree, configSearch]
  );
  const resolvedConfigPath = selectedInstance
    ? getResolvedConfigPath(selectedInstance)
    : null;
  const drafts = Object.values(configDrafts);
  const hasFailedSave = drafts.some((draft) => draft.errorKind === "write");
  const hasPendingSave = drafts.some((draft) => draft.status === "pending" || draft.status === "saving");
  const saveStatus = hasFailedSave ? "Autosave failed" : hasPendingSave ? "Saving config changes" : "All config changes saved";

  useEffect(() => {
    reset();
    let cancelled = false;
    setIsScanningConfigs(true);
    if (resolvedConfigPath) {
      void api.configs.scanTree(resolvedConfigPath).then((tree) => {
        if (!cancelled) setConfigTree(tree);
      }).catch((error: unknown) => {
        if (!cancelled) { console.error(error); setConfigTree([]); }
      }).finally(() => { if (!cancelled) setIsScanningConfigs(false); });
    } else {
      setIsScanningConfigs(false);
    }
    return () => { cancelled = true; };
  }, [resolvedConfigPath]);

  useEffect(() => {
    if (scanJob.status === "success" && scanJob.instanceId === instanceId && scanJob.tree) {
      setConfigTree(scanJob.tree);
    }
  }, [scanJob.status, scanJob.tree, scanJob.instanceId, instanceId, setConfigTree]);

  useEffect(() => {
    if (scanJob.status !== "success" || !scanJob.reviewPending || scanJob.instanceId !== instanceId) return;
    setSelectedUnused(scanJob.unused.map((item) => item.path));
    setRemovalError(null);
    setReviewOpen(true);
    scanJob.markReviewSeen();
  }, [scanJob.status, scanJob.reviewPending, scanJob.instanceId, scanJob.unused, scanJob.markReviewSeen, instanceId]);

  const removeSelectedUnused = async () => {
    if (!instanceId || selectedUnused.length === 0) return;
    setRemovingUnused(true);
    setRemovalError(null);
    try {
      const result = await api.configs.removeUnused(instanceId, selectedUnused);
      scanJob.removeReviewed(result.removed);
      setSelectedUnused((paths) => paths.filter((path) => !result.removed.includes(path)));
      if (resolvedConfigPath) setConfigTree(await api.configs.scanTree(resolvedConfigPath));
      if (result.errors.length > 0) setRemovalError(result.errors.join("\n"));
      else setReviewOpen(false);
    } catch (error) {
      setRemovalError(String(error));
    } finally {
      setRemovingUnused(false);
    }
  };

  return (
    <div className="flex h-[calc(100dvh-3rem)] min-h-0 flex-col gap-5">
      <PageShell
        title={
          <span className="flex min-w-0 items-center gap-3">
            <ThemedSelect appearance="heading" value={instanceId ?? ""} onValueChange={(value) => setSelectedInstance(value || null)} aria-label="Select instance" placeholder="Select instance" options={instances.map((instance) => ({ value: instance.id, label: instance.name }))} />
            {selectedInstance && (
              <Tooltip content={saveStatus}>
                <span role="status" aria-label={saveStatus} className="relative inline-flex h-5 w-5 shrink-0 items-center justify-center text-[var(--color-muted-foreground)]">
                  {hasFailedSave ? (
                    <CircleAlert aria-hidden="true" className="h-4 w-4 text-[var(--color-destructive)]" />
                  ) : hasPendingSave ? (
                    <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin motion-reduce:animate-none" />
                  ) : (
                    <>
                      <Save aria-hidden="true" className="h-4 w-4" />
                      <Check aria-hidden="true" className="absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full bg-[var(--color-background)] text-[var(--color-primary)]" strokeWidth={3} />
                    </>
                  )}
                </span>
              </Tooltip>
            )}
          </span>
        }
        controls={
          <Tooltip content="Scan config files">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              disabled={!selectedInstance || isScanningConfigs || scanJob.status === "running"}
              onClick={() => { if (selectedInstance) startConfigScanJob(selectedInstance.id, selectedInstance.name); }}
              aria-label="Scan config files"
            >
              <RefreshCw className="h-4 w-4" />
            </Button>
          </Tooltip>
        }
      />

      <div className="grid min-h-0 flex-1 grid-cols-[280px_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] overflow-hidden rounded-lg border border-[var(--color-border)] bg-[var(--color-card)]">
        <aside className="flex min-h-0 flex-col overflow-hidden border-r border-[var(--color-border)]">
          <div className="shrink-0 border-b border-[var(--color-border)] px-4 py-3">
            <PageSearchBar
              value={configSearch}
              onChange={setConfigSearch}
              placeholder="Search config files..."
              clearable
              className="sm:max-w-none"
              activityLabel="config files"
              activityContext={selectedInstance?.name}
            />
          </div>
          {isScanningConfigs ? <ConfigTreeSkeleton /> : <ConfigTree nodes={filteredConfigTree} activePath={activeTabPath} onOpenFile={openFile} searchActive={configSearch.trim().length > 0} />}
        </aside>

        <main className="flex min-h-0 min-w-0 flex-col overflow-hidden">
          <FileTabs
            activePath={activeTabPath}
            openTabs={openTabs}
            onSelect={setActiveTabPath}
            onClose={closeFile}
          />
          {activeTabPath ? (
            <ConfigEditor filePath={activeTabPath} />
          ) : (
            <div className="flex flex-1 items-center justify-center text-sm text-[var(--color-muted-foreground)]">
              Select a config file to view or edit.
            </div>
          )}
        </main>
      </div>

      <Dialog open={reviewOpen} onOpenChange={setReviewOpen}>
        <DialogContent className="modly-modal-scrollbar max-h-[90dvh] max-w-lg overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Review Leftover Configs</DialogTitle>
            <DialogDescription>These match mod IDs Modly recorded but no longer finds installed. Review before removing.</DialogDescription>
          </DialogHeader>
          <div className="modly-modal-scrollbar max-h-72 overflow-y-auto rounded-md border border-[var(--color-border)]">
            {scanJob.unused.map((item) => (
              <div key={item.path} className="flex min-h-12 items-center gap-2 border-b border-[var(--color-border)] px-2 last:border-b-0">
                <SelectionCheckbox
                  state={selectedUnused.includes(item.path) ? "checked" : "empty"}
                  onClick={() => setSelectedUnused((paths) => paths.includes(item.path) ? paths.filter((path) => path !== item.path) : [...paths, item.path])}
                  disabled={removingUnused}
                  aria-label={`Select ${item.name}`}
                />
                <div className="min-w-0 py-2">
                  <p className="break-all text-sm font-medium">{item.name}</p>
                  <p className="text-xs text-[var(--color-muted-foreground)]">{item.isDir ? `Folder · ${item.fileCount} file${item.fileCount === 1 ? "" : "s"}` : "File"} · {item.modId}</p>
                </div>
              </div>
            ))}
          </div>
          {removalError && <p role="alert" className="modly-modal-scrollbar max-h-32 overflow-y-auto whitespace-pre-line text-sm text-[var(--color-destructive)]">{removalError}</p>}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setReviewOpen(false)}>Keep</Button>
            <Button variant="destructive" disabled={removingUnused || selectedUnused.length === 0} onClick={() => void removeSelectedUnused()}>
              {removingUnused ? "Removing…" : `Remove (${selectedUnused.length})`}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ConfigTreeSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading config files" className="space-y-3 p-4">
      {Array.from({ length: 10 }, (_, index) => <Skeleton key={index} className={`h-4 ${index % 3 === 0 ? "w-3/5" : "w-full"}`} />)}
    </div>
  );
}

function filterConfigTree(
  nodes: ConfigTreeNode[],
  search: string
): ConfigTreeNode[] {
  const query = search.trim().toLowerCase();

  if (!query) {
    return nodes;
  }

  return nodes.flatMap((node) => {
    const selfMatches =
      node.name.toLowerCase().includes(query) ||
      node.path.toLowerCase().includes(query);
    const children = filterConfigTree(node.children, query);

    if (node.isDir) {
      return selfMatches || children.length > 0
        ? [{ ...node, children: selfMatches ? node.children : children }]
        : [];
    }

    return selfMatches ? [node] : [];
  });
}
