import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Check, ChevronDown, Copy, Filter, FolderOpen, Heart, HeartCrack, HeartPulse, RefreshCw, SearchX, Wrench } from "lucide-react";
import { EmptyState } from "@/components/ui/empty-state";
import { ListSkeleton } from "@/components/ui/skeleton";
import { PageShell } from "@/components/layout/PageShell";
import { PageSearchBar } from "@/components/layout/PageSearchBar";
import { PageToolbar } from "@/components/layout/PageToolbar";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ThemedSelect } from "@/components/ui/themed-select";
import { Tooltip } from "@/components/ui/tooltip";
import { useInstances } from "@/hooks/useInstances";
import { useMods } from "@/hooks/useMods";
import { LastWorkingState } from "@/components/health/LastWorkingState";
import { ChangePlanDialog, RequirementReviewDialog } from "@/components/mods/ChangePlanDialog";
import { resolveFixes, type FixSeed } from "@/lib/update-requirements";
import type { ChangeRequest } from "@/lib/types";
import { useModUpdateJob } from "@/store/mod-update-job";
import { useSessionPageState } from "@/hooks/useSessionPageState";
import { api } from "@/lib/api";
import type { HealthCategory, HealthFinding, HealthFix, HealthSeverity } from "@/lib/pack-health";
import { useAppStore } from "@/store/app";
import { startPackHealthJob, usePackHealthJob } from "@/store/pack-health-job";

const categories: HealthCategory[] = ["Crashes", "Compatibility", "Dependencies", "Integrity", "Updates", "Metadata"];
type SeverityFilter = "all" | HealthSeverity;

