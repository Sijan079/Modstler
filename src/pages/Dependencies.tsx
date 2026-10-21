import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import cytoscape, {
  type Core,
  type ElementDefinition,
  type LayoutOptions,
} from "cytoscape";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Check, Expand, Filter, Minus, Plus, RefreshCw, Save, Sparkles, X } from "lucide-react";
import { PageShell } from "@/components/layout/PageShell";
import { PageSearchBar } from "@/components/layout/PageSearchBar";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { ThemedSelect } from "@/components/ui/themed-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip } from "@/components/ui/tooltip";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useInstances } from "@/hooks/useInstances";
import { useSessionPageState } from "@/hooks/useSessionPageState";
import {
  useInstanceRelationshipGraph,
  useModrinthProjects,
  useMods,
  useSetModRelationships,
} from "@/hooks/useMods";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import type {
  ModFile,
  ModRelationshipEdge,
  ModRelationshipGraphNode,
  UpdateModRelationshipInput,
} from "@/lib/types";
import { useAppStore } from "@/store/app";
import { startRelationshipRebuildJob, useRelationshipRebuildJob } from "@/store/relationship-rebuild-job";
import { useModChangeJobLock } from "@/store/mod-change-job-lock";

type GraphNodeRole = "connected" | "isolated";

type DerivedNodeMeta = {
  id: string;
  label: string;
  role: GraphNodeRole;
  degree: number;
  size: number;
  imageUrl: string;
};

type DerivedGraphState = {
  nodeMetaById: Map<string, DerivedNodeMeta>;
  visibleNodes: ModRelationshipGraphNode[];
  visibleEdges: ModRelationshipEdge[];
  structuralNodeIds: Set<string>;
};

type GraphFocusState = {
  focusedNodeId: string | null;
  highlightedNodeIds: Set<string>;
};

const ROLE_COLORS: Record<GraphNodeRole, string> = {
  connected: "#6f7bf7",
  isolated: "#6b7280",
};

const CYTOSCAPE_STYLES: any = [
  {
    selector: "node",
    style: {
      width: "data(size)",
      height: "data(size)",
      shape: "ellipse",
      "background-color": "data(color)",
      "background-image": "data(imageUrl)",
      "background-fit": "cover cover",
      "background-clip": "none",
      "border-width": 0,
      color: "#f8fafc",
      label: "",
      "font-size": 11,
      "font-weight": 600,
      "text-wrap": "wrap",
      "text-max-width": 120,
      "text-background-color": "rgba(0,0,0,0.72)",
      "text-background-opacity": 1,
      "text-background-padding": 4,
      "text-background-shape": "roundrectangle",
      "text-margin-y": 38,
      "overlay-opacity": 0,
      opacity: 1,
      "transition-property": "opacity, border-width, border-color",
      "transition-duration": "140ms",
    },
  },
  {
    selector: "node[?showLabel]",
    style: {
      label: "data(label)",
    },
  },
  {
    selector: "node.connected",
    style: {
      "z-index": 5,
    },
  },
  {
    selector: "node.selected",
    style: {
      "border-width": 4,
      "border-color": "rgba(255,255,255,0.85)",
      "shadow-blur": 26,
      "shadow-color": "rgba(0,0,0,0.34)",
      "shadow-opacity": 1,
    },
  },
  {
    selector: "node.highlighted",
    style: {
      "border-width": 2,
      "border-color": "rgba(255,255,255,0.55)",
      "shadow-blur": 18,
      "shadow-color": "rgba(0,0,0,0.22)",
      "shadow-opacity": 1,
    },
  },
  {
    selector: "node.dimmed",
    style: {
      opacity: 0.18,
    },
  },
  {
    selector: "edge",
    style: {
      width: 1.6,
      "line-color": "rgba(148,163,184,0.36)",
      "target-arrow-color": "rgba(148,163,184,0.36)",
      "target-arrow-shape": "triangle",
      "curve-style": "bezier",
      opacity: 1,
      "transition-property": "opacity, line-color, target-arrow-color",
      "transition-duration": "140ms",
    },
  },
  {
    selector: "edge[relationshipType != 'dependency']",
    style: {
      "target-arrow-shape": "none",
    },
  },
  {
    selector: "edge.dimmed",
    style: {
      opacity: 0.12,
      "line-color": "rgba(148,163,184,0.12)",
      "target-arrow-color": "rgba(148,163,184,0.12)",
    },
  },
];

function GraphControlsRail({
  onZoomIn,
  onZoomOut,
  onFitView,
}: {
  onZoomIn: () => void;
  onZoomOut: () => void;
  onFitView: () => void;
}) {
  return (
    <div className="pointer-events-auto absolute bottom-4 right-4 z-20 overflow-hidden rounded-2xl border border-white/8 bg-[#11151c]/90 shadow-[0_18px_40px_rgba(0,0,0,0.32)] backdrop-blur">
      <button
        type="button"
        className="flex h-[42px] w-[42px] items-center justify-center border-0 border-b border-white/6 bg-transparent text-[rgba(232,234,237,0.84)] transition-colors hover:bg-white/6 hover:text-[var(--color-foreground)]"
        onClick={onZoomIn}
        aria-label="Zoom in"
      >
        <Plus className="h-4 w-4" />
      </button>
      <button
        type="button"
        className="flex h-[42px] w-[42px] items-center justify-center border-0 border-b border-white/6 bg-transparent text-[rgba(232,234,237,0.84)] transition-colors hover:bg-white/6 hover:text-[var(--color-foreground)]"
        onClick={onZoomOut}
        aria-label="Zoom out"
      >
        <Minus className="h-4 w-4" />
      </button>
      <button
        type="button"
        className="flex h-[42px] w-[42px] items-center justify-center border-0 bg-transparent text-[rgba(232,234,237,0.84)] transition-colors hover:bg-white/6 hover:text-[var(--color-foreground)]"
        onClick={onFitView}
        aria-label="Fit view"
      >
        <Expand className="h-4 w-4" />
      </button>
    </div>
  );
}

