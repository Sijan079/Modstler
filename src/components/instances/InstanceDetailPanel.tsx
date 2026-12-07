import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Copy, Download, FolderOpen, Pencil, RefreshCw, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { Legend, Panel, SegmentBar, Stat, scaleSegments } from "@/components/layout/Panel";
import { InstancePackProfile } from "@/components/instances/InstancePackProfile";
import { api } from "@/lib/api";
import { startModScanJob, useModScanJob } from "@/store/mod-scan-job";
import { useModChangeJobLock } from "@/store/mod-change-job-lock";
import type { Instance } from "@/lib/types";

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

export function InstanceDetailPanel({ instance, fileJobRunning, onEdit, onExport, onDuplicate, onDelete, onClose, className }: {
  instance: Instance;
  fileJobRunning: boolean;
  onEdit: () => void;
  onExport: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onClose: () => void;
  className?: string;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [tab, setTab] = useState<"overview" | "profile">("overview");
  const scanRunning = useModScanJob((job) => job.status === "running");
  const changeJob = useModChangeJobLock((job) => job.activeJob);
  const { data: health = null } = useQuery({
    queryKey: ["pack-health-saved", instance.id],
    queryFn: () => api.mods.healthLatest(instance.id),
  });
  const findings = health?.result.findings ?? [];
  const errors = findings.filter((finding) => finding.severity === "error").length;
  const warnings = findings.filter((finding) => finding.severity === "warning").length;
  const notes = findings.length - errors - warnings;
  // Animate the panel's height when the tab content changes size, matching the Dashboard dropdowns.
  const contentRef = useRef<HTMLDivElement>(null);
  const [contentHeight, setContentHeight] = useState<number | null>(null);
  useEffect(() => {
    const element = contentRef.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setContentHeight(element.offsetHeight));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <Panel className={className}>
      <div className="-mx-6 flex items-center border-b border-[var(--color-border)] px-3">
        <div role="tablist" aria-label={`${instance.name} details`} className="flex">
          {(["overview", "profile"] as const).map((id) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={`instance-tab-${id}`}
              aria-selected={tab === id}
              aria-controls={`instance-tabpanel-${id}`}
              onClick={() => setTab(id)}
              className={`-mb-px h-16 border-b-2 px-3 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-ring)] ${tab === id ? "border-[var(--color-primary)] text-[var(--color-foreground)]" : "border-transparent text-[var(--color-muted-foreground)] hover:text-[var(--color-foreground)]"}`}
            >
              {id === "overview" ? "Overview" : "Profile"}
            </button>
          ))}
        </div>
        <div className="ml-auto">
          <Tooltip content="Close panel">
            <Button variant="ghost" size="icon" className="h-8 w-8" onClick={onClose} aria-label="Close panel">
              <X aria-hidden="true" className="h-4 w-4" />
            </Button>
          </Tooltip>
        </div>
      </div>
      <div
        style={contentHeight === null ? undefined : { height: contentHeight }}
        className="overflow-hidden transition-[height] duration-200 ease-out motion-reduce:transition-none"
      >
        <div ref={contentRef}>
          {tab === "profile" ? (
            <div key={`profile-${instance.id}`} role="tabpanel" id="instance-tabpanel-profile" aria-labelledby="instance-tab-profile" className="modly-panel-content-enter">
              <InstancePackProfile instance={instance} />
            </div>
          ) : (
            <div key={`overview-${instance.id}`} role="tabpanel" id="instance-tabpanel-overview" aria-labelledby="instance-tab-overview" className="modly-panel-content-enter">
              <div className="flex gap-8 py-6">
                <Stat label="Mods" value={instance.modCount} />
                <Stat label="Enabled" value={instance.enabledModCount} />
              </div>
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => navigate("/mods")}>Open mods</Button>
                <Button variant="outline" disabled={scanRunning || !!changeJob} onClick={() => startModScanJob(instance.id, queryClient)}>
                  <RefreshCw className={`h-4 w-4 ${scanRunning ? "animate-spin" : ""}`} />
                  Scan pack
                </Button>
              </div>
              <p className="mt-6 text-sm text-[var(--color-muted-foreground)]">Pack health</p>
              <div className="mt-2">
                <SegmentBar height={16} segments={scaleSegments([["error", errors], ["warning", warnings], ["note", notes]])} label={health ? `${errors} errors, ${warnings} warnings` : "Not checked"} />
              </div>
              <div className="mt-3 pb-6 text-sm">
                {health ? <Legend items={[["error", plural(errors, "Error")], ["warning", plural(warnings, "Warning")]]} /> : <span className="text-[var(--color-muted-foreground)]">Not checked</span>}
              </div>
              <div className="flex gap-1 border-t border-[var(--color-border)] py-3">
                <Tooltip content="Open folder"><Button size="icon" variant="ghost" onClick={() => api.files.openInExplorer(instance.gameDir)} aria-label={`Open ${instance.name} folder`}><FolderOpen className="h-4 w-4" /></Button></Tooltip>
                <Tooltip content="Export ZIP"><Button size="icon" variant="ghost" onClick={onExport} aria-label={`Export ${instance.name} as ZIP`}><Download className="h-4 w-4" /></Button></Tooltip>
                <Tooltip content="Edit instance"><Button size="icon" variant="ghost" onClick={onEdit} aria-label={`Edit ${instance.name}`}><Pencil className="h-4 w-4" /></Button></Tooltip>
                <Tooltip content="Duplicate instance"><Button size="icon" variant="ghost" disabled={fileJobRunning} onClick={onDuplicate} aria-label={`Duplicate ${instance.name}`}><Copy className="h-4 w-4" /></Button></Tooltip>
                <div className="ml-auto"><Tooltip content="Delete instance"><Button size="icon" variant="ghost" disabled={fileJobRunning} onClick={onDelete} aria-label={`Delete ${instance.name}`}><Trash2 className="h-4 w-4 text-[var(--color-destructive)]" /></Button></Tooltip></div>
              </div>
            </div>
          )}
        </div>
      </div>
    </Panel>
  );
}