export function PackHealthPage() {
  const queryClient = useQueryClient();
  const healthJobRunning = usePackHealthJob((job) => job.status === "running");
  const healthJobInstanceId = usePackHealthJob((job) => job.instanceId);
  const [searchParams, setSearchParams] = useSearchParams();
  const [search, setSearch] = useSessionPageState("packHealth.search", "");
  const [severity, setSeverity] = useSessionPageState<SeverityFilter>("packHealth.severity", "all");
  const { data: instances = [] } = useInstances();
  const { selectedInstanceId, setSelectedInstance } = useAppStore();
  const instance = instances.find((item) => item.id === selectedInstanceId) ?? instances[0];
  const [sessionCategory, setSessionCategory] = useSessionPageState<HealthCategory | "All">("packHealth.category", "All");
  const selectedCategory = searchParams.get("category");
  const category: HealthCategory | "All" = categories.find((item) => item === selectedCategory) ?? sessionCategory;
  useEffect(() => {
    const linkedCategory = categories.find((item) => item === selectedCategory);
    if (linkedCategory) setSessionCategory(linkedCategory);
  }, [selectedCategory, setSessionCategory]);
  const setCategory = (next: HealthCategory | "All") => {
    setSessionCategory(next);
    setSearchParams((params) => {
      if (next === "All") params.delete("category"); else params.set("category", next);
      return params;
    });
  };
  const { data: savedCheck, error, isPending } = useQuery({
    queryKey: ["pack-health-saved", instance?.id],
    enabled: !!instance,
    queryFn: () => api.mods.healthLatest(instance!.id),
  });
  const health = savedCheck?.result;
  const errorCount = savedCheck?.result.findings.filter((finding) => finding.severity === "error").length ?? 0;
  const navigate = useNavigate();
  const { data: mods = [] } = useMods(instance?.id ?? null);
  const { data: updateCheck = null } = useQuery({ queryKey: ["updates-latest", instance?.id], enabled: !!instance, queryFn: () => api.updates.latest(instance!.id) });
  const [fixReview, setFixReview] = useState<{ title: string; seeds: FixSeed[] } | null>(null);
  const [removeRequests, setRemoveRequests] = useState<ChangeRequest[]>([]);
  const [fixError, setFixError] = useState<string | null>(null);
  const refreshHealth = () => { if (instance) startPackHealthJob(instance, queryClient); };
  // Re-check health once a fix (run by the update job) finishes for this instance.
  const updateJobStatus = useModUpdateJob((job) => job.status);
  const updateJobInstanceId = useModUpdateJob((job) => job.instanceId);
  const previousJobStatus = useRef(updateJobStatus);
  useEffect(() => {
    if (previousJobStatus.current === "running" && updateJobStatus !== "running" && updateJobInstanceId === instance?.id) refreshHealth();
    previousJobStatus.current = updateJobStatus;
  }, [updateJobStatus]);
  const seedOf = (fix: HealthFix | undefined): FixSeed | null =>
    fix?.kind === "requirement" ? { kind: "requirement", key: fix.key, dependentPath: fix.dependentPath } : fix?.kind === "replace" ? { kind: "replace", filePath: fix.filePath } : null;
  const fixableSeeds = useMemo(() => (health?.findings ?? []).map((finding) => seedOf(finding.fix)).filter((seed): seed is FixSeed => !!seed), [health]);
  const applyFix = async (finding: HealthFinding) => {
    const fix = finding.fix;
    if (!fix || !instance) return;
    setFixError(null);
    const seed = seedOf(fix);
    if (seed) return setFixReview({ title: `Fix: ${finding.title}`, seeds: [seed] });
    if (fix.kind === "openUpdates") return navigate("/updates");
    if (fix.kind === "openLogs") return navigate("/logs");
    const modFor = (path: string) => mods.find((mod) => mod.filePath === path);
    if (fix.kind === "enable" || fix.kind === "disable") {
      const mod = modFor(fix.filePath);
      if (!mod) return setFixError("That mod is no longer installed. Refresh Health.");
      try {
        await api.mods.toggle(instance.id, mod.id, fix.kind === "enable");
        await queryClient.invalidateQueries({ queryKey: ["mods", instance.id] });
        refreshHealth();
      } catch (cause) {
        setFixError(String(cause));
      }
      return;
    }
    if (fix.kind !== "remove") return;
    const targets = fix.filePaths.map(modFor);
    if (targets.some((mod) => !mod)) return setFixError("Some of those files are no longer installed. Refresh Health.");
    setRemoveRequests(targets.map((mod) => ({ kind: "remove", instanceId: instance.id, targetModId: mod!.id })));
  };
  const visible = useMemo(() => {
    const term = search.trim().toLocaleLowerCase();
    return (health?.findings ?? [])
      .filter((finding) => (category === "All" || finding.category === category) && (severity === "all" || finding.severity === severity) && (!term || `${finding.title} ${finding.detail} ${finding.remediation}`.toLocaleLowerCase().includes(term)))
      .sort((a, b) => ({ error: 0, warning: 1, info: 2 })[a.severity] - ({ error: 0, warning: 1, info: 2 })[b.severity] || a.title.localeCompare(b.title));
  }, [health, category, severity, search]);
  return <div className="space-y-5">
    <PageShell
      title={<span className="flex flex-wrap items-center gap-3">
        <ThemedSelect appearance="heading" value={instance?.id ?? ""} options={instances.map((item) => ({ value: item.id, label: item.name }))} onValueChange={setSelectedInstance} aria-label="Select instance" disabled={instances.length === 0} placeholder="Select instance" />
        {savedCheck && <Tooltip content={`${errorCount ? "Errors found" : "Healthy"}\nLast checked: ${formatHealthCheckedAt(savedCheck.checkedAt)}`}><span tabIndex={0} aria-label={`Pack Health: ${errorCount ? `${errorCount} errors` : "Healthy"}, last checked ${formatHealthCheckedAt(savedCheck.checkedAt)}`} className={`inline-flex items-center rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] ${errorCount ? "text-red-400" : "text-emerald-400"}`}>{errorCount ? <HeartCrack aria-hidden="true" className="h-5 w-5" /> : <Heart aria-hidden="true" className="h-5 w-5" />}</span></Tooltip>}
      </span>}
      controls={<div className="flex items-center gap-2">{fixableSeeds.length > 0 && <Button disabled={healthJobRunning} onClick={() => setFixReview({ title: "Fix all", seeds: fixableSeeds })}><Wrench aria-hidden="true" className="h-4 w-4" />Fix all ({fixableSeeds.length})</Button>}<Tooltip content="Refresh health from installed JARs and the last saved update check"><Button onClick={() => { if (instance) startPackHealthJob(instance, queryClient); }} disabled={!instance || healthJobRunning}><RefreshCw aria-hidden="true" className="h-4 w-4" />Refresh Health</Button></Tooltip></div>}
    />
    {instance && health?.findings.some((finding) => finding.severity === "error") && <LastWorkingState instance={instance} checkedAt={savedCheck?.checkedAt ?? ""} onRolledBack={refreshHealth} />}
    <PageToolbar search={<div className="flex min-h-11 min-w-[12rem] max-w-lg flex-1 items-center gap-2"><PageSearchBar value={search} onChange={setSearch} placeholder="Search findings..." clearable /><HealthFilters category={category} setCategory={setCategory} severity={severity} setSeverity={setSeverity} findings={health?.findings ?? []} disabled={!instance} /></div>} />
    {health && health.findings.length > 0 && <SeverityCounts findings={health.findings} severity={severity} setSeverity={setSeverity} />}
    {!instance ? <EmptyState framed icon={FolderOpen} title="No instances." action={<Button variant="outline" asChild><Link to="/instances">Open Instances</Link></Button>} /> :
      error ? <Card><CardContent className="pt-6 text-sm" role="alert">Could not load the last health check: {String(error)}</CardContent></Card> :
      !health ? (isPending || (healthJobRunning && healthJobInstanceId === instance.id) ? <ListSkeleton /> :
        <EmptyState framed icon={HeartPulse} title="Not checked yet." action={<Button variant="outline" onClick={() => startPackHealthJob(instance, queryClient)} disabled={healthJobRunning}>Refresh Health</Button>} />) : <>
        {visible.length === 0 ? (health.findings.length === 0
          ? <EmptyState framed icon={Heart} title="No issues found." className="[&_svg]:text-emerald-400" />
          : <EmptyState framed icon={SearchX} title="No matches." action={<Button variant="outline" onClick={() => { setSearch(""); setSeverity("all"); setCategory("All"); }}>Clear filters</Button>} />) :
          <Card><CardContent className="divide-y divide-[var(--color-border)] p-0">{visible.map((finding) => <FindingRow key={finding.id} finding={finding} onFix={() => void applyFix(finding)} />)}</CardContent></Card>}
      </>}
    {fixError && <p role="alert" className="text-sm text-[var(--color-destructive)]">{fixError}</p>}
    {fixReview && instance && <RequirementReviewDialog
      title={fixReview.title}
      confirmLabel="Apply"
      instance={instance}
      updateRows={updateCheck?.rows ?? []}
      resolve={async (io, onProgress, projectByModFileId) => resolveFixes(instance, await api.mods.truth(instance.id), fixReview.seeds, mods, io, onProgress, projectByModFileId)}
      onClose={() => setFixReview(null)}
    />}
    {removeRequests.length > 0 && <ChangePlanDialog requests={removeRequests} instance={instance ?? null} mods={mods} onClose={() => setRemoveRequests([])} onApplied={() => { void queryClient.invalidateQueries(); refreshHealth(); }} />}
  </div>;
}