function GraphFilterMenu({
  showIsolated,
  onShowIsolatedChange,
}: {
  showIsolated: boolean;
  onShowIsolatedChange: (checked: boolean) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  return (
    <div className="pointer-events-auto absolute right-4 top-4 z-20">
      <DropdownMenu.Root modal={false} onOpenChange={setMenuOpen}>
        <Tooltip content="Filter relationships">
          <DropdownMenu.Trigger asChild>
            <Button
              type="button"
              variant={menuOpen || showIsolated ? "default" : "ghost"}
              size="icon"
              aria-label="Filter relationships"
            >
              <Filter aria-hidden="true" className="h-4 w-4" />
            </Button>
          </DropdownMenu.Trigger>
        </Tooltip>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            align="end"
            sideOffset={6}
            className="modly-dropdown-motion z-50 min-w-48 rounded-md border border-[var(--color-border)] bg-[var(--color-card)] p-2 ring-1 ring-white/25 shadow-[0_0_14px_rgba(255,255,255,0.18)] outline-none"
          >
            <DropdownMenu.CheckboxItem
              checked={showIsolated}
              onCheckedChange={(checked) => onShowIsolatedChange(checked === true)}
              onSelect={(event) => event.preventDefault()}
              className="relative flex min-h-9 cursor-pointer items-center rounded px-2 pr-7 text-sm text-[var(--color-foreground)] outline-none data-[highlighted]:text-[var(--color-primary)] data-[state=checked]:text-[var(--color-primary)]"
            >
              <span>Show isolated mods</span>
              <DropdownMenu.ItemIndicator className="absolute right-2 text-[var(--color-primary)]">
                <Check aria-hidden="true" className="h-4 w-4" />
              </DropdownMenu.ItemIndicator>
            </DropdownMenu.CheckboxItem>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </div>
  );
}

export function RelationshipsPage() {
  const queryClient = useQueryClient();
  const { data: instances = [] } = useInstances();
  const { selectedInstanceId, setSelectedInstance } = useAppStore();
  const instanceId = selectedInstanceId ?? instances[0]?.id ?? null;
  const selectedInstance =
    instances.find((instance) => instance.id === instanceId) ?? null;
  const { data: mods = [] } = useMods(instanceId);
  const { data: graph = null, isLoading: graphLoading } =
    useInstanceRelationshipGraph(instanceId);
  const rebuildStatus = useRelationshipRebuildJob((job) => job.status);
  const activeModChangeJob = useModChangeJobLock((job) => job.activeJob);

  const [activeModId, setActiveModId] = useState<string | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const linkedPath = searchParams.get("mod");
  useEffect(() => {
    if (!linkedPath || !mods.length) return;
    const mod = mods.find((item) => item.filePath === linkedPath);
    if (mod) setActiveModId(mod.id);
    setSearchParams((params) => { params.delete("mod"); return params; }, { replace: true });
  }, [linkedPath, mods, setSearchParams]);
  const [search, setSearch] = useSessionPageState("relationships.search", "");
  const [showIsolated, setShowIsolated] = useSessionPageState("relationships.showIsolated", false);

  const searchedMod = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return null;
    return (
      mods.find((mod) =>
        [mod.metadata?.name ?? "", mod.fileName, mod.metadata?.modId ?? ""]
          .join(" ")
          .toLowerCase()
          .includes(query)
      ) ?? null
    );
  }, [mods, search]);

  const modrinthProjectByModId = useMemo(() => {
    const entries = mods
      .map((mod) => [
        mod.id,
        extractModrinthProjectId(mod.metadata?.modrinthUrl ?? mod.sourceUrl ?? null),
      ] as const)
      .filter((entry): entry is readonly [string, string] => !!entry[1]);
    return new Map(entries);
  }, [mods]);

  const projectIds = useMemo(
    () => Array.from(new Set(modrinthProjectByModId.values())).sort(),
    [modrinthProjectByModId]
  );
  const { data: modrinthProjects = [] } = useModrinthProjects(projectIds);
  const modIconByModId = useMemo(
    () =>
      new Map(
        Array.from(modrinthProjectByModId.entries()).map(([modId, projectId]) => [
          modId,
          modrinthProjects.find((project) => project.projectId === projectId)?.iconUrl ?? null,
        ])
      ),
    [modrinthProjectByModId, modrinthProjects]
  );

  const focusModId = activeModId ?? searchedMod?.id ?? null;
  const selectedMod = mods.find((mod) => mod.id === activeModId) ?? null;

  const graphState = useMemo(
    () =>
      buildDerivedGraphState(
        graph?.nodes ?? [],
        graph?.edges ?? [],
        showIsolated,
        modIconByModId
      ),
    [graph?.edges, graph?.nodes, modIconByModId, showIsolated]
  );

  const focusState = useMemo(
    () => buildGraphFocusState(graphState.visibleEdges, focusModId),
    [focusModId, graphState.visibleEdges]
  );

  const handleRescanMods = () => {
    if (!instanceId || !selectedInstance) return;
    startRelationshipRebuildJob(instanceId, selectedInstance.name, queryClient);
  };

  return (
    <div className="flex flex-col gap-5">
      <PageShell
        title={
          <ThemedSelect
            appearance="heading"
            value={instanceId ?? ""}
            onValueChange={(value) => setSelectedInstance(value || null)}
            aria-label="Select instance"
            disabled={instances.length === 0}
            placeholder="Select instance"
            options={instances.map((instance) => ({ value: instance.id, label: instance.name }))}
          />
        }
        controls={
          <>
            <Tooltip content="Rebuild relationships">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="bg-transparent hover:bg-transparent"
                onClick={handleRescanMods}
                disabled={!instanceId || !!activeModChangeJob}
                aria-label="Rebuild relationships"
              >
                <RefreshCw aria-hidden="true" className={`h-4 w-4 ${rebuildStatus === "running" ? "animate-spin" : ""}`} />
              </Button>
            </Tooltip>
            <PageSearchBar
              value={search}
              onChange={setSearch}
              placeholder="Search mods in graph..."
              className="sm:max-w-xs"
              activityLabel="relationships"
              activityContext={selectedInstance?.name}
              clearable
            />
          </>
        }
      />

      {!instanceId ? (
        <Card>
          <CardContent className="flex h-56 items-center justify-center text-[var(--color-muted-foreground)]">
            Select an instance to inspect relationships.
          </CardContent>
        </Card>
      ) : graphLoading ? (
        <RelationshipGraphSkeleton />
      ) : !graph || graph.edges.length === 0 ? (
        <EmptyGraphState
          mods={mods}
          selectedInstanceName={selectedInstance?.name ?? "this instance"}
          onOpenFirst={() => setActiveModId(mods[0]?.id ?? null)}
        />
      ) : (
        <Card className="overflow-hidden">
          <CardContent className="p-0">
            <RelationshipsGraphCanvas
              graphState={graphState}
              focusState={focusState}
              onOpenNode={setActiveModId}
              showIsolated={showIsolated}
              onShowIsolatedChange={setShowIsolated}
            />
          </CardContent>
        </Card>
      )}

      <RelationshipModal
        mod={selectedMod}
        mods={mods}
        graphEdges={graph?.edges.filter((edge) => edge.sourceModId === activeModId || edge.targetModId === activeModId) ?? []}
        open={!!selectedMod}
        onOpenChange={(open) => {
          if (!open) setActiveModId(null);
        }}
      />

    </div>
  );
}

