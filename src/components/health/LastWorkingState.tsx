import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, History, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api } from "@/lib/api";
import { canUndo, diffPackStates, snapshotMods, undoableBackups, type PackChange } from "@/lib/pack-history";
import type { Instance } from "@/lib/types";
import { acquireModChangeJob, releaseModChangeJob, useModChangeJobLock } from "@/store/mod-change-job-lock";

const changeText: Record<PackChange["kind"], (change: PackChange) => string> = {
  added: (change) => `Added${change.to ? ` ${change.to}` : ""}`,
  removed: (change) => `Removed${change.from ? ` ${change.from}` : ""}`,
  updated: (change) => `${change.from ?? "?"} → ${change.to ?? "?"}`,
  enabled: () => "Enabled",
  disabled: () => "Disabled",
};

/** Shown while the pack has errors: what changed since the last check without errors, and a way back. */
export function LastWorkingState({ instance, checkedAt, onRolledBack }: { instance: Instance; checkedAt: string; onRolledBack: () => void }) {
  const queryClient = useQueryClient();
  const activeJob = useModChangeJobLock((lock) => lock.activeJob);
  const [expanded, setExpanded] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { data: healthy = null } = useQuery({ queryKey: ["healthy-state", instance.id], queryFn: () => api.mods.healthyState(instance.id) });
  const { data: truth = null } = useQuery({ queryKey: ["last-working-truth", instance.id, checkedAt], enabled: !!healthy, queryFn: () => api.mods.truth(instance.id) });
  const { data: backups = [] } = useQuery({ queryKey: ["last-working-backups", instance.id, checkedAt], enabled: !!healthy, queryFn: () => api.changes.backups(instance.id) });

  const changes = useMemo(() => (healthy && truth ? diffPackStates(healthy.mods, snapshotMods(truth)) : []), [healthy, truth]);
  const undo = useMemo(() => (healthy ? undoableBackups(backups, healthy.savedAt) : []), [backups, healthy]);
  const undoable = changes.filter((change) => canUndo(change, undo));
  const outside = changes.length - undoable.length;
  if (!healthy || changes.length === 0) return null;

  const rollBack = async () => {
    // Hold the mod-change lock so no queued update, scan or health check runs halfway through.
    if (!acquireModChangeJob("single", "Rolling back", instance.id)) {
      setError("Another mod change is running. Try again when it finishes.");
      return;
    }
    setRunning(true);
    setError(null);
    let undone = 0;
    try {
      for (const backup of undo) {
        const restored = await api.changes.restore(instance.id, backup.id);
        if (!restored.verified) throw new Error(`Could not verify the undo of ${backup.newMod?.fileName ?? backup.oldMod?.fileName ?? "a change"}.`);
        undone += 1;
      }
      const mods = await api.mods.list(instance.id);
      for (const change of changes.filter((item) => item.kind === "enabled" || item.kind === "disabled")) {
        const mod = mods.find((item) => item.filePath === change.nowPath);
        if (mod) await api.mods.toggle(instance.id, mod.id, change.kind === "disabled");
      }
      setConfirming(false);
      await queryClient.invalidateQueries();
      onRolledBack();
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause);
      setError(undone > 0 ? `${reason} ${undone} of ${undo.length} changes were already undone, so the pack is only partly rolled back.` : reason);
      await queryClient.invalidateQueries();
    } finally {
      releaseModChangeJob("single");
      setRunning(false);
    }
  };

  const savedAt = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(healthy.savedAt));
  return <Card>
    <CardContent className="p-0">
      <div className="flex flex-wrap items-center gap-3 px-4 py-3">
        <History aria-hidden="true" className="h-5 w-5 shrink-0 text-[var(--color-primary)]" />
        <button type="button" aria-expanded={expanded} onClick={() => setExpanded((open) => !open)} className="flex min-w-0 flex-1 items-center gap-2 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
          <span className="min-w-0">
            <strong className="block text-sm">{changes.length} {changes.length === 1 ? "change" : "changes"} since the last check with no errors</strong>
            <span className="block text-xs text-[var(--color-muted-foreground)]">{savedAt}</span>
          </span>
          <ChevronDown aria-hidden="true" className={`ml-auto h-4 w-4 shrink-0 text-[var(--color-muted-foreground)] transition-transform duration-200 motion-reduce:transition-none ${expanded ? "" : "-rotate-90"}`} />
        </button>
        <Button variant="ghost" size="sm" className="shrink-0 border border-[var(--color-border)] bg-transparent hover:border-[var(--color-primary)] hover:bg-transparent hover:text-[var(--color-primary)]" disabled={undoable.length === 0 || !!activeJob} onClick={() => setConfirming(true)}>Roll back</Button>
      </div>
      <div className={`grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none ${expanded ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`} aria-hidden={!expanded} inert={!expanded}>
        <div className="min-h-0 overflow-hidden">
          <ul className="divide-y divide-[var(--color-border)] border-t border-[var(--color-border)] text-sm">
            {changes.map((change) => <li key={`${change.kind}:${change.name}`} className="flex items-center gap-3 px-4 py-2">
              <span className="min-w-0 flex-1 truncate font-medium">{change.name}</span>
              <span className="shrink-0 text-xs text-[var(--color-muted-foreground)]">{changeText[change.kind](change)}</span>
              <span className={`w-28 shrink-0 text-right text-xs ${canUndo(change, undo) ? "text-[var(--color-primary)]" : "text-[var(--color-muted-foreground)]"}`}>{canUndo(change, undo) ? "Can undo" : "Outside Modstler"}</span>
            </li>)}
          </ul>
        </div>
      </div>
    </CardContent>
    <Dialog open={confirming} onOpenChange={(open) => { if (!running) setConfirming(open); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Roll back {undoable.length} {undoable.length === 1 ? "change" : "changes"}?</DialogTitle>
          <DialogDescription>Puts these mods back the way they were at the last check with no errors ({savedAt}).</DialogDescription>
        </DialogHeader>
        {outside > 0 && <p className="text-sm text-[var(--color-muted-foreground)]">{outside} {outside === 1 ? "change was" : "changes were"} made outside Modstler and will stay as {outside === 1 ? "it is" : "they are"}.</p>}
        {error && <p role="alert" className="text-sm text-[var(--color-destructive)]">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="outline" disabled={running} onClick={() => setConfirming(false)}>Cancel</Button>
          <Button disabled={running} onClick={() => void rollBack()}>{running && <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />}Roll back</Button>
        </div>
      </DialogContent>
    </Dialog>
  </Card>;
}
