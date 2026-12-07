import { useEffect, useState } from "react";
import { packLabel } from "@/lib/pack-label";
import { ExternalLink, Save } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tooltip } from "@/components/ui/tooltip";
import type { PackItem, UpdatePackItemMetadataInput } from "@/lib/types";

interface PackEditDialogProps {
  item: PackItem | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: (input: UpdatePackItemMetadataInput) => Promise<void>;
  saving?: boolean;
}

export function PackEditDialog({
  item,
  open,
  onOpenChange,
  onSave,
  saving,
}: PackEditDialogProps) {
  const [displayName, setDisplayName] = useState("");
  const [author, setAuthor] = useState("");
  const [websiteUrl, setWebsiteUrl] = useState("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!item) return;
    const meta = item.metadata;
    setDisplayName(packLabel(meta?.displayName || item.fileName));
    setAuthor(meta?.author ?? "");
    setWebsiteUrl(meta?.websiteUrl ?? "");
    setNotes(meta?.notes ?? "");
    setError(null);
  }, [item]);

  if (!item) return null;

  const handleSave = async () => {
    try {
      setError(null);
      await onSave({
        itemId: item.id,
        displayName: displayName.trim() || item.fileName,
        author: author.trim(),
        websiteUrl: websiteUrl.trim() || null,
        notes: notes.trim(),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to save changes";
      setError(message);
    }
  };

  const openWebsite = () => {
    const url = websiteUrl.trim();
    if (url) {
      const fullUrl = url.startsWith("http") ? url : `https://${url}`;
      openUrl(fullUrl);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent aria-describedby={undefined} className="modly-modal-scrollbar max-h-[90vh] w-[calc(100vw-2rem)] max-w-lg min-w-0 overflow-x-hidden overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Edit Pack Info</DialogTitle>
        </DialogHeader>

        <div className="grid gap-4 py-2">
          <div className="space-y-2">
            <Label htmlFor="pack-name">Display name</Label>
            <Input
              id="pack-name"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="e.g. My Resource Pack"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="pack-author">Author</Label>
            <Input
              id="pack-author"
              value={author}
              onChange={(e) => setAuthor(e.target.value)}
              placeholder="e.g. John Doe"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="pack-website">Website URL (optional)</Label>
            <div className="relative min-w-0">
              <Input
                id="pack-website"
                className="pr-11"
                value={websiteUrl}
                onChange={(e) => setWebsiteUrl(e.target.value)}
                placeholder="e.g. example.com"
              />
              <div className="absolute inset-y-0 right-1 flex items-center">
                <Tooltip content="Open website" align="end">
                  <button type="button" className="flex h-8 w-8 items-center justify-center rounded text-white hover:text-[var(--color-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] disabled:pointer-events-none disabled:opacity-40" onClick={openWebsite} disabled={!websiteUrl.trim()} aria-label="Open website">
                    <ExternalLink aria-hidden="true" className="h-4 w-4" />
                  </button>
                </Tooltip>
              </div>
            </div>
          </div>
          <div className="space-y-2">
            <Label htmlFor="pack-notes">Notes</Label>
            <textarea
              id="pack-notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Add any notes about this pack..."
              className="flex min-h-24 w-full rounded-md border border-[var(--color-input)] bg-[var(--color-muted)] px-3 py-2 text-sm placeholder:text-[var(--color-muted-foreground)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
            />
          </div>
        </div>

        {error && (
          <div className="rounded-md bg-red-950 px-3 py-2 text-sm text-red-200">
            {error}
          </div>
        )}

        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={handleSave} disabled={saving}>
            <Save className="h-4 w-4" />
            {saving ? "Saving..." : "Save"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