function RelationshipGraphSkeleton() {
  return (
    <Card aria-busy="true" aria-label="Loading relationship graph">
      <CardContent className="relative h-[36rem] overflow-hidden p-6">
        <Skeleton className="absolute left-[12%] top-[18%] h-14 w-32" />
        <Skeleton className="absolute left-[42%] top-[11%] h-14 w-36" />
        <Skeleton className="absolute right-[12%] top-[28%] h-14 w-28" />
        <Skeleton className="absolute bottom-[18%] left-[30%] h-14 w-36" />
        <Skeleton className="absolute bottom-[14%] right-[28%] h-14 w-32" />
        <Skeleton className="absolute left-[31%] top-[31%] h-px w-[18%] rounded-none" />
        <Skeleton className="absolute right-[24%] top-[34%] h-px w-[18%] rounded-none" />
        <Skeleton className="absolute bottom-[30%] left-[40%] h-px w-[15%] rounded-none" />
      </CardContent>
    </Card>
  );
}

function EmptyGraphState({
  mods,
  selectedInstanceName,
  onOpenFirst,
}: {
  mods: ModFile[];
  selectedInstanceName: string;
  onOpenFirst: () => void;
}) {
  return (
    <Card className="overflow-hidden">
      <CardContent className="flex min-h-[32rem] flex-col items-center justify-center gap-5 bg-[radial-gradient(circle_at_top,rgba(34,197,94,0.12),transparent_28%),linear-gradient(180deg,rgba(20,24,32,0.98),rgba(13,15,18,1))] p-10 text-center">
        <div className="flex h-16 w-16 items-center justify-center rounded-2xl border border-[var(--color-border)] bg-[var(--color-card)]">
          <Sparkles className="h-8 w-8 text-[var(--color-accent)]" />
        </div>
        <div className="max-w-2xl space-y-2">
          <h2 className="text-2xl font-semibold">No relationships yet</h2>
          <p className="text-sm text-[var(--color-muted-foreground)]">
            {selectedInstanceName}
          </p>
        </div>
        <Button type="button" onClick={onOpenFirst} disabled={mods.length === 0}>
          <Plus className="h-4 w-4" />
          {mods.length === 0 ? "No mods available" : "Open a mod"}
        </Button>
      </CardContent>
    </Card>
  );
}

