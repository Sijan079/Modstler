import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { ScoutRecommendationDecision } from "@/lib/types";

/** Liked and disliked recommendations, so the player can take any of them back. */
export function ScoutFeedbackDialog({ decisions, onClear, onClose }: {
  decisions: ScoutRecommendationDecision[];
  onClear: (projectId: string) => void;
  onClose: () => void;
}) {
  const groups = [
    { title: "Liked", items: decisions.filter((item) => item.decision === "liked" || item.decision === "installed") },
    { title: "Not for me", items: decisions.filter((item) => item.decision === "disliked") },
  ].filter((group) => group.items.length > 0);
  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent className="max-h-[80vh] max-w-md overflow-y-auto" aria-describedby={undefined}>
      <DialogHeader><DialogTitle>Feedback</DialogTitle></DialogHeader>
      {groups.map((group) => <section key={group.title} className="space-y-1">
        <h3 className="text-sm font-semibold text-[var(--color-muted-foreground)]">{group.title}</h3>
        {group.items.map((item) => <div key={item.projectId} className="flex items-center gap-2 py-1">
          <span className="min-w-0 flex-1 truncate text-sm">{item.title || item.projectId}</span>
          {item.decision === "installed" && <span className="text-xs text-[var(--color-muted-foreground)]">Installed</span>}
          <Button size="icon" variant="ghost" className="h-7 w-7" aria-label={`Remove ${item.title || item.projectId}`} onClick={() => onClear(item.projectId)}><X aria-hidden="true" className="h-4 w-4" /></Button>
        </div>)}
      </section>)}
    </DialogContent>
  </Dialog>;
}
