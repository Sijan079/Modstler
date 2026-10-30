import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { RefreshCw, ScanSearch, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { PageShell } from "@/components/layout/PageShell";
import { ThemedSelect } from "@/components/ui/themed-select";
import { ScoutRecommendations } from "@/components/scout/ScoutRecommendations";
import { useInstances } from "@/hooks/useInstances";
import { useModSuggestions, useUpsertModSuggestion } from "@/hooks/useMods";
import { useCreateScoutInstanceTarget, useScoutAnalysis, useScoutPackProfile, useScoutRecommendations, useScoutTargets, useSearchScoutCandidates } from "@/hooks/useScout";
import type { Recommendation } from "@/lib/types";
import { api } from "@/lib/api";
import { isScoutAnalysisCurrent } from "@/lib/scout-evidence";
import { parseModSourceUrl } from "@/lib/mod-source-url";
import { useAppStore } from "@/store/app";
import { startRecommendModsJob, useRecommendModsJob } from "@/store/recommend-mods-job";

const SavedSuggestions = lazy(() => import("@/pages/ModSuggestions").then(({ ModSuggestionsPage }) => ({ default: ModSuggestionsPage })));

export function ScoutPage() {
  const { data: instances = [] } = useInstances();
  const { data: targets = [], isLoading: targetsLoading } = useScoutTargets();
  const { selectedInstanceId, setSelectedInstance } = useAppStore();
  const instanceId = selectedInstanceId ?? instances[0]?.id ?? null;
  const [targetId, setTargetId] = useState<string | null>(null);
  const createInstanceTarget = useCreateScoutInstanceTarget();
  const targetRequestInstanceId = useRef<string | null>(null);
  const recommendJob = useRecommendModsJob();
  const candidateSearch = useSearchScoutCandidates();
  const upsertSuggestion = useUpsertModSuggestion();
  const queryClient = useQueryClient();
  const [candidateQuery, setCandidateQuery] = useState("");
  const [activeTab, setActiveTab] = useState<"recommendations" | "suggestions">("recommendations");
  const [addingProjectId, setAddingProjectId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const selectedTarget = targets.find((target) => target.id === targetId) ?? null;
  const selectedInstance = instances.find((instance) => instance.id === selectedTarget?.instanceId) ?? null;
  const { data: suggestions = [] } = useModSuggestions(selectedTarget?.instanceId ?? null);
  const { data: decisions = [] } = useQuery({
    queryKey: ["scout-decisions", targetId], enabled: !!targetId,
    queryFn: () => targetId ? api.scout.listDecisions(targetId) : [],
  });
  const { data: savedAnalysis = null, isLoading: analysisLoading } = useScoutAnalysis(targetId);
  const { data: savedRecommendations = null } = useScoutRecommendations(targetId);
  const { data: profile = null, isLoading: profileLoading } = useScoutPackProfile(targetId);
  const analysis = savedAnalysis;
  const { data: truth, error: truthError } = useQuery({
    queryKey: ["scout-truth", selectedInstance?.id, analysis?.id], enabled: !!selectedInstance,
    queryFn: () => api.mods.truth(selectedInstance!.id),
  });
  const analysisCurrent = truth && analysis ? isScoutAnalysisCurrent(truth, analysis) : null;
  const recommending = recommendJob.status === "running" && recommendJob.targetId === targetId;

  useEffect(() => {
    if (!selectedInstanceId && instances[0]) setSelectedInstance(instances[0].id);
  }, [instances, selectedInstanceId, setSelectedInstance]);

  useEffect(() => {
    if (!instanceId) {
      setTargetId(null);
      return;
    }
    const target = targets.find((candidate) => candidate.instanceId === instanceId);
    if (target) {
      setTargetId(target.id);
      return;
    }
    if (targetsLoading || targetRequestInstanceId.current === instanceId) return;
    targetRequestInstanceId.current = instanceId;
    void createInstanceTarget.mutateAsync(instanceId).then((created) => setTargetId(created.id)).catch(() => undefined);
  }, [instanceId, targets, targetsLoading]);

  useEffect(() => {
    candidateSearch.reset();
  }, [targetId, analysis?.id, profile?.updatedAt]);

  const suggestedProjects = useMemo(
    () => new Set(suggestions.map((suggestion) => parseModSourceUrl(suggestion.sourceUrl)?.project).filter((project): project is string => !!project)),
    [suggestions],
  );
  const recommendationResult = candidateSearch.data ?? savedRecommendations;
  const visibleRecommendations = recommendationResult?.recommendations ?? null;

  const selectInstance = (value: string) => {
    if (value === instanceId) return;
    targetRequestInstanceId.current = null;
    setTargetId(null);
    setSelectedInstance(value || null);
  };

  const searchCandidates = () => {
    if (!targetId || analysisCurrent !== true || candidateQuery.trim().length < 2) return;
    candidateSearch.mutate({ targetId, query: candidateQuery.trim() });
  };

  const addToSuggestions = async (recommendation: Recommendation) => {
    if (!selectedTarget?.instanceId) return;
    const { candidate } = recommendation;
    setAddingProjectId(candidate.projectId);
    setActionError(null);
    try {
      await upsertSuggestion.mutateAsync({
        instanceId: selectedTarget.instanceId,
        fileName: candidate.title,
        filePath: "",
        enabled: true,
        hashSha256: null,
        sourceUrl: candidate.projectUrl,
        name: candidate.title,
        version: "?",
        authors: candidate.author ? [candidate.author] : [],
        loader: analysis?.loader ?? "unknown",
        side: "unknown",
        modIdField: candidate.slug,
        categoryIds: [],
      });
    } catch (error) {
      setActionError(String(error));
    } finally {
      setAddingProjectId(null);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <PageShell
        title={<ThemedSelect
          appearance="heading"
          value={instanceId ?? ""}
          onValueChange={selectInstance}
          aria-label="Select instance"
          disabled={instances.length === 0}
          placeholder="Select instance"
          options={instances.map((instance) => ({ value: instance.id, label: instance.name }))}
        />}
        controls={
          <Button onClick={() => { if (targetId && selectedInstance && startRecommendModsJob(targetId, selectedInstance, recommendationResult?.recommendations ?? [], queryClient)) candidateSearch.reset(); }} disabled={!targetId || !selectedInstance || !profile || recommending}>
            {recommending ? <RefreshCw className="h-4 w-4 animate-spin" /> : <ScanSearch className="h-4 w-4" />}
            {recommending ? "Finding mods..." : "Recommend Mods"}
          </Button>
        }
      />

      {createInstanceTarget.error && (
        <ErrorMessage error={createInstanceTarget.error} />
      )}
      {selectedTarget && <div className="flex gap-2 border-b border-[var(--color-border)]" role="group" aria-label="Discover sections">
        <Button variant="ghost" aria-pressed={activeTab === "recommendations"} className={activeTab === "recommendations" ? "rounded-none border-b-2 border-[var(--color-primary)]" : "rounded-none text-[var(--color-muted-foreground)]"} onClick={() => setActiveTab("recommendations")}>Recommendations</Button>
        <Button variant="ghost" aria-pressed={activeTab === "suggestions"} className={activeTab === "suggestions" ? "rounded-none border-b-2 border-[var(--color-primary)]" : "rounded-none text-[var(--color-muted-foreground)]"} onClick={() => setActiveTab("suggestions")}>Suggestions ({suggestions.length})</Button>
      </div>}
      {activeTab === "suggestions" && selectedTarget ? <Suspense fallback={<Card><CardContent className="p-5 text-sm text-[var(--color-muted-foreground)]">Loading suggestions…</CardContent></Card>}><SavedSuggestions key={selectedTarget.id} embedded /></Suspense> : selectedTarget && !profile && !profileLoading ? (
        <Card><CardContent className="flex flex-wrap items-center justify-between gap-4 p-5 text-sm"><p>A pack must have a profile before Discover can tailor its recommendations. Create one for this instance first.</p><Button variant="outline" asChild><Link to="/instances">Open Instances</Link></Button></CardContent></Card>
      ) : analysis ? (
            <ScoutRecommendations
              query={candidateQuery}
              onQueryChange={setCandidateQuery}
              onSearch={searchCandidates}
              loading={candidateSearch.isPending || recommending}
              canSearch={analysisCurrent === true}
              error={candidateSearch.error ?? upsertSuggestion.error ?? actionError}
              result={visibleRecommendations}
              searchWarning={recommendationResult?.searchWarning ?? null}
              truth={analysisCurrent ? truth ?? null : null}
              analysis={analysis}
              instance={selectedInstance}
              decisions={decisions}
              savedProjects={suggestedProjects}
              truthError={truthError ?? (analysisCurrent === false ? "The pack changed since the last recommendation scan. Choose Recommend Mods to refresh it." : null)}
              canSave={!!selectedTarget?.instanceId && analysisCurrent === true}
              addingProjectId={addingProjectId}
              onSave={addToSuggestions}
            />
      ) : selectedTarget && !analysis && !analysisLoading ? (
        <Card><CardContent className="p-8 text-center text-sm text-[var(--color-muted-foreground)]">Choose <strong>Recommend Mods</strong> to scan installed content and find mods that fit this pack's profile.</CardContent></Card>
      ) : null}
    </div>
  );
}

function ErrorMessage({ error }: { error: unknown }) {
  return <Card className="border-red-500/40"><CardContent className="flex items-center gap-2 p-4 text-sm text-red-300"><TriangleAlert className="h-4 w-4" />{error instanceof Error ? error.message : String(error)}</CardContent></Card>;
}
