import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { Link } from "react-router-dom";
import { Download, Lightbulb, ListChecks, Loader2, Pencil, Plus, Save, SearchX, Trash2 } from "lucide-react";
import { EmptyState } from "@/components/ui/empty-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PlatformLinkButton } from "@/components/ui/platform-link-button";
import { Tooltip } from "@/components/ui/tooltip";
import { ThemedSelect } from "@/components/ui/themed-select";
import { Card, CardContent } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { startModInstallJob, startSuggestionInstallJob } from "@/store/mod-update-job";
import { resolveFixes } from "@/lib/update-requirements";
import { createRequirementIo } from "@/lib/requirement-io";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PageShell } from "@/components/layout/PageShell";
import { PageSearchBar } from "@/components/layout/PageSearchBar";
import { PageToolbar } from "@/components/layout/PageToolbar";
import { Skeleton, TableSkeleton } from "@/components/ui/skeleton";
import { ModEditDialog } from "@/components/mods/ModEditDialog";
import { ModFilters } from "@/components/mods/ModFilters";
import { useCategories } from "@/hooks/useCategories";
import { useInstances } from "@/hooks/useInstances";
import { useSessionPageState } from "@/hooks/useSessionPageState";
import {
  useDeleteModSuggestion,
  useModrinthProjectDetails,
  useMods,
  useModSuggestions,
  useSuggestionVersions,
  useUpsertModSuggestion,
} from "@/hooks/useMods";
import { filterMods, useAppStore, type ModListFilters } from "@/store/app";
import type {
  InstanceCategory,
  ModFile,
  ModLoaderKind,
  ModrinthProjectSummary,
  ModSuggestion,
  SuggestionVersionOption,
  ChangeRequest,
  UpdateModMetadataInput,
} from "@/lib/types";
import { formatDate, formatLoader } from "@/lib/utils";
import { normalizeSourceUrl, parseModSourceUrl } from "@/lib/mod-source-url";

const LOADERS: ModLoaderKind[] = ["fabric", "forge", "neoforge", "quilt", "unknown"];

const defaultFilters: ModListFilters = {
  categoryId: null,
  loader: "all",
  side: "all",
  status: "all",
  deletion: "all",
  sort: "nameAsc",
};

const emptyDraft = {
  name: "",
  loader: "unknown" as ModLoaderKind,
  sourceUrl: "",
  authors: [] as string[],
  enabled: true,
  categoryIds: [] as string[],
};

type ToastState = {
  id: number;
  message: string;
} | null;

type InstallState = {
  open: boolean;
  target: ModSuggestion | null;
  loader: ModLoaderKind | "";
  gameVersion: string;
  versionOptions: SuggestionVersionOption[];
  selectedVersionId: string;
  error: string | null;
};

function createInstallState(
  selectedInstance: { mcVersion?: string | null; loader?: string | null } | null
): InstallState {
  return {
    open: false,
    target: null,
    loader:
      selectedInstance?.loader && selectedInstance.loader !== "vanilla"
        ? (selectedInstance.loader as ModLoaderKind | "")
        : "",
    gameVersion: selectedInstance?.mcVersion ?? "",
    versionOptions: [],
    selectedVersionId: "",
    error: null,
  };
}

