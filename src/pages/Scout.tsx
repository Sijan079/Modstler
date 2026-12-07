import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { FolderOpen, ThumbsUp, Lightbulb, RefreshCw, ScanSearch, TriangleAlert, UserRoundPen } from "lucide-react";
import { EmptyState } from "@/components/ui/empty-state";
import { CardGridSkeleton, TableSkeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { PageShell } from "@/components/layout/PageShell";
import { ThemedSelect } from "@/components/ui/themed-select";
import { ScoutRecommendations } from "@/components/scout/ScoutRecommendations";
import { useInstances } from "@/hooks/useInstances";
import { useMods, useModSuggestions, useUpsertModSuggestion } from "@/hooks/useMods";
import { RequirementReviewDialog } from "@/components/mods/ChangePlanDialog";
import { resolveFixes } from "@/lib/update-requirements";
import { useCreateScoutInstanceTarget, useScoutAnalysis, useScoutPackProfile, useScoutRecommendations, useScoutTargets, useSearchScoutCandidates } from "@/hooks/useScout";
import type { Recommendation, ScoutFeedback } from "@/lib/types";
import { ScoutFeedbackDialog } from "@/components/scout/ScoutFeedbackDialog";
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
  const rated = useMemo(() => decisions.filter((item) => item.decision !== "seen"), [decisions]);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const setFeedback = async (projectId: string, decision: ScoutFeedback | "clear", recommendation?: Recommendation) => {
    if (!targetId) return;
    setActionError(null);
    try {
      await api.scout.setDecision(targetId, projectId, decision, recommendation?.candidate.title, recommendation?.candidate.categories);
    } catch (error) {
      setActionError(String(error));
    } finally {
      void queryClient.invalidateQueries({ queryKey: ["scout-decisions", targetId] });
    }
  };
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

  const { data: installedMods = [] } = useMods(selectedInstance?.id ?? null);
  const [installing, setInstalling] = useState<Recommendation | null>(null);
  const [suggestionActions, setSuggestionActions] = useState<HTMLDivElement | null>(null);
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
      await setFeedback(candidate.projectId, "liked", recommendation);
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
        controls={activeTab === "suggestions" && selectedTarget ? <div ref={setSuggestionActions} className="flex flex-wrap items-center gap-2" /> :
          <div className="flex flex-wrap items-center gap-2">
          {rated.length > 0 && <Button variant="ghost" className="border border-[var(--color-border)] bg-transparent hover:border-[var(--color-primary)] hover:bg-transparent hover:text-[var(--color-primary)]" onClick={() => setFeedbackOpen(true)}>
            <ThumbsUp aria-hidden="true" className="h-4 w-4" />Feedback {rated.length}
          </Button>}
          <Button onClick={() => { if (targetId && selectedInstance && startRecommendModsJob(targetId, selectedInstance, recommendationResult?.recommendations ?? [], queryClient)) candidateSearch.reset(); }} disabled={!targetId || !selectedInstance || !profile || recommending}>
            {recommending ? <RefreshCw className="h-4 w-4 animate-spin" /> : <ScanSearch className="h-4 w-4" />}
            {recommending ? "Finding mods..." : "Recommend Mods"}
          </Button>
          </div>
        }
      />

      {createInstanceTarget.error && (
        <ErrorMessage error={createInstanceTarget.error} />
      )}
      {selectedTarget && <div className="flex gap-2 border-b border-[var(--color-border)]" role="group" aria-label="Discover sections">
        <Button variant="ghost" aria-pressed={activeTab === "recommendations"} className={activeTab === "recommendations" ? "rounded-none border-b-2 border-[var(--color-primary)]" : "rounded-none text-[var(--color-muted-foreground)]"} onClick={() => setActiveTab("recommendations")}>Recommendations</Button>
        <Button variant="ghost" aria-pressed={activeTab === "suggestions"} className={activeTab === "suggestions" ? "rounded-none border-b-2 border-[var(--color-primary)]" : "rounded-none text-[var(--color-muted-foreground)]"} onClick={() => setActiveTab("suggestions")}>Suggestions ({suggestions.length})</Button>
      </div>}
      <div key={activeTab} className="modly-panel-content-enter">
      {activeTab === "suggestions" && selectedTarget ? <Suspense fallback={<TableSkeleton columns={5} />}><SavedSuggestions key={selectedTarget.id} embedded actionsSlot={suggestionActions} /></Suspense> : selectedTarget && !profile && !profileLoading ? (
        <EmptyState framed icon={UserRoundPen} title="No pack profile." action={<Button variant="outline" asChild><Link to="/instances">Open Instances</Link></Button>} />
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
              truthError={truthError ? `Couldn't read your installed mods: ${String(truthError)}` : analysisCurrent === false ? "Your mods changed. Click Recommend Mods to rescan." : null}
              canSave={!!selectedTarget?.instanceId && analysisCurrent === true}
              addingProjectId={addingProjectId}
              onSave={addToSuggestions}
              onInstall={setInstalling}
              onFeedback={(recommendation, decision) => void setFeedback(recommendation.candidate.projectId, decision, recommendation)}
            />
      ) : selectedTarget && !analysis && !analysisLoading ? (
        <EmptyState framed icon={Lightbulb} title="No recommendations yet." />
      ) : targetsLoading || profileLoading || analysisLoading ? (
        <CardGridSkeleton />
      ) : instances.length === 0 ? (
        <EmptyState framed icon={FolderOpen} title="No instances." action={<Button variant="outline" asChild><Link to="/instances">Open Instances</Link></Button>} />
      ) : null}
      </div>
      {installing && selectedInstance && <RequirementReviewDialog
        title={`Install ${installing.candidate.title}`}
        confirmLabel="Install"
        instance={selectedInstance}
        updateRows={[]}
        resolve={async (io, onProgress, projectByModFileId) => resolveFixes(selectedInstance, await api.mods.truth(selectedInstance.id), [{ kind: "add", projectId: installing.candidate.projectId, slug: installing.candidate.slug, title: installing.candidate.title }], installedMods, io, onProgress, projectByModFileId)}
        onStarted={() => void setFeedback(installing.candidate.projectId, "installed", installing)}
        onClose={() => setInstalling(null)}
      />}
      {feedbackOpen && <ScoutFeedbackDialog decisions={rated} onClear={(projectId) => void setFeedback(projectId, "clear")} onClose={() => setFeedbackOpen(false)} />}
    </div>
  );
}

function ErrorMessage({ error }: { error: unknown }) {
  return <Card className="border-red-500/40"><CardContent className="flex items-center gap-2 p-4 text-sm text-red-300"><TriangleAlert className="h-4 w-4" />{error instanceof Error ? error.message : String(error)}</CardContent></Card>;
}
