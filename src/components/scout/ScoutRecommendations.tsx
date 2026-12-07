import { useMemo, useState } from "react";
import { Download, Plus, RefreshCw, Search, SearchX, ThumbsDown, ThumbsUp, X } from "lucide-react";
import { EmptyState } from "@/components/ui/empty-state";
import { CardGridSkeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { PageToolbar } from "@/components/layout/PageToolbar";
import { PlatformLinkButton } from "@/components/ui/platform-link-button";
import { assessRecommendation, type EvidenceStatus } from "@/lib/scout-evidence";
import type { Instance, PackTruth, Recommendation, ScoutAnalysis, ScoutFeedback, ScoutRecommendationDecision } from "@/lib/types";

export function ScoutRecommendations({ query, onQueryChange, onSearch, loading, canSearch, error, result, searchWarning, truth, analysis, instance, decisions, savedProjects, truthError, canSave, addingProjectId, onFeedback, onSave, onInstall }: {
  query: string;
  onQueryChange: (value: string) => void;
  onSearch: () => void;
  loading: boolean;
  canSearch: boolean;
  error: unknown;
  result: Recommendation[] | null;
  searchWarning: string | null;
  truth: PackTruth | null;
  analysis: ScoutAnalysis;
  instance: Instance | null;
  decisions: ScoutRecommendationDecision[];
  savedProjects: Set<string>;
  truthError: unknown;
  canSave: boolean;
  addingProjectId: string | null;
  onSave: (recommendation: Recommendation) => void;
  onInstall: (recommendation: Recommendation) => void;
  onFeedback: (recommendation: Recommendation, decision: ScoutFeedback | "clear") => void;
}) {
  const [page, setPage] = useState(1);
  const decisionsByProject = useMemo(() => new Map(decisions.map((item) => [item.projectId, item.decision])), [decisions]);
  const filtered = result?.filter(({ candidate }) => !savedProjects.has(candidate.slug) && !savedProjects.has(candidate.projectId) && decisionsByProject.get(candidate.projectId) !== "disliked") ?? [];
  const pageCount = Math.max(1, Math.ceil(filtered.length / 12));
  const currentPage = Math.min(page, pageCount);
  const visible = filtered.slice((currentPage - 1) * 12, currentPage * 12);
  return <div className="space-y-4">
    <PageToolbar
      search={<form className="flex min-w-[12rem] flex-1" onSubmit={(event) => { event.preventDefault(); onSearch(); }}>
        <div className="relative min-w-64 flex-1">
          <label htmlFor="scout-project-search" className="sr-only">Search Modrinth projects</label>
          <button type="submit" disabled={!canSearch || loading || query.trim().length < 2} aria-label="Search Modrinth" className="absolute inset-y-0 left-0 flex w-9 items-center justify-center text-white disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">{loading ? <RefreshCw aria-hidden="true" className="h-4 w-4 animate-spin" /> : <Search aria-hidden="true" className="h-4 w-4" />}</button>
          <Input id="scout-project-search" className="pl-9 pr-9" value={query} onChange={(event) => onQueryChange(event.target.value)} placeholder="Search by feature or pack goal" />
          {query && <button type="button" onClick={() => onQueryChange("")} aria-label="Clear search" className="absolute inset-y-0 right-0 flex w-9 items-center justify-center text-[var(--color-muted-foreground)] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"><X aria-hidden="true" className="h-4 w-4" /></button>}
        </div>
      </form>}
    />
    {error != null && <p role="alert" className="text-sm text-[var(--color-destructive)]">{String(error)}</p>}
    {searchWarning && <p role="status" className="text-sm text-[var(--color-muted-foreground)]">{searchWarning}</p>}
    {truthError != null && <p role="alert" className="text-sm text-[var(--color-destructive)]">{String(truthError)}</p>}
    {loading && !result?.length && <CardGridSkeleton />}
    {result && !(loading && !result.length) && <>
      {filtered.length === 0 ? <EmptyState framed icon={SearchX} title={result.length === 0 ? "No matches." : "No new mods."} /> : <div className="grid gap-4 lg:grid-cols-2">{visible.map((recommendation) => <RecommendationCard key={recommendation.candidate.projectId} recommendation={recommendation} truth={truth} analysis={analysis} instance={instance} canSave={canSave} adding={addingProjectId === recommendation.candidate.projectId} liked={decisionsByProject.get(recommendation.candidate.projectId) === "liked"} onSave={onSave} onInstall={onInstall} onFeedback={onFeedback} />)}</div>}
      {pageCount > 1 && <div className="flex items-center justify-center gap-3"><Button variant="outline" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}>Previous</Button><span className="text-sm">Page {currentPage} of {pageCount}</span><Button variant="outline" disabled={currentPage === pageCount} onClick={() => setPage(currentPage + 1)}>Next</Button></div>}
    </>}
  </div>;
}