export function ModSuggestionsPage({ embedded = false, actionsSlot = null }: { embedded?: boolean; actionsSlot?: HTMLElement | null } = {}) {
  const { data: instances = [] } = useInstances();
  const { selectedInstanceId, setSelectedInstance } = useAppStore();
  const instanceId = selectedInstanceId ?? instances[0]?.id ?? null;
  const selectedInstance = instances.find((instance) => instance.id === instanceId) ?? null;
  const { data: mods = [] } = useMods(instanceId);
  const { data: suggestions = [], isLoading } = useModSuggestions(instanceId);
  const { data: categories = [] } = useCategories(instanceId);
  const upsertSuggestion = useUpsertModSuggestion();
  const deleteSuggestion = useDeleteModSuggestion();
  const queryClient = useQueryClient();
  // Reconcile: find suggestions that are already installed (deeper than the link check below).
  type Installed = Awaited<ReturnType<typeof api.mods.reconcileSuggestions>>;
  const [reconcile, setReconcile] = useState<{ running: boolean; found: Installed | null; error: string | null }>({ running: false, found: null, error: null });
  const runReconcile = async () => {
    if (!instanceId) return;
    setReconcile({ running: true, found: null, error: null });
    try {
      setReconcile({ running: false, found: await api.mods.reconcileSuggestions(instanceId), error: null });
    } catch (cause) {
      setReconcile({ running: false, found: null, error: String(cause) });
    }
  };
  const removeReconciled = async () => {
    if (!instanceId || !reconcile.found) return;
    setReconcile((current) => ({ ...current, running: true }));
    try {
      for (const item of reconcile.found) await api.mods.deleteSuggestion(item.suggestionId);
      setReconcile({ running: false, found: null, error: null });
    } catch (cause) {
      setReconcile((current) => ({ ...current, running: false, error: String(cause) }));
    } finally {
      await queryClient.invalidateQueries({ queryKey: ["mod-suggestions", instanceId] });
    }
  };
  const reconcileButton = <Button variant="ghost" className="border border-[var(--color-border)] bg-transparent hover:border-[var(--color-primary)] hover:bg-transparent hover:text-[var(--color-primary)]" disabled={!instanceId || reconcile.running || suggestions.length === 0} onClick={() => void runReconcile()}>
    {reconcile.running ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : <ListChecks aria-hidden="true" className="h-4 w-4" />}Reconcile
  </Button>;
  const suggestionVersions = useSuggestionVersions();

  const [search, setSearch] = useSessionPageState("suggestions.search", "");
  const [filters, setFilters] = useSessionPageState<ModListFilters>("suggestions.filters", defaultFilters);
  const [draft, setDraft] = useState(emptyDraft);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingSuggestion, setEditingSuggestion] = useState<ModSuggestion | null>(null);
  const [manualMetadataOpen, setManualMetadataOpen] = useState(false);
  const [importedSourceUrl, setImportedSourceUrl] = useState<string | null>(null);
  const [pendingDeleteSuggestion, setPendingDeleteSuggestion] =
    useState<ModSuggestion | null>(null);
  const [installState, setInstallState] = useState<InstallState>(() =>
    createInstallState(selectedInstance)
  );
  const [toast, setToast] = useState<ToastState>(null);
  const draftSource = parseModSourceUrl(draft.sourceUrl);
  const draftProjectId =
    editorOpen && draftSource?.platform === "modrinth" ? draftSource.project : null;
  const {
    data: editorProjectDetails = null,
    isLoading: editorProjectLoading,
    error: editorProjectError,
  } = useModrinthProjectDetails(draftProjectId);

  const filteredSuggestions = useMemo(
    () => filterMods(suggestions, search, filters),
    [filters, search, suggestions]
  );
  const suggestionMatches = useMemo(
    () => buildSuggestionMatches(suggestions, mods),
    [mods, suggestions]
  );
  const matchedSuggestionCount = suggestionMatches.size;
  const hasActiveFilters =
    filters.categoryId !== null ||
    filters.loader !== "all" ||
    filters.side !== "all" ||
    filters.status !== "all";

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 2600);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    if (!editorProjectDetails || !draftSource?.url || importedSourceUrl === draftSource.url) return;

    setDraft((current) => ({
      ...current,
      name: editorProjectDetails.project.title,
      loader: preferredProjectLoader(editorProjectDetails.project.loaders, selectedInstance?.loader),
      authors: editorProjectDetails.authors,
    }));
    setImportedSourceUrl(draftSource.url);
  }, [draftSource?.url, editorProjectDetails, importedSourceUrl, selectedInstance?.loader]);

  const showToast = (message: string) => {
    setToast({ id: Date.now(), message });
  };

  const resetInstallState = () => {
    setInstallState(createInstallState(selectedInstance));
  };

  const openInstallState = (
    target: ModSuggestion,
    loader: ModLoaderKind | "",
    gameVersion: string,
    error: string | null = null
  ) => {
    setInstallState({
      open: true,
      target,
      loader,
      gameVersion,
      versionOptions: [],
      selectedVersionId: "",
      error,
    });
  };

  const openInstallDialog = async (suggestion: ModSuggestion) => {
    const source = parseModSourceUrl(suggestion.sourceUrl);
    if (source?.platform !== "modrinth") {
      if (suggestion.filePath) {
        if (!instanceId) return;
        if (selectedInstance) installInBackground({ kind: "add", instanceId, suggestionId: suggestion.id, sourcePath: suggestion.filePath }, suggestion, null);
        return;
      }
      openInstallState(
        suggestion,
        "",
        selectedInstance?.mcVersion ?? "",
        source?.platform === "curseforge"
          ? "CurseForge mods can't be installed from here. Download it from the mod page."
          : "Add a Modrinth link to install this mod."
      );
      return;
    }

    // The instance decides the loader and Minecraft version, not the saved suggestion.
    const nextLoader =
      selectedInstance?.loader === "vanilla"
        ? ""
        : ((selectedInstance?.loader ?? "") as ModLoaderKind | "");
    const nextGameVersion = selectedInstance?.mcVersion ?? "";

    openInstallState(suggestion, nextLoader, nextGameVersion);

    try {
      const versions = await suggestionVersions.mutateAsync({
        suggestionId: suggestion.id,
        gameVersion: nextGameVersion || null,
        loader: nextLoader || null,
      });
      setInstallState((current) => ({
        ...current,
        versionOptions: versions,
        selectedVersionId: versions[0]?.versionId ?? "",
      }));
    } catch (error) {
      setInstallState((current) => ({
        ...current,
        error: error instanceof Error ? error.message : String(error),
      }));
    }
  };

  const installInBackground = (request: ChangeRequest, suggestion: ModSuggestion, version: string | null) => {
    if (!selectedInstance) return;
    const name = suggestion.metadata?.name ?? suggestion.fileName;
    if (!startModInstallJob([{ request, name, version }], selectedInstance, queryClient)) showToast(`${name} is already queued.`);
  };

  const confirmInstallSuggestion = async () => {
    if (!installState.target || !instanceId) return;
    const chosen = installState.versionOptions.find(
      (option) => option.versionId === installState.selectedVersionId
    );

    const source = parseModSourceUrl(installState.target.sourceUrl);
    if (chosen && source?.platform === "modrinth" && selectedInstance) {
      // Plans the picked version plus any libraries it needs, then installs them together.
      const target = installState.target;
      const name = target.metadata?.name ?? target.fileName;
      const instance = selectedInstance;
      const seed = { kind: "add" as const, projectId: null, slug: source.project, title: name, versionId: chosen.versionId, suggestionId: target.id };
      if (!startSuggestionInstallJob(name, instance, queryClient, async (onProgress) =>
        resolveFixes(instance, await api.mods.truth(instance.id), [seed], mods, createRequirementIo(instance.id), onProgress))) {
        showToast(`${name} is already queued.`);
      }
    } else if (chosen) {
      installInBackground({ kind: "add", instanceId, suggestionId: installState.target.id,
        versionId: chosen.versionId, downloadUrl: chosen.downloadUrl,
        fileName: chosen.fileName, expectedSha256: chosen.expectedSha256 }, installState.target, chosen.versionNumber);
    } else if (installState.target.filePath) {
      installInBackground({ kind: "add", instanceId, suggestionId: installState.target.id, sourcePath: installState.target.filePath }, installState.target, null);
    } else {
      setInstallState((current) => ({
        ...current,
        error: "Pick a version first.",
      }));
      return;
    }

    resetInstallState();
  };

  const saveEditedSuggestion = (input: UpdateModMetadataInput) => {
    if (!editingSuggestion) return;
    upsertSuggestion.mutate(
      {
        id: editingSuggestion.id,
        instanceId: editingSuggestion.instanceId,
        fileName: input.name,
        filePath: editingSuggestion.filePath,
        enabled: editingSuggestion.enabled,
        hashSha256: null,
        sourceUrl: input.sourceUrl,
        name: input.name,
        version: input.version,
        authors: input.authors,
        loader: input.loader,
        side: input.side,
        modIdField: input.modIdField,
        categoryIds: input.categoryIds,
      },
      {
        onSuccess: () => {
          setEditingSuggestion(null);
          showToast("Suggestion updated.");
        },
      }
    );
  };

  const resetDraft = () => {
    setDraft(emptyDraft);
    setManualMetadataOpen(false);
    setImportedSourceUrl(null);
  };

  const clearSearchAndFilters = () => {
    setSearch("");
    setFilters(defaultFilters);
  };

  const openNewSuggestionModal = () => {
    resetDraft();
    setEditorOpen(true);
  };

  const saveDraft = () => {
    if (!instanceId) return;
    const normalizedUrl = normalizeSourceUrl(draft.sourceUrl);
    const name = draft.name.trim();
    if (!name) return;

    upsertSuggestion.mutate(
      {
        instanceId,
        fileName: name,
        enabled: draft.enabled,
        hashSha256: null,
        sourceUrl: normalizedUrl || null,
        name,
        version: "?",
        authors: draft.authors,
        loader: draft.loader,
        side: "unknown",
        modIdField: null,
        categoryIds: draft.categoryIds,
      },
      {
        onSuccess: () => {
          resetDraft();
          setEditorOpen(false);
          showToast("Suggestion added.");
        },
      }
    );
  };

  const confirmDeleteSuggestion = (suggestion: ModSuggestion) => {
    setPendingDeleteSuggestion(suggestion);
  };

  const deleteSelectedSuggestion = () => {
    if (!instanceId) return;
    if (!pendingDeleteSuggestion) return;
    deleteSuggestion.mutate(
      { instanceId, id: pendingDeleteSuggestion.id },
      {
        onSuccess: () => {
          showToast("Suggestion deleted.");
          setPendingDeleteSuggestion(null);
        },
      }
    );
  };

  const toggleCategory = (category: InstanceCategory) => {
    setDraft((current) => ({
      ...current,
      categoryIds: current.categoryIds.includes(category.id)
        ? current.categoryIds.filter((id) => id !== category.id)
        : [...current.categoryIds, category.id],
    }));
  };

  const isCurseForgeDraft = draftSource?.platform === "curseforge";
  const isModrinthDraft = draftSource?.platform === "modrinth";
  const showManualMetadata =
    !isModrinthDraft || manualMetadataOpen || editorProjectError !== null;

  return (
    <div className="flex flex-col gap-5">
      {embedded ? (
        actionsSlot && createPortal(<>{reconcileButton}<Button onClick={openNewSuggestionModal} disabled={!instanceId}><Plus className="h-4 w-4" />Add Suggestion</Button></>, actionsSlot)
      ) : <PageShell
        title="Saved suggestions"
        description={`Review additions before installation - ${filteredSuggestions.length} of ${suggestions.length} shown${matchedSuggestionCount > 0 ? ` · ${matchedSuggestionCount} already installed` : ""}`}
        controls={
          <>
            <Button variant="outline" asChild><Link to="/scout">Back to Discover</Link></Button>
            <ThemedSelect
              className="min-w-[11rem]"
              value={instanceId ?? ""}
              onValueChange={(value) => setSelectedInstance(value || null)}
              aria-label="Select instance"
              options={[{ value: "", label: "Select instance" }, ...instances.map((instance) => ({ value: instance.id, label: instance.name }))]}
            />
            {reconcileButton}
            <Button onClick={openNewSuggestionModal} disabled={!instanceId}>
              <Plus className="h-4 w-4" />
              Add Suggestion
            </Button>
          </>
        }
      />}

      <PageToolbar
        search={
          <div className="flex min-h-11 min-w-[12rem] max-w-lg flex-1 items-center gap-2">
            <PageSearchBar
              value={search}
              onChange={setSearch}
              placeholder="Search suggestions by name, loader, category, source..."
              activityLabel="mod suggestions"
              activityContext={selectedInstance?.name}
            />
            <ModFilters
              filters={filters}
              onChange={setFilters}
              categories={categories}
              instanceId={instanceId}
              onClear={clearSearchAndFilters}
              showClear={hasActiveFilters || search.trim().length > 0}
              showSideFilter={false}
              showDeletionFilter={false}
            />
          </div>
        }
      />

        <div className="flex min-w-0 flex-col gap-4">
          {reconcile.error && !reconcile.found && <p role="alert" className="text-sm text-[var(--color-destructive)]">Reconcile failed: {reconcile.error}</p>}
          <ConfirmDialog
            open={!!reconcile.found}
            title={reconcile.found?.length ? `${reconcile.found.length} already installed` : "None installed"}
            description=""
            confirmLabel={reconcile.found?.length ? `Remove ${reconcile.found.length}` : "Remove"}
            cancelLabel={reconcile.found?.length ? "Cancel" : "Close"}
            confirmDisabled={!reconcile.found?.length || reconcile.running}
            onConfirm={() => void removeReconciled()}
            onOpenChange={(open) => { if (!open && !reconcile.running) setReconcile({ running: false, found: null, error: null }); }}
          >
            {!!reconcile.found?.length && <ul className="modly-modal-scrollbar max-h-72 divide-y divide-[var(--color-border)] overflow-y-auto rounded-md border border-[var(--color-border)] text-sm">
              {reconcile.found.map((item) => <li key={item.suggestionId} className="flex items-center gap-3 px-3 py-2">
                <span className="min-w-0 flex-1"><span className="block truncate font-medium">{item.suggestionName}</span><span className="block truncate text-xs text-[var(--color-muted-foreground)]">{item.modFileName}</span></span>
                <span className="shrink-0 text-xs text-[var(--color-muted-foreground)]">{item.matchedBy}</span>
              </li>)}
            </ul>}
            {reconcile.error && <p role="alert" className="text-sm text-[var(--color-destructive)]">{reconcile.error}</p>}
          </ConfirmDialog>
          {matchedSuggestionCount > 0 && (
            <Card className="border-amber-500/40 bg-amber-500/5">
              <CardContent className="flex items-center justify-between gap-3 p-4">
                <div>
                  <p className="text-sm font-medium text-[var(--color-foreground)]">
                    {matchedSuggestionCount} suggestion{matchedSuggestionCount === 1 ? "" : "s"} already appear in this instance.
                  </p>
                  <p className="text-xs text-[var(--color-muted-foreground)]">
                    Review the highlighted rows below and consider deleting the duplicate suggestions.
                  </p>
                </div>
                <Badge variant="secondary">{matchedSuggestionCount} matched</Badge>
              </CardContent>
            </Card>
          )}
          <SuggestionTable
            suggestions={filteredSuggestions}
            suggestionMatches={suggestionMatches}
            totalCount={suggestions.length}
            onClearFilters={clearSearchAndFilters}
            loading={isLoading}
            promotingId={null}
            onEdit={setEditingSuggestion}
            onPromote={openInstallDialog}
            onDelete={confirmDeleteSuggestion}
          />
        </div>
      <ConfirmDialog
        open={pendingDeleteSuggestion !== null}
        title="Delete suggestion"
        description={`Delete "${pendingDeleteSuggestion?.metadata?.name ?? pendingDeleteSuggestion?.fileName ?? ""}" from suggestions?`}
        confirmLabel="Delete Suggestion"
        onConfirm={deleteSelectedSuggestion}
        onOpenChange={(open) => {
          if (!open) {
            setPendingDeleteSuggestion(null);
          }
        }}
      />

      <ModEditDialog
        suggestion
        mod={editingSuggestion}
        mods={mods}
        categories={categories}
        open={editingSuggestion !== null}
        onOpenChange={(open) => !open && setEditingSuggestion(null)}
        saving={upsertSuggestion.isPending}
        onSave={saveEditedSuggestion}
      />

      <Dialog open={editorOpen} onOpenChange={setEditorOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Add suggestion</DialogTitle>
            <DialogDescription>
              Save a mod to check or download later.
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-4 py-2">
            <Field label="Mod page URL">
              <Input
                value={draft.sourceUrl}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, sourceUrl: event.target.value }))
                }
                placeholder="https://modrinth.com/mod/... or https://curseforge.com/minecraft/mc-mods/..."
              />
              <p className="text-xs text-[var(--color-muted-foreground)]">
                Paste a Modrinth or CurseForge mod page. Modrinth details are imported automatically.
              </p>
            </Field>
            {isModrinthDraft && (
              <ModrinthMetadataPanel
                details={editorProjectDetails}
                loading={editorProjectLoading}
                error={editorProjectError instanceof Error ? editorProjectError.message : null}
                manualOpen={manualMetadataOpen}
                onEditDetails={() => setManualMetadataOpen((open) => !open)}
              />
            )}
            {isCurseForgeDraft && (
              <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-sm text-amber-100">
                CurseForge links are saved as a source only. Enter the mod details below manually.
              </div>
            )}
            {showManualMetadata && (
              <div className="grid gap-4 rounded-md border border-[var(--color-border)] bg-[var(--color-muted)]/25 p-3 sm:grid-cols-2">
                <Field label="Display name">
                  <Input
                    value={draft.name}
                    onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))}
                    placeholder="Sodium"
                  />
                </Field>
                <Field label="Loader">
                  <ThemedSelect
                    className="w-full"
                    value={draft.loader}
                    onValueChange={(value) => setDraft((current) => ({ ...current, loader: value as ModLoaderKind }))}
                    options={LOADERS.map((value) => ({ value, label: formatLoader(value) }))}
                  />
                </Field>
                <Field label="Authors">
                  <Input
                    value={draft.authors.join(", ")}
                    onChange={(event) => setDraft((current) => ({ ...current, authors: event.target.value.split(",").map((author) => author.trim()).filter(Boolean) }))}
                    placeholder="Author name"
                  />
                </Field>
              </div>
            )}
            <div className="space-y-2">
              <Label>Categories</Label>
              {categories.length === 0 ? (
                <p className="text-xs text-[var(--color-muted-foreground)]">
                  Create categories from the Mods page to tag suggestions.
                </p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {categories.map((category) => (
                    <button
                      key={category.id}
                      type="button"
                      onClick={() => toggleCategory(category)}
                      className="focus:outline-none"
                    >
                      <Badge
                        variant={draft.categoryIds.includes(category.id) ? "default" : "outline"}
                        className="cursor-pointer"
                      >
                        {category.name}
                      </Badge>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setEditorOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={saveDraft}
              disabled={!instanceId || !draft.name.trim() || editorProjectLoading || upsertSuggestion.isPending}
            >
              <Save className="h-4 w-4" />
              Save
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={installState.open}
        onOpenChange={(open) => {
          if (!open) resetInstallState();
        }}
      >
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>Install {installState.target?.metadata?.name ?? installState.target?.fileName ?? "suggestion"}</DialogTitle>
            <DialogDescription>
              {[installState.loader ? formatLoader(installState.loader) : null, installState.gameVersion || null].filter(Boolean).join(" ") || "Any loader and version"}
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-4 py-2">
            {installState.error && (
              <div className="rounded-md border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-sm text-amber-100">
                {installState.error}
              </div>
            )}

            {suggestionVersions.isPending && (
              <p className="flex items-center gap-2 text-sm text-[var(--color-muted-foreground)]"><Loader2 className="h-4 w-4 animate-spin" />Checking versions</p>
            )}

            {installState.versionOptions.length > 0 && (
              <Field label="Available files">
                <div className="modly-modal-scrollbar max-h-64 divide-y divide-[var(--color-border)] overflow-auto rounded-md border border-[var(--color-border)]">
                  {installState.versionOptions.map((option) => (
                    <button
                      key={option.versionId}
                      type="button"
                      onClick={() =>
                        setInstallState((current) => ({
                          ...current,
                          selectedVersionId: option.versionId,
                        }))
                      }
                      aria-pressed={installState.selectedVersionId === option.versionId}
                      className={`block w-full border-l-2 px-3 py-2 text-left transition ${
                        installState.selectedVersionId === option.versionId
                          ? "border-l-[var(--color-primary)] bg-[var(--color-muted)]"
                          : "border-l-transparent hover:bg-[var(--color-muted)]/60"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-3">
                        <span className="font-medium text-[var(--color-foreground)]">
                          {option.versionNumber}
                        </span>
                        <span className="text-xs text-[var(--color-muted-foreground)]">
                          {formatDate(option.releaseDate)}
                        </span>
                      </div>
                      <p className="mt-1 truncate text-xs text-[var(--color-muted-foreground)]">
                        {option.fileName}
                      </p>
                    </button>
                  ))}
                </div>
              </Field>
            )}

            {!installState.versionOptions.length && installState.target?.filePath && (
              <div className="rounded-md border border-[var(--color-border)] bg-[var(--color-muted)]/40 px-3 py-2 text-sm text-[var(--color-muted-foreground)]">
                No matching source file selected yet. You can still install using the attached jar.
              </div>
            )}
          </div>

          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={resetInstallState}>
              Cancel
            </Button>
            <Button
              onClick={() => void confirmInstallSuggestion()}
              disabled={
                !installState.target ||
                (!installState.selectedVersionId && !installState.target.filePath)
              }
            >
              Install
            </Button>
          </div>
        </DialogContent>
      </Dialog>


      {toast && (
        <div className="pointer-events-none fixed right-5 top-5 z-50 rounded-md border border-[var(--color-border)] bg-[var(--color-card)] px-4 py-3 text-sm text-[var(--color-foreground)] shadow-xl">
          {toast.message}
        </div>
      )}
    </div>
  );
}

function ModrinthMetadataPanel({
  details,
  loading,
  error,
  manualOpen,
  onEditDetails,
}: {
  details: { project: ModrinthProjectSummary; authors: string[] } | null;
  loading: boolean;
  error: string | null;
  manualOpen: boolean;
  onEditDetails: () => void;
}) {
  if (loading) {
    return (
      <div className="space-y-3 rounded-md border border-[var(--color-border)] bg-[var(--color-muted)]/25 p-3">
        <Skeleton className="h-4 w-36" />
        <Skeleton className="h-4 w-3/4" />
        <Skeleton className="h-4 w-1/2" />
      </div>
    );
  }

  if (!details) {
    return (
      <div className="rounded-md border border-amber-500/40 bg-amber-500/5 px-3 py-2.5 text-sm text-amber-100">
        {error ?? "Modrinth details could not be loaded. You can enter the details manually."}
      </div>
    );
  }

  const authors = details.authors.length > 0 ? details.authors.join(", ") : "No author data listed";
  const loaders = details.project.loaders.length > 0
    ? details.project.loaders.map((loader) => formatLoader(loader as ModLoaderKind)).join(", ")
    : "No loader data listed";

  return (
    <div className="rounded-md border border-[var(--color-primary)]/30 bg-[var(--color-primary)]/5 p-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-medium">Metadata imported from Modrinth</p>
          <p className="mt-1 text-xs text-[var(--color-muted-foreground)]">{details.project.title}</p>
        </div>
        <Button type="button" size="sm" variant="ghost" onClick={onEditDetails}>
          {manualOpen ? "Hide details" : "Edit details"}
        </Button>
      </div>
      <dl className="mt-3 grid gap-2 text-xs sm:grid-cols-2">
        <div><dt className="text-[var(--color-muted-foreground)]">Authors</dt><dd className="mt-0.5 text-[var(--color-foreground)]">{authors}</dd></div>
        <div><dt className="text-[var(--color-muted-foreground)]">Loaders</dt><dd className="mt-0.5 text-[var(--color-foreground)]">{loaders}</dd></div>
      </dl>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-2">
      <Label>{label}</Label>
      {children}
    </div>
  );
}

function SuggestionTable({
  suggestions,
  suggestionMatches,
  totalCount,
  onClearFilters,
  loading,
  promotingId,
  onEdit,
  onPromote,
  onDelete,
}: {
  suggestions: ModSuggestion[];
  suggestionMatches: Map<string, ModFile>;
  totalCount: number;
  onClearFilters: () => void;
  loading: boolean;
  promotingId: string | null;
  onEdit: (suggestion: ModSuggestion) => void;
  onPromote: (suggestion: ModSuggestion) => void;
  onDelete: (suggestion: ModSuggestion) => void;
}) {
  if (loading) {
    return <TableSkeleton columns={5} />;
  }

  if (suggestions.length === 0) {
    return (
      totalCount > 0
        ? <EmptyState framed icon={SearchX} title="No matches." action={<Button variant="outline" onClick={onClearFilters}>Clear filters</Button>} />
        : <EmptyState framed icon={Lightbulb} title="No suggestions." />
    );
  }

  return (
    <div className="overflow-hidden rounded-lg border border-[var(--color-border)]">
      <table className="w-full table-fixed text-sm">
        <thead>
          <tr className="border-b border-[var(--color-border)] bg-[var(--color-muted)]">
            <th className="w-[40%] px-4 py-3 text-left font-medium">Name</th>
            <th className="w-[18%] px-4 py-3 text-left font-medium">Loader</th>
            <th className="w-[26%] px-4 py-3 text-left font-medium">Categories</th>
            <th className="w-[12%] px-4 py-3 text-left font-medium">Source</th>
            <th className="w-32 px-5 py-3 text-left font-medium">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {suggestions.map((suggestion) => {
            const sourceUrl = normalizeSourceUrl(suggestion.sourceUrl);
            const matchedMod = suggestionMatches.get(suggestion.id) ?? null;
            const name = suggestion.metadata?.name ?? suggestion.fileName;
            const canInstall = !!suggestion.filePath || !!suggestion.sourceUrl;
            const busy = promotingId === suggestion.id;
            return (
              <tr
                key={suggestion.id}
                className={`group border-b border-[var(--color-border)]/50 hover:bg-[var(--color-muted)]/50 ${matchedMod ? "bg-amber-500/5" : ""}`}
              >
                <td className="px-4 py-3 font-medium">
                  <div className="flex flex-col gap-1">
                    <span>{name}</span>
                    {matchedMod && (
                      <span className="text-xs text-amber-300">
                        Already installed as {matchedMod.metadata?.name ?? matchedMod.fileName}
                      </span>
                    )}
                  </div>
                </td>
                <td className="px-4 py-3">
                  {formatLoader(suggestion.metadata?.loader ?? "unknown")}
                </td>
                <td className="px-4 py-3">
                  <div className="flex flex-wrap gap-1">
                    {suggestion.categories.length > 0 ? (
                      suggestion.categories.map((category) => (
                        <Badge key={category.id} variant="secondary" className="text-[10px]">
                          {category.name}
                        </Badge>
                      ))
                    ) : (
                      <span className="text-[var(--color-muted-foreground)]">-</span>
                    )}
                  </div>
                </td>
                <td className="px-4 py-3">
                  {sourceUrl ? (
                    <Tooltip content="Open mod page">
                      <PlatformLinkButton url={sourceUrl} nativeTitle={false} />
                    </Tooltip>
                  ) : (
                    <span className="text-[var(--color-muted-foreground)]">-</span>
                  )}
                </td>
                <td className="px-2 py-3">
                  <div className="pointer-events-none whitespace-nowrap opacity-0 transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100">
                    <Tooltip content="Install">
                      <Button variant="ghost" size="icon" className="h-8 w-8 text-[var(--color-muted-foreground)] hover:bg-[var(--color-muted)] hover:text-[var(--color-foreground)]" disabled={!canInstall || busy} aria-label={`Install ${name}`} onClick={() => onPromote(suggestion)}>
                        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                      </Button>
                    </Tooltip>
                    <Tooltip content="Edit">
                      <Button variant="ghost" size="icon" className="h-8 w-8 text-[var(--color-muted-foreground)] hover:bg-[var(--color-muted)] hover:text-[var(--color-foreground)]" aria-label={`Edit ${name}`} onClick={() => onEdit(suggestion)}>
                        <Pencil className="h-4 w-4" />
                      </Button>
                    </Tooltip>
                    <Tooltip content="Delete">
                      <Button variant="ghost" size="icon" className="h-8 w-8 text-[var(--color-muted-foreground)] hover:bg-[var(--color-destructive)]/10 hover:text-[var(--color-destructive)]" aria-label={`Delete ${name}`} onClick={() => onDelete(suggestion)}>
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </Tooltip>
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

function buildSuggestionMatches(
  suggestions: ModSuggestion[],
  mods: ModFile[]
): Map<string, ModFile> {
  const byHash = new Map<string, ModFile>();
  const byModId = new Map<string, ModFile>();
  const byProjectId = new Map<string, ModFile>();
  const byFileName = new Map<string, ModFile>();

  for (const mod of mods) {
    if (mod.hashSha256) {
      byHash.set(mod.hashSha256.toLowerCase(), mod);
    }
    const modId = mod.metadata?.modId?.trim().toLowerCase();
    if (modId) {
      byModId.set(modId, mod);
    }
    const projectId = parseModSourceUrl(mod.metadata?.modrinthUrl ?? mod.sourceUrl)?.platform === "modrinth"
      ? parseModSourceUrl(mod.metadata?.modrinthUrl ?? mod.sourceUrl)?.project
      : null;
    if (projectId && !byProjectId.has(projectId)) {
      byProjectId.set(projectId, mod);
    }
    const fileName = normalizeMatchText(mod.fileName);
    if (fileName && !byFileName.has(fileName)) {
      byFileName.set(fileName, mod);
    }
  }

  const matches = new Map<string, ModFile>();
  for (const suggestion of suggestions) {
    const hash = suggestion.hashSha256?.toLowerCase();
    if (hash && byHash.has(hash)) {
      matches.set(suggestion.id, byHash.get(hash)!);
      continue;
    }

    const modId = suggestion.metadata?.modId?.trim().toLowerCase();
    if (modId && byModId.has(modId)) {
      matches.set(suggestion.id, byModId.get(modId)!);
      continue;
    }

    const source = parseModSourceUrl(suggestion.sourceUrl);
    if (source?.platform === "modrinth" && byProjectId.has(source.project)) {
      matches.set(suggestion.id, byProjectId.get(source.project)!);
      continue;
    }

    const fileName = normalizeMatchText(suggestion.fileName);
    if (fileName && byFileName.has(fileName)) {
      matches.set(suggestion.id, byFileName.get(fileName)!);
    }
  }

  return matches;
}

function normalizeMatchText(value: string | null | undefined): string {
  return (value ?? "")
    .trim()
    .toLowerCase()
    .replace(/\.jar(\.disabled)?$/i, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function preferredProjectLoader(
  loaders: string[],
  instanceLoader: string | null | undefined
): ModLoaderKind {
  const supported = loaders
    .map((loader) => loader.toLowerCase())
    .filter((loader): loader is ModLoaderKind => LOADERS.includes(loader as ModLoaderKind));
  const preferred = instanceLoader?.toLowerCase() as ModLoaderKind | undefined;

  if (preferred && preferred !== "unknown" && supported.includes(preferred)) {
    return preferred;
  }

  return supported[0] ?? "unknown";
}