function RelationshipsGraphCanvas({
  graphState,
  focusState,
  onOpenNode,
  showIsolated,
  onShowIsolatedChange,
}: {
  graphState: DerivedGraphState;
  focusState: GraphFocusState;
  onOpenNode: (modId: string | null) => void;
  showIsolated: boolean;
  onShowIsolatedChange: (checked: boolean) => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const cyRef = useRef<Core | null>(null);
  const onOpenNodeRef = useRef(onOpenNode);

  onOpenNodeRef.current = onOpenNode;

  const structureElements = useMemo<ElementDefinition[]>(
    () => buildCytoscapeStructureElements(graphState),
    [graphState.nodeMetaById, graphState.visibleEdges, graphState.visibleNodes]
  );

  useEffect(() => {
    if (!containerRef.current || cyRef.current) return;

    const cy = cytoscape({
      container: containerRef.current,
      style: CYTOSCAPE_STYLES,
      minZoom: 0.2,
      maxZoom: 1.4,
      boxSelectionEnabled: false,
      autoungrabify: true,
      elements: [],
    });

    cy.on("tap", "node", (event) => {
      onOpenNodeRef.current(event.target.id());
    });

    cyRef.current = cy;
    return () => {
      cy.destroy();
      cyRef.current = null;
    };
  }, []);

  useEffect(() => {
    const cy = cyRef.current;
    if (!cy) return;

    cy.elements().remove();
    cy.add(structureElements);
    runLowCrossingLayout(cy);
    queueMicrotask(() => {
      if (cy.destroyed()) return;
      const visible = cy.elements(":visible");
      if (visible.length > 0) {
        cy.fit(visible, 42);
      }
    });
  }, [structureElements]);

  useEffect(() => {
    const cy = cyRef.current;
    if (!cy) return;

    applyGraphFocusState(cy, graphState.nodeMetaById, focusState);
  }, [focusState, graphState.nodeMetaById]);

  return (
    <div className="relationships-graph relative h-[calc(100vh-15rem)] min-h-[38rem] bg-[radial-gradient(circle_at_50%_40%,rgba(255,255,255,0.08),transparent_24%),linear-gradient(180deg,#11151c,#0b0e13)]">
      <div ref={containerRef} className="h-full w-full" />
      <GraphFilterMenu
        showIsolated={showIsolated}
        onShowIsolatedChange={onShowIsolatedChange}
      />
      <GraphControlsRail
        onZoomIn={() => {
          const cy = cyRef.current;
          if (!cy) return;
          cy.zoom({
            level: Math.min(cy.maxZoom(), cy.zoom() * 1.18),
            renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 },
          });
        }}
        onZoomOut={() => {
          const cy = cyRef.current;
          if (!cy) return;
          cy.zoom({
            level: Math.max(cy.minZoom(), cy.zoom() / 1.18),
            renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 },
          });
        }}
        onFitView={() => {
          const cy = cyRef.current;
          if (!cy) return;
          const visible = cy.elements(":visible");
          if (visible.length > 0) cy.fit(visible, 42);
        }}
      />
    </div>
  );
}

