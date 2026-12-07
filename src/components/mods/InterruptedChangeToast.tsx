import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Loader2, RotateCcw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useInstances } from "@/hooks/useInstances";
import { api } from "@/lib/api";
import type { ChangeBackup } from "@/lib/types";

type Interrupted = { backup: ChangeBackup; instanceName: string };

// On launch, find mod changes left "pending" (the app closed or lost power mid-apply) and offer a
// one-click restore. Checked once per launch; nothing can be applying yet at that point.
export function InterruptedChangeToast() {
  const queryClient = useQueryClient();
  const { data: instances } = useInstances();
  const checked = useRef(false);
  const [items, setItems] = useState<Interrupted[]>([]);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!instances || checked.current) return;
    checked.current = true;
    void Promise.all(
      instances.map(async (instance) => {
        const backups = await api.changes.backups(instance.id).catch(() => []);
        return backups
          .filter((backup) => backup.status === "pending")
          .map((backup) => ({ backup, instanceName: instance.name }));
      })
    ).then((found) => setItems(found.flat()));
  }, [instances]);

  if (items.length === 0) return null;

  const restore = async ({ backup }: Interrupted) => {
    setRestoringId(backup.id);
    setError(null);
    try {
      const result = await api.changes.restore(backup.instanceId, backup.id);
      if (!result.verified) throw new Error("Restore could not be verified.");
      setItems((current) => current.filter((item) => item.backup.id !== backup.id));
      setError(result.warnings.join(" ") || null);
      await queryClient.invalidateQueries();
    } catch (restoreError) {
      setError(restoreError instanceof Error ? restoreError.message : String(restoreError));
    } finally {
      setRestoringId(null);
    }
  };

  return (
    <div role="alert" className="pointer-events-auto w-[min(24rem,calc(100vw-2rem))] rounded-lg border border-[var(--color-border)] bg-[var(--color-card)] p-4 text-[var(--color-foreground)] shadow-xl">
      <div className="flex items-start gap-3">
        <AlertTriangle aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-warning)]" />
        <div className="min-w-0 flex-1">
          <p className="font-semibold">{items.length === 1 ? "Mod change interrupted" : `${items.length} mod changes interrupted`}</p>
          <p className="text-sm text-[var(--color-muted-foreground)]">Restore puts the previous file back.</p>
        </div>
        <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" disabled={restoringId !== null} onClick={() => setItems([])} aria-label="Dismiss interrupted change notice">
          <X aria-hidden="true" className="h-4 w-4" />
        </Button>
      </div>
      <ul className="mt-3 space-y-2">
        {items.map((item) => {
          const name = item.backup.oldMod?.metadata?.name ?? item.backup.oldMod?.fileName ?? item.backup.newMod?.fileName ?? "Unknown mod";
          return (
            <li key={item.backup.id} className="flex items-center gap-3">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{name}</p>
                <p className="truncate text-xs text-[var(--color-muted-foreground)]">{item.instanceName}</p>
              </div>
              <Button size="sm" variant="outline" disabled={restoringId !== null} onClick={() => void restore(item)}>
                {restoringId === item.backup.id ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : <RotateCcw aria-hidden="true" className="h-4 w-4" />}
                Restore
              </Button>
            </li>
          );
        })}
      </ul>
      {error && <p className="mt-2 break-words text-sm text-[var(--color-destructive)]">{error}</p>}
    </div>
  );
}
