import { useEffect, useId, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { useSearchParams } from "react-router-dom";
import { Check, ChevronDown, Copy, Filter, Heart, HeartCrack, RefreshCw } from "lucide-react";
import { PageShell } from "@/components/layout/PageShell";
import { PageSearchBar } from "@/components/layout/PageSearchBar";
import { PageToolbar } from "@/components/layout/PageToolbar";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ThemedSelect } from "@/components/ui/themed-select";
import { Tooltip } from "@/components/ui/tooltip";
import { useInstances } from "@/hooks/useInstances";
import { useSessionPageState } from "@/hooks/useSessionPageState";
import { api } from "@/lib/api";
import type { HealthCategory, HealthFinding, HealthSeverity } from "@/lib/pack-health";
import { useAppStore } from "@/store/app";
import { startPackHealthJob, usePackHealthJob } from "@/store/pack-health-job";

const categories: HealthCategory[] = ["Compatibility", "Dependencies", "Integrity", "Updates", "Metadata"];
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
      controls={<Tooltip content="Refresh health from installed JARs and the last saved update check"><Button variant="ghost" className="bg-transparent hover:bg-transparent hover:text-[var(--color-primary)]" onClick={() => { if (instance) startPackHealthJob(instance, queryClient); }} disabled={!instance || healthJobRunning}><RefreshCw aria-hidden="true" className="h-4 w-4" />Refresh Health</Button></Tooltip>}
    />
    <PageToolbar search={<div className="flex min-h-11 min-w-[12rem] max-w-lg flex-1 items-center gap-2"><PageSearchBar value={search} onChange={setSearch} placeholder="Search findings..." clearable /><HealthFilters category={category} setCategory={setCategory} severity={severity} setSeverity={setSeverity} findings={health?.findings ?? []} disabled={!instance} /></div>} />
    {!instance ? <Card><CardContent className="pt-6 text-sm">Add an instance to inspect its pack health.</CardContent></Card> :
      error ? <Card><CardContent className="pt-6 text-sm" role="alert">Could not load the last health check: {String(error)}</CardContent></Card> :
      !health ? <Card><CardContent className="pt-6 text-sm text-[var(--color-muted-foreground)]" role="status">{isPending ? "Loading last health check..." : healthJobRunning && healthJobInstanceId === instance.id ? "Checking pack health..." : "Refresh Health to check this instance."}</CardContent></Card> : <>
        {visible.length === 0 ? <Card><CardContent className="pt-6 text-sm text-[var(--color-muted-foreground)]">{health.findings.length === 0 ? "No findings from the available evidence." : "No findings match these filters."}</CardContent></Card> :
          <Card><CardContent className="divide-y divide-[var(--color-border)] p-0">{visible.map((finding) => <FindingRow key={finding.id} finding={finding} />)}</CardContent></Card>}
      </>}
  </div>;
}

function HealthFilters({ category, setCategory, severity, setSeverity, findings, disabled }: { category: HealthCategory | "All"; setCategory: (value: HealthCategory | "All") => void; severity: SeverityFilter; setSeverity: (value: SeverityFilter) => void; findings: HealthFinding[]; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const [openSection, setOpenSection] = useState<string | null>(null);
  const toggleSection = (section: string) => setOpenSection((current) => current === section ? null : section);
  return <DropdownMenu.Root modal={false} onOpenChange={(next) => { setOpen(next); if (!next) setOpenSection(null); }}>
    <DropdownMenu.Trigger asChild><Button variant={open || category !== "All" || severity !== "all" ? "default" : "ghost"} size="icon" disabled={disabled} aria-label="Filter health findings"><Filter aria-hidden="true" className="h-4 w-4" /></Button></DropdownMenu.Trigger>
    <DropdownMenu.Portal><DropdownMenu.Content align="end" sideOffset={6} className="modly-dropdown-motion z-50 max-h-72 w-[min(18rem,calc(100vw-2rem))] overflow-y-auto rounded-md border border-[var(--color-border)] bg-[var(--color-card)] p-2 ring-1 ring-white/25 shadow-[0_0_14px_rgba(255,255,255,0.18)] outline-none">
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

function FindingRow({ finding }: { finding: HealthFinding }) {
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
    <button type="button" aria-expanded={expanded} aria-controls={detailsId} onClick={() => { setExpanded((current) => !current); setCopyState("idle"); }} className="flex w-full items-center gap-3 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
      <SeverityPill severity={finding.severity} />
      <span className="min-w-0 flex-1"><strong className="block text-sm">{finding.title}</strong><span className="mt-1 block text-sm text-[var(--color-muted-foreground)]">{finding.remediation}</span></span>
      <span className="hidden self-center text-xs text-[var(--color-muted-foreground)] sm:inline">{finding.category}</span>
      <ChevronDown aria-hidden="true" className={`h-4 w-4 shrink-0 text-[var(--color-muted-foreground)] opacity-0 transition-[transform,opacity] duration-200 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100 motion-reduce:transition-none ${expanded ? "rotate-0" : "-rotate-90"}`} />
    </button>
    <div id={detailsId} className={`grid transition-[grid-template-rows] duration-[250ms] ease-out motion-reduce:transition-none ${expanded ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`} aria-hidden={!expanded} inert={!expanded}>
      <div className="min-h-0 overflow-hidden"><div className="space-y-3 pb-1 pl-7 pt-3 text-sm">
        <p>{finding.detail}</p>
        <div><strong className="text-xs">Evidence</strong><ul className="mt-1 list-disc space-y-1 break-all pl-5 text-[var(--color-muted-foreground)]">{finding.evidence.map((item, index) => <li key={index}>{item}</li>)}</ul></div>
        <div className="flex justify-end"><Button type="button" variant="ghost" size="sm" className="bg-transparent text-[var(--color-muted-foreground)] hover:bg-transparent hover:text-[var(--color-primary)]" onClick={() => void copyFinding()} aria-label="Copy finding summary">{copyState === "copied" ? <Check aria-hidden="true" className="h-4 w-4" /> : <Copy aria-hidden="true" className="h-4 w-4" />}<span aria-live="polite">{copyState === "copied" ? "Copied" : copyState === "error" ? "Copy failed" : "Copy"}</span></Button></div>
      </div></div>
    </div>
  </div>;
}