function RelationshipModal({
  mod,
  mods,
  graphEdges,
  open,
  onOpenChange,
}: {
  mod: ModFile | null;
  mods: ModFile[];
  graphEdges: ModRelationshipEdge[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const updateModMutation = useSetModRelationships();
  const [draftRelatedMods, setDraftRelatedMods] = useState<UpdateModRelationshipInput[]>([]);
  const [draftRequiredByIds, setDraftRequiredByIds] = useState<string[]>([]);
  const [removedRequiredByIds, setRemovedRequiredByIds] = useState<string[]>([]);
  const [removedRequiresIds, setRemovedRequiresIds] = useState<string[]>([]);
  const [removedOutgoingIds, setRemovedOutgoingIds] = useState<string[]>([]);
  const [requiredByPickerOpen, setRequiredByPickerOpen] = useState(false);
  const [requiresPickerOpen, setRequiresPickerOpen] = useState(false);
  const requiredByTriggerRef = useRef<HTMLButtonElement | null>(null);
  const requiresTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    setDraftRelatedMods(mod?.relatedMods ?? []);
    setDraftRequiredByIds([]);
    setRemovedRequiredByIds([]);
    setRemovedRequiresIds([]);
    setRemovedOutgoingIds([]);
    setRequiredByPickerOpen(false);
    setRequiresPickerOpen(false);
    setSaveError(null);
    updateModMutation.reset();
  }, [mod?.id, open]);

  const relationshipOptions = useMemo(
    () =>
      [...mods]
        .filter((candidate) => candidate.id !== mod?.id)
        .sort((a, b) => getModDisplayName(a).localeCompare(getModDisplayName(b))),
    [mods, mod?.id]
  );
  const graphLinks = useMemo(() => {
    if (!mod) return [];
    const draftTargets = new Set(draftRelatedMods.map((row) => row.targetModId));
    const seen = new Set<string>();
    return graphEdges.flatMap((edge) => {
      const outgoing = edge.sourceModId === mod.id;
      const otherId = outgoing ? edge.targetModId : edge.sourceModId;
      if (outgoing && edge.createdAt !== "detected") return [];
      const direction = edge.relationshipType === "dependency" ? outgoing ? "Requires" : "Required by" : "Related to";
      const key = `${otherId}:${direction}`;
      if ((direction === "Related to" && draftTargets.has(otherId)) || seen.has(key)) return [];
      seen.add(key);
      return [{ id: edge.id, modId: otherId, name: outgoing ? edge.targetModName : edge.sourceModName, direction }];
    });
  }, [graphEdges, mod, draftRelatedMods]);
  const requiredByLinks = graphLinks.filter((link) => link.direction === "Required by" && !removedRequiredByIds.includes(link.modId));
  const requiresLinks = graphLinks.filter((link) => link.direction === "Requires" && !removedRequiresIds.includes(link.modId));
  const relatedLinks = graphLinks.filter((link) => link.direction === "Related to");
  const requiresDraftRows = draftRelatedMods.map((row, index) => ({ row, index })).filter(({ row }) => row.relationshipType === "dependency");
  const relatedDraftRows = draftRelatedMods.map((row, index) => ({ row, index })).filter(({ row }) => row.relationshipType !== "dependency");

  const isDraftChanged =
    JSON.stringify(draftRelatedMods) !== JSON.stringify(mod?.relatedMods ?? []);
  const hasChanges = isDraftChanged || draftRequiredByIds.length > 0 || removedRequiredByIds.length > 0 || removedRequiresIds.length > 0 || removedOutgoingIds.length > 0;

  const removeRelatedMod = (index: number) => {
    const targetId = draftRelatedMods[index]?.targetModId;
    if (targetId && mod?.relatedMods.some((link) => link.targetModId === targetId)) {
      setRemovedOutgoingIds((current) => [...current, targetId]);
    }
    setDraftRelatedMods((current) => current.filter((_, rowIndex) => rowIndex !== index));
  };

  const handleSaveRelationships = async () => {
    if (!mod || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      if (isDraftChanged) {
        await updateModMutation.mutateAsync({ modId: mod.id, relatedMods: draftRelatedMods });
      }
      if (draftRequiredByIds.length > 0 || removedRequiredByIds.length > 0) {
        const latestMods = await api.mods.list(mod.instanceId);
        for (const sourceId of [...draftRequiredByIds, ...removedRequiredByIds]) {
          const source = latestMods.find((candidate) => candidate.id === sourceId);
          if (!source) throw new Error("A selected mod is no longer installed.");
          const adding = draftRequiredByIds.includes(sourceId);
          const existing = source.relatedMods.find((link) => link.targetModId === mod.id);
          if (adding ? existing?.relationshipType !== "dependency" : !!existing) {
            await api.mods.setRelationships(sourceId, [
              ...source.relatedMods.filter((link) => link.targetModId !== mod.id),
              ...(adding ? [{ targetModId: mod.id, relationshipType: "dependency" as const }] : []),
            ]);
          }
          await api.mods.setRelationshipExcluded(sourceId, mod.id, !adding);
        }
      }
      for (const targetId of new Set([...removedOutgoingIds, ...removedRequiresIds])) {
        await api.mods.setRelationshipExcluded(mod.id, targetId, true);
      }
      void queryClient.invalidateQueries({ queryKey: ["mods", mod.instanceId] });
      void queryClient.invalidateQueries({ queryKey: ["instance-relationship-graph", mod.instanceId] });
      void queryClient.invalidateQueries({ queryKey: ["mod-info-relationships", mod.instanceId] });
      onOpenChange(false);
    } catch (error) {
      setSaveError(String(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[min(85vh,48rem)] max-w-3xl grid-rows-[auto_minmax(0,1fr)_auto]">
        {!mod ? null : (
          <>
            <DialogHeader>
              <DialogTitle>{getModDisplayName(mod)}</DialogTitle>
              <DialogDescription className="sr-only">Relationships for {getModDisplayName(mod)}</DialogDescription>
            </DialogHeader>

            <div className="min-h-0 space-y-3 overflow-y-auto pr-2 [scrollbar-color:var(--color-border)_transparent] [scrollbar-width:thin]">
              <div className="grid items-start gap-5 sm:grid-cols-2">
                <table className="w-full table-fixed border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-[var(--color-border)]">
                      <th scope="col" className="font-medium">
                        <div className="flex items-center justify-between gap-2 pb-1">
                          <span>Required by</span>
                          <button
                            ref={requiredByTriggerRef}
                            type="button"
                            aria-label={requiredByPickerOpen ? "Close Required by selector" : "Add Required by mod"}
                            aria-expanded={requiredByPickerOpen}
                            aria-controls="required-by-add-picker"
                            onClick={() => setRequiredByPickerOpen((current) => !current)}
                            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-[var(--color-muted-foreground)] hover:text-[var(--color-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"
                          >
                            <Plus aria-hidden="true" className={`h-4 w-4 transition-transform duration-200 motion-reduce:transition-none ${requiredByPickerOpen ? "rotate-45" : ""}`} />
                          </button>
                        </div>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td className="p-0">
                        <RelatedModPicker
                          id="required-by-add-picker"
                          expanded={requiredByPickerOpen}
                          onClose={() => {
                            setRequiredByPickerOpen(false);
                            requestAnimationFrame(() => requiredByTriggerRef.current?.focus());
                          }}
                          value=""
                          options={relationshipOptions}
                          disabledIds={requiredByLinks.map((link) => link.modId).concat(draftRequiredByIds)}
                          onChange={(sourceId) => {
                            if (removedRequiredByIds.includes(sourceId)) {
                              setRemovedRequiredByIds((current) => current.filter((id) => id !== sourceId));
                            } else {
                              setDraftRequiredByIds((current) => [...current, sourceId]);
                            }
                          }}
                          placeholder="Add a mod..."
                          ariaLabel="Add a mod that requires this mod"
                        />
                      </td>
                    </tr>
                    {draftRequiredByIds.map((sourceId) => (
                      <tr key={sourceId} className="group border-b border-[var(--color-border)]/50">
                        <td className="py-1.5">
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="min-w-0 flex-1 truncate">
                              {relationshipOptions.find((candidate) => candidate.id === sourceId)?.metadata?.name ?? relationshipOptions.find((candidate) => candidate.id === sourceId)?.fileName ?? "Unknown mod"}
                            </span>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 shrink-0 bg-transparent sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100"
                              onClick={() => setDraftRequiredByIds((current) => current.filter((id) => id !== sourceId))}
                              aria-label="Remove pending required-by mod"
                            >
                              <X aria-hidden="true" className="h-4 w-4" />
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                    {requiredByLinks.map((link) => (
                      <tr key={link.id} className="group border-b border-[var(--color-border)]/50 last:border-0">
                        <td className="py-1.5">
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="min-w-0 flex-1 truncate">{link.name}</span>
                            <Button type="button" variant="ghost" size="icon" className="h-8 w-8 shrink-0 bg-transparent sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100" onClick={() => setRemovedRequiredByIds((current) => [...current, link.modId])} aria-label={`Remove ${link.name} from Required by`}><X aria-hidden="true" className="h-4 w-4" /></Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <table className="w-full table-fixed border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-[var(--color-border)]">
                      <th scope="col" className="font-medium">
                        <div className="flex items-center justify-between gap-2 pb-1">
                          <span>Requires</span>
                          <button
                            ref={requiresTriggerRef}
                            type="button"
                            aria-label={requiresPickerOpen ? "Close Requires selector" : "Add Requires mod"}
                            aria-expanded={requiresPickerOpen}
                            aria-controls="requires-add-picker"
                            onClick={() => setRequiresPickerOpen((current) => !current)}
                            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-[var(--color-muted-foreground)] hover:text-[var(--color-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"
                          >
                            <Plus aria-hidden="true" className={`h-4 w-4 transition-transform duration-200 motion-reduce:transition-none ${requiresPickerOpen ? "rotate-45" : ""}`} />
                          </button>
                        </div>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td className="p-0">
                        <RelatedModPicker
                          id="requires-add-picker"
                          expanded={requiresPickerOpen}
                          onClose={() => {
                            setRequiresPickerOpen(false);
                            requestAnimationFrame(() => requiresTriggerRef.current?.focus());
                          }}
                          value=""
                          options={relationshipOptions}
                          disabledIds={requiresLinks.map((link) => link.modId).concat(draftRelatedMods.map((row) => row.targetModId))}
                          onChange={(targetModId) => {
                            if (removedRequiresIds.includes(targetModId)) {
                              setRemovedRequiresIds((current) => current.filter((id) => id !== targetModId));
                            } else {
                              setDraftRelatedMods((current) => [...current, { targetModId, relationshipType: "dependency" }]);
                              setRemovedOutgoingIds((current) => current.filter((id) => id !== targetModId));
                            }
                          }}
                          placeholder="Add a mod..."
                          ariaLabel="Add a mod required by this mod"
                        />
                      </td>
                    </tr>
                    {requiresLinks.map((link) => (
                      <tr key={link.id} className="group border-b border-[var(--color-border)]/50">
                        <td className="py-1.5">
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="min-w-0 flex-1 truncate">{link.name}</span>
                            <Button type="button" variant="ghost" size="icon" className="h-8 w-8 shrink-0 bg-transparent sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100" onClick={() => setRemovedRequiresIds((current) => [...current, link.modId])} aria-label={`Remove ${link.name} from Requires`}><X aria-hidden="true" className="h-4 w-4" /></Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                    {requiresDraftRows.map(({ row, index }) => (
                      <tr key={`${row.targetModId || "new"}-${index}`} className="group border-b border-[var(--color-border)]/50 last:border-0">
                        <td className="py-1.5">
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="min-w-0 flex-1 truncate">{relationshipOptions.find((candidate) => candidate.id === row.targetModId)?.metadata?.name ?? relationshipOptions.find((candidate) => candidate.id === row.targetModId)?.fileName ?? "Unknown mod"}</span>
                            <Button type="button" variant="ghost" size="icon" className="h-8 w-8 shrink-0 bg-transparent transition-opacity hover:bg-transparent sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100" onClick={() => removeRelatedMod(index)} aria-label={`Remove relationship with ${relationshipOptions.find((candidate) => candidate.id === row.targetModId)?.metadata?.name ?? "selected mod"}`}><X aria-hidden="true" className="h-4 w-4" /></Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {(relatedLinks.length > 0 || relatedDraftRows.length > 0) && (
                <div className="space-y-2 pt-2 text-sm">
                  <p className="font-medium">Related to</p>
                  <ul className="list-disc space-y-1 pl-6">
                    {relatedLinks.map((link) => <li key={link.id}>{link.name}</li>)}
                    {relatedDraftRows.map(({ row, index }) => (
                      <li key={`${row.targetModId}-${index}`} className="group">
                        <span>{relationshipOptions.find((candidate) => candidate.id === row.targetModId)?.metadata?.name ?? relationshipOptions.find((candidate) => candidate.id === row.targetModId)?.fileName ?? "Unknown mod"}</span>
                        <Button type="button" variant="ghost" size="icon" className="ml-2 h-7 w-7 bg-transparent" onClick={() => removeRelatedMod(index)} aria-label="Remove relationship"><X aria-hidden="true" className="h-4 w-4" /></Button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {saveError && <p role="alert" className="text-sm text-[var(--color-destructive)]">{saveError}</p>}
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button type="button" onClick={handleSaveRelationships} disabled={saving || !hasChanges}>
                <Save className="h-4 w-4" />
                Save
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function RelatedModPicker({
  id,
  expanded,
  onClose,
  value,
  options,
  disabledIds,
  onChange,
  placeholder,
  ariaLabel,
}: {
  id: string;
  expanded: boolean;
  onClose: () => void;
  value: string;
  options: ModFile[];
  disabledIds: string[];
  onChange: (targetModId: string) => void;
  placeholder: string;
  ariaLabel: string;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const pickerRef = useRef<HTMLDivElement | null>(null);
  const availableOptions = options.filter(
    (candidate) => !disabledIds.includes(candidate.id) || candidate.id === value
  );

  useEffect(() => {
    if (!expanded) {
      setMenuOpen(false);
      return;
    }
    const delay = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 280;
    const timer = window.setTimeout(() => setMenuOpen(true), delay);
    return () => window.clearTimeout(timer);
  }, [expanded]);

  const handleSelect = (targetModId: string) => {
    onChange(targetModId);
    setMenuOpen(false);
    onClose();
  };

  return (
    <div ref={pickerRef} id={id} className={`grid transition-[grid-template-rows] duration-300 ease-out motion-reduce:transition-none ${expanded ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`}>
      <div className="min-h-0 overflow-hidden">
        <div inert={!expanded} aria-hidden={!expanded} className={`pb-1 pt-2 transition-[opacity,transform] duration-200 motion-reduce:transition-none ${expanded ? "translate-y-0 opacity-100" : "-translate-y-2 opacity-0"}`}>
          <ThemedSelect
            className="w-full"
            value={value}
            aria-label={ariaLabel}
            placeholder={placeholder}
            mutedPlaceholder
            disabled={!expanded || availableOptions.length === 0}
            open={menuOpen}
            portalContainer={menuOpen ? pickerRef.current?.closest<HTMLElement>("[role=dialog]") ?? undefined : undefined}
            onOpenChange={setMenuOpen}
            onValueChange={handleSelect}
            options={availableOptions.map((candidate) => ({ value: candidate.id, label: getModDisplayName(candidate) }))}
          />
        </div>
      </div>
    </div>
  );
}

function getModDisplayName(mod: ModFile) {
  return mod.metadata?.name ?? mod.fileName;
}

function extractModrinthProjectId(url: string | null) {
  if (!url || !url.includes("modrinth.com")) return null;

  try {
    const parsed = new URL(url);
    const parts = parsed.pathname.split("/").filter(Boolean);
    const projectIndex = parts.findIndex((part) => part === "mod" || part === "project");
    return projectIndex >= 0 ? parts[projectIndex + 1] ?? null : null;
  } catch {
    const match = url.match(/modrinth\.com\/(?:mod|project)\/([^/?#]+)/i);
    return match?.[1] ?? null;
  }
}

function getNodeMonogram(label: string) {
  const words = label
    .split(/[\s_-]+/)
    .map((word) => word.trim())
    .filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0].slice(0, 2);
  return `${words[0][0] ?? ""}${words[1][0] ?? ""}`;
}

function buildMonogramDataUri(monogram: string) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><text x="50%" y="54%" dominant-baseline="middle" text-anchor="middle" fill="white" font-family="Segoe UI, sans-serif" font-size="24" font-weight="700">${escapeHtml(monogram.toUpperCase())}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function buildDerivedGraphState(
  nodes: ModRelationshipGraphNode[],
  allEdges: ModRelationshipEdge[],
  showIsolated: boolean,
  modIconByModId: Map<string, string | null>
): DerivedGraphState {
  const degreeCount = new Map<string, number>();

  for (const node of nodes) {
    degreeCount.set(node.id, 0);
  }

  for (const edge of allEdges) {
    degreeCount.set(edge.sourceModId, (degreeCount.get(edge.sourceModId) ?? 0) + 1);
    degreeCount.set(edge.targetModId, (degreeCount.get(edge.targetModId) ?? 0) + 1);

  }

  const visibleEdges = allEdges;

  const structuralNodeIds = new Set<string>();
  const nodeMetaById = new Map<string, DerivedNodeMeta>();
  for (const node of nodes) {
    const degree = degreeCount.get(node.id) ?? 0;
    const role: GraphNodeRole = degree === 0 ? "isolated" : "connected";
    const baseSize = role === "connected" ? 52 : 22;
    const multiplier = role === "connected" ? 4 : 1.2;
    const size = Math.min(112, baseSize + degree * multiplier);
    const monogram = getNodeMonogram(node.label);

    nodeMetaById.set(node.id, {
      id: node.id,
      label: node.label,
      role,
      degree,
      size,
      imageUrl: modIconByModId.get(node.id) ?? buildMonogramDataUri(monogram),
    });

    if (degree > 0 || showIsolated) {
      structuralNodeIds.add(node.id);
    }
  }

  return {
    nodeMetaById,
    visibleNodes: nodes.filter((node) => structuralNodeIds.has(node.id)),
    visibleEdges,
    structuralNodeIds,
  };
}

function buildGraphFocusState(
  visibleEdges: ModRelationshipEdge[],
  focusModId: string | null
): GraphFocusState {
  const highlightedNodeIds = new Set<string>();
  if (focusModId) {
    highlightedNodeIds.add(focusModId);
    for (const edge of visibleEdges) {
      if (edge.sourceModId === focusModId) highlightedNodeIds.add(edge.targetModId);
      if (edge.targetModId === focusModId) highlightedNodeIds.add(edge.sourceModId);
    }
  }

  return {
    focusedNodeId: focusModId,
    highlightedNodeIds,
  };
}

function buildCytoscapeStructureElements(graphState: DerivedGraphState): ElementDefinition[] {
  const elements: ElementDefinition[] = [];
  const { nodeMetaById, visibleNodes, visibleEdges } = graphState;

  for (const node of visibleNodes) {
    const meta = nodeMetaById.get(node.id);
    if (!meta) continue;
    elements.push({
      data: {
        id: node.id,
        label: meta.label,
        role: meta.role,
        size: meta.size,
        color: ROLE_COLORS[meta.role],
        imageUrl: meta.imageUrl,
        showLabel: meta.degree >= 5 || meta.role === "isolated",
      },
      classes: meta.role,
    });
  }

  for (const edge of visibleEdges) {
    elements.push({
      data: {
        id: edge.id,
        source: edge.sourceModId,
        target: edge.targetModId,
        relationshipType: edge.relationshipType,
      },
    });
  }

  return elements;
}

function applyGraphFocusState(
  cy: Core,
  nodeMetaById: Map<string, DerivedNodeMeta>,
  focusState: GraphFocusState
) {
  const { focusedNodeId, highlightedNodeIds } = focusState;
  const focused = !!focusedNodeId;

  cy.batch(() => {
    cy.nodes().forEach((node) => {
      const meta = nodeMetaById.get(node.id());
      const isNeighbor = highlightedNodeIds.has(node.id());
      const isFocused = focusedNodeId === node.id();
      node.toggleClass("dimmed", focused && !isNeighbor);
      node.toggleClass("selected", focused && isFocused);
      node.toggleClass("highlighted", focused && isNeighbor && !isFocused);
      node.data(
        "showLabel",
        !focused ? (meta?.degree ?? 0) >= 5 || meta?.role === "isolated" : isNeighbor
      );
    });

    cy.edges().forEach((edge) => {
      const sourceId = edge.source().id();
      const targetId = edge.target().id();
      const isHighlighted =
        focused &&
        highlightedNodeIds.has(sourceId) &&
        highlightedNodeIds.has(targetId);
      edge.toggleClass("dimmed", focused && !isHighlighted);
    });
  });
}

function buildCytoscapeLayout(numIter: number): LayoutOptions {
  return {
    name: "cose",
    animate: false,
    fit: false,
    randomize: true,
    padding: 42,
    componentSpacing: 180,
    nodeRepulsion: (node) => {
      const role = node.data("role") as GraphNodeRole;
      return role === "connected" ? 840000 : 420000;
    },
    idealEdgeLength: 155,
    edgeElasticity: 110,
    gravity: 0.32,
    nestingFactor: 0.75,
    numIter,
    initialTemp: 180,
    coolingFactor: 0.93,
    minTemp: 1,
  };
}

function runLowCrossingLayout(cy: Core) {
  const attempts = cy.nodes().length > 250 || cy.edges().length > 500 ? 1 : 3;
  let bestCrossings = Infinity;
  let bestLength = Infinity;
  let bestPositions = new Map<string, { x: number; y: number }>();

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    cy.layout(buildCytoscapeLayout(attempts === 1 ? 1400 : 500)).run();
    const edges = cy.edges().map((edge) => ({
      sourceId: edge.source().id(),
      targetId: edge.target().id(),
      source: edge.source().position(),
      target: edge.target().position(),
    }));
    let crossings = 0;
    let length = 0;

    for (let i = 0; i < edges.length; i += 1) {
      const first = edges[i];
      length += Math.hypot(first.target.x - first.source.x, first.target.y - first.source.y);
      for (let j = i + 1; j < edges.length; j += 1) {
        const second = edges[j];
        if (first.sourceId === second.sourceId || first.sourceId === second.targetId ||
            first.targetId === second.sourceId || first.targetId === second.targetId) continue;
        if (pointSide(first.source, first.target, second.source) * pointSide(first.source, first.target, second.target) < 0 &&
            pointSide(second.source, second.target, first.source) * pointSide(second.source, second.target, first.target) < 0) {
          crossings += 1;
        }
      }
    }

    if (crossings < bestCrossings || (crossings === bestCrossings && length < bestLength)) {
      bestCrossings = crossings;
      bestLength = length;
      bestPositions = new Map(cy.nodes().map((node) => [node.id(), { ...node.position() }]));
    }
    if (bestCrossings === 0) break;
  }

  cy.batch(() => {
    cy.nodes().forEach((node) => {
      const position = bestPositions.get(node.id());
      if (position) node.position(position);
    });
  });
}

function pointSide(a: { x: number; y: number }, b: { x: number; y: number }, c: { x: number; y: number }) {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}