function RecommendationCard({ recommendation, truth, analysis, instance, canSave, adding, liked, onSave, onInstall, onFeedback }: {
  recommendation: Recommendation; truth: PackTruth | null; analysis: ScoutAnalysis; instance: Instance | null; canSave: boolean; adding: boolean; liked: boolean;
  onSave: (recommendation: Recommendation) => void;
  onInstall: (recommendation: Recommendation) => void;
  onFeedback: (recommendation: Recommendation, decision: ScoutFeedback | "clear") => void;
}) {
  const { candidate } = recommendation;
  const assessment = truth && instance ? assessRecommendation(recommendation, truth, analysis, instance) : null;
  const matchedTopics = [...new Set([...recommendation.fit.matchingGoalTerms, ...recommendation.fit.matchingCategories])].slice(0, 4);
  const incompatible = assessment?.blocked || recommendation.availability === "none";
  const reviewItems = assessment ? [
    { label: `Minecraft ${instance?.mcVersion ?? ""}`.trim(), status: assessment.minecraft.status },
    { label: instance?.loader === "neoforge" ? "NeoForge" : instance?.loader ? instance.loader.charAt(0).toUpperCase() + instance.loader.slice(1) : "Loader", status: assessment.loader.status },
    { label: "Dependencies", status: assessment.dependencies.status },
  ].filter((item) => item.status === "needsReview" || item.status === "blocked") : [];
  return <Card className="group flex flex-col"><CardContent className="flex h-full flex-col gap-3 p-4">
    <div className="grid grid-cols-[3rem_minmax(0,1fr)_auto] items-start gap-3">
      {candidate.iconUrl ? <img src={candidate.iconUrl} alt="" className="h-12 w-12 rounded-md object-cover" /> : <div className="h-12 w-12 rounded-md bg-[var(--color-muted)]" />}
      <div className="min-w-0"><h3 className="line-clamp-2 font-semibold leading-5">{candidate.title}</h3><p className="truncate text-sm leading-5 text-[var(--color-muted-foreground)]">by {candidate.author}</p></div>
      <div className="flex flex-col items-end gap-1"><PlatformLinkButton url={candidate.projectUrl} />{incompatible ? <Badge className="whitespace-nowrap" variant="destructive">Known incompatibility</Badge> : recommendation.fit.label !== "Goal match" && <Badge variant="outline" className="pointer-events-none whitespace-nowrap border-[var(--color-primary)]/40 bg-[var(--color-primary)]/15 text-[var(--color-primary)]">{recommendation.fit.label}</Badge>}</div>
    </div>
    <p className="line-clamp-3 text-sm leading-5 text-[var(--color-muted-foreground)]">{candidate.description}</p>
    {recommendation.evidenceWarning && <p className="text-sm text-[var(--color-destructive)]">{recommendation.evidenceWarning}</p>}
    <div className="mt-auto flex items-end gap-3">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        {matchedTopics.map((topic) => <span key={topic} className="rounded-md border border-[var(--color-primary)]/50 bg-[var(--color-primary)]/15 px-2.5 py-1 text-xs font-semibold capitalize text-[var(--color-foreground)]">{topic}</span>)}
        {recommendation.fit.likedCategory && <span title={`You liked other ${recommendation.fit.likedCategory} mods`} className="flex items-center gap-1 px-1 text-xs capitalize text-[var(--color-muted-foreground)]"><ThumbsUp aria-hidden="true" className="h-3 w-3" />{recommendation.fit.likedCategory}</span>}
        {reviewItems.map((item) => <EvidenceBadge key={item.label} label={item.label} status={item.status} />)}
      </div>
      <div className="ml-auto flex shrink-0 gap-2">
        <Button size="icon" variant="ghost" className={`h-8 w-8 ${liked ? "text-[var(--color-primary)]" : "text-[var(--color-muted-foreground)]"} hover:bg-transparent hover:text-[var(--color-primary)]`} aria-label="Like" aria-pressed={liked} title="Like" onClick={() => onFeedback(recommendation, liked ? "clear" : "liked")}><ThumbsUp aria-hidden="true" className="h-4 w-4" /></Button>
        <Button size="icon" variant="ghost" className="h-8 w-8 text-[var(--color-muted-foreground)] hover:bg-transparent hover:text-[var(--color-destructive)]" aria-label="Not for me" title="Not for me" onClick={() => onFeedback(recommendation, "disliked")}><ThumbsDown aria-hidden="true" className="h-4 w-4" /></Button><Button size="sm" variant="ghost" className="border border-[var(--color-border)] bg-transparent hover:border-[var(--color-primary)] hover:bg-transparent hover:text-[var(--color-primary)]" disabled={!canSave || !truth || adding || assessment?.blocked} onClick={() => onSave(recommendation)} title={assessment?.blocked ? "No compatible release or a known incompatibility" : undefined}>{adding ? <RefreshCw aria-hidden="true" className="h-4 w-4 animate-spin" /> : <Plus aria-hidden="true" className="h-4 w-4" />}Save</Button><Button size="sm" variant="ghost" className="border border-[var(--color-border)] bg-transparent hover:border-[var(--color-primary)] hover:bg-transparent hover:text-[var(--color-primary)]" disabled={!canSave || !truth || assessment?.blocked} onClick={() => onInstall(recommendation)}><Download aria-hidden="true" className="h-4 w-4" />Install</Button></div>
    </div>
  </CardContent></Card>;
}

function EvidenceBadge({ label, status = "unknown" }: { label: string; status?: EvidenceStatus }) {
  const variant = status === "blocked" ? "destructive" : status === "compatible" ? "success" : "warning";
  return <Badge variant={variant}>{label}: {status === "needsReview" ? "Review" : status.charAt(0).toUpperCase() + status.slice(1)}</Badge>;
}