function HealthFilters({ category, setCategory, severity, setSeverity, findings, disabled }: { category: HealthCategory | "All"; setCategory: (value: HealthCategory | "All") => void; severity: SeverityFilter; setSeverity: (value: SeverityFilter) => void; findings: HealthFinding[]; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const [openSection, setOpenSection] = useState<string | null>(null);
  const toggleSection = (section: string) => setOpenSection((current) => current === section ? null : section);
  return <DropdownMenu.Root modal={false} onOpenChange={(next) => { setOpen(next); if (!next) setOpenSection(null); }}>
    <DropdownMenu.Trigger asChild><Button variant={open || category !== "All" || severity !== "all" ? "default" : "ghost"} size="icon" disabled={disabled} aria-label="Filter health findings"><Filter aria-hidden="true" className="h-4 w-4" /></Button></DropdownMenu.Trigger>
    <DropdownMenu.Portal><DropdownMenu.Content align="end" sideOffset={6} className="modly-dropdown-motion z-50 max-h-72 w-[min(18rem,calc(100vw-2rem))] overflow-y-auto rounded-md border border-[var(--color-border)] bg-[var(--color-card)] p-2 shadow-xl shadow-black/35 outline-none">
      <HealthFilterSection label="Category" value={category} options={[["All", "All categories"], ...categories.map((item) => [item, item] as const)]} expanded={openSection === "category"} onToggle={() => toggleSection("category")} onChange={(value) => setCategory(value as HealthCategory | "All")} />
      <HealthFilterSection label="Severity" value={severity} options={[["all", "All severities", findings.length], ["error", "Error", findings.filter((finding) => finding.severity === "error").length], ["warning", "Warning", findings.filter((finding) => finding.severity === "warning").length], ["info", "Info", findings.filter((finding) => finding.severity === "info").length]]} expanded={openSection === "severity"} onToggle={() => toggleSection("severity")} onChange={(value) => setSeverity(value as SeverityFilter)} />
    </DropdownMenu.Content></DropdownMenu.Portal>
  </DropdownMenu.Root>;
}

function HealthFilterSection({ label, value, options, expanded, onToggle, onChange }: { label: string; value: string; options: readonly (readonly [string, string, number?])[]; expanded: boolean; onToggle: () => void; onChange: (value: string) => void }) {
  const selected = options.find(([option]) => option === value)?.[1];
  return <div className="border-b border-[var(--color-border)] py-1 last:border-b-0">
    <DropdownMenu.Item aria-expanded={expanded} onSelect={(event) => { event.preventDefault(); onToggle(); }} className="group flex min-h-10 cursor-pointer items-center gap-2 rounded px-2 text-sm text-[var(--color-foreground)] outline-none data-[highlighted]:text-[var(--color-primary)]">
      <span className="font-medium">{label}</span>
      <span className="ml-auto truncate text-xs text-[var(--color-muted-foreground)] group-data-[highlighted]:text-[var(--color-primary)]">{selected}</span>
      <ChevronDown aria-hidden="true" className={`h-4 w-4 shrink-0 transition-transform motion-reduce:transition-none ${expanded ? "rotate-180" : ""}`} />
    </DropdownMenu.Item>
    <div className={`grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none ${expanded ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`} aria-hidden={!expanded} inert={!expanded}>
      <div className="min-h-0 overflow-hidden"><DropdownMenu.RadioGroup value={value} onValueChange={onChange} className="pb-1 pl-2">
        {options.map(([option, text, count]) => <HealthFilterItem key={option} value={option} label={text} count={count} />)}
      </DropdownMenu.RadioGroup></div>
    </div>
  </div>;
}

function HealthFilterItem({ value, label, count }: { value: string; label: string; count?: number }) {
  const severity = value === "error" || value === "warning" || value === "info" ? value : null;
  return <DropdownMenu.RadioItem value={value} onSelect={(event) => event.preventDefault()} className="relative flex min-h-9 cursor-pointer select-none items-center rounded px-8 pr-2 text-sm text-[var(--color-foreground)] outline-none data-[highlighted]:text-[var(--color-primary)] data-[state=checked]:text-[var(--color-primary)]">{severity ? <SeverityPill severity={severity} /> : label}<DropdownMenu.ItemIndicator className="absolute left-2.5 text-[var(--color-primary)]"><Check aria-hidden="true" className="h-4 w-4" /></DropdownMenu.ItemIndicator>{count !== undefined && <span className="ml-auto pl-3 text-xs tabular-nums text-[var(--color-muted-foreground)]">{count}</span>}</DropdownMenu.RadioItem>;
}

const severityCountStyles: Record<HealthSeverity, { label: string; dot: string }> = {
  error: { label: "Error", dot: "bg-red-400" },
  warning: { label: "Warning", dot: "bg-[var(--color-warning)]" },
  info: { label: "Info", dot: "bg-sky-400" },
};

/** Counts per severity; clicking one shows only that severity, clicking it again shows all. */
function SeverityCounts({ findings, severity, setSeverity }: { findings: HealthFinding[]; severity: SeverityFilter; setSeverity: (value: SeverityFilter) => void }) {
  return <div role="group" aria-label="Filter by severity" className="flex flex-wrap items-center gap-2">
    {(["error", "warning", "info"] as const).map((level) => {
      const count = findings.filter((finding) => finding.severity === level).length;
      const active = severity === level;
      const { label, dot } = severityCountStyles[level];
      return <button key={level} type="button" aria-pressed={active} disabled={count === 0} onClick={() => setSeverity(active ? "all" : level)}
        className={`inline-flex h-9 items-center gap-2 rounded-md border px-3 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] disabled:cursor-default disabled:opacity-50 ${active ? "border-[var(--color-primary)] text-[var(--color-primary)]" : "border-[var(--color-border)] text-[var(--color-foreground)] enabled:hover:border-[var(--color-primary)] enabled:hover:text-[var(--color-primary)]"}`}>
        <span aria-hidden="true" className={`h-2 w-2 rounded-full ${dot}`} />
        <span className="tabular-nums font-semibold">{count}</span>
        <span>{count === 1 || level === "info" ? label : `${label}s`}</span>
      </button>;
    })}
  </div>;
}

function SeverityPill({ severity }: { severity: HealthSeverity }) {
  return <Badge variant={severity === "error" ? "destructive" : severity === "warning" ? "warning" : "secondary"} className={`w-20 shrink-0 justify-center capitalize ${severity === "info" ? "bg-sky-900/50 text-sky-400" : ""}`}>{severity}</Badge>;
}

function formatHealthCheckedAt(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const today = new Date();
  if (date.getFullYear() === today.getFullYear() && date.getMonth() === today.getMonth() && date.getDate() === today.getDate()) {
    return new Intl.DateTimeFormat(undefined, { timeStyle: "short" }).format(date);
  }
  return `${date.getFullYear()}/${String(date.getMonth() + 1).padStart(2, "0")}/${String(date.getDate()).padStart(2, "0")}`;
}

const fixLabels: Record<HealthFix["kind"], string> = { requirement: "Fix", replace: "Find build", enable: "Enable", disable: "Disable", remove: "Remove", openUpdates: "Open Updates", openLogs: "Open Logs" };

function FindingRow({ finding, onFix }: { finding: HealthFinding; onFix: () => void }) {
  const [expanded, setExpanded] = useState(false);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "error">("idle");
  const detailsId = useId();
  const copyFinding = async () => {
    const summary = [
      `${finding.severity.toUpperCase()}: ${finding.title}`,
      `Category: ${finding.category}`,
      `Problem: ${finding.detail}`,
      ...(finding.evidence.length ? [`Evidence:\n${finding.evidence.map((item) => `- ${item}`).join("\n")}`] : []),
      `Suggested action: ${finding.remediation}`,
    ].join("\n\n");
    try {
      await navigator.clipboard.writeText(summary);
      setCopyState("copied");
    } catch {
      setCopyState("error");
    }
  };
  return <div className={`group px-4 py-3 ${expanded ? "bg-[var(--color-muted)]/30" : ""}`}>
    <div className="flex items-center gap-3"><button type="button" aria-expanded={expanded} aria-controls={detailsId} onClick={() => { setExpanded((current) => !current); setCopyState("idle"); }} className="flex w-full items-center gap-3 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
      <SeverityPill severity={finding.severity} />
      <span className="min-w-0 flex-1"><strong className="block text-sm">{finding.title}</strong><span className="mt-1 block text-sm text-[var(--color-muted-foreground)]">{finding.remediation}</span></span>
      <span className="hidden self-center text-xs text-[var(--color-muted-foreground)] sm:inline">{finding.category}</span>
      <ChevronDown aria-hidden="true" className={`h-4 w-4 shrink-0 text-[var(--color-muted-foreground)] opacity-0 transition-[transform,opacity] duration-200 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100 motion-reduce:transition-none ${expanded ? "rotate-0" : "-rotate-90"}`} />
    </button>
    {finding.fix && <Button type="button" variant="ghost" size="sm" className="shrink-0 border border-[var(--color-border)] bg-transparent hover:border-[var(--color-primary)] hover:bg-transparent hover:text-[var(--color-primary)]" onClick={onFix}>
      {finding.fix.kind === "requirement" ? (finding.code === "missingDependency" ? "Install" : "Fix") : fixLabels[finding.fix.kind]}
    </Button>}</div>
    <div id={detailsId} className={`grid transition-[grid-template-rows] duration-[250ms] ease-out motion-reduce:transition-none ${expanded ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`} aria-hidden={!expanded} inert={!expanded}>
      <div className="min-h-0 overflow-hidden"><div className="space-y-3 pb-1 pl-7 pt-3 text-sm">
        <p>{finding.detail}</p>
        <div><strong className="text-xs">Evidence</strong><ul className="mt-1 list-disc space-y-1 break-all pl-5 text-[var(--color-muted-foreground)]">{finding.evidence.map((item, index) => <li key={index}>{item}</li>)}</ul></div>
        <div className="flex justify-end"><Button type="button" variant="ghost" size="sm" className="bg-transparent text-[var(--color-muted-foreground)] hover:bg-transparent hover:text-[var(--color-primary)]" onClick={() => void copyFinding()} aria-label="Copy finding summary">{copyState === "copied" ? <Check aria-hidden="true" className="h-4 w-4" /> : <Copy aria-hidden="true" className="h-4 w-4" />}<span aria-live="polite">{copyState === "copied" ? "Copied" : copyState === "error" ? "Copy failed" : "Copy"}</span></Button></div>
      </div></div>
    </div>
  </div>;
}
