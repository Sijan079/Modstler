import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, ChevronDown, ExternalLink, Save } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { ThemedSelect } from "@/components/ui/themed-select";
import { Tooltip } from "@/components/ui/tooltip";
import { categoryPillStyle } from "@/lib/category-color";
import type {
  InstanceCategory,
  ModFile,
  ModLoaderKind,
  ModSide,
  UpdateModMetadataInput,
} from "@/lib/types";
import { formatLoader } from "@/lib/utils";
import { normalizeSourceUrl } from "@/lib/mod-source-url";
import { api } from "@/lib/api";

const LOADERS: ModLoaderKind[] = [
  "fabric",
  "forge",
  "neoforge",
  "quilt",
  "unknown",
];

const SIDES: ModSide[] = ["client", "server", "both"];

interface ModEditDialogProps {
  mod: ModFile | null;
  mods: ModFile[];
  categories: InstanceCategory[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: (input: UpdateModMetadataInput) => void;
  saving?: boolean;
  /** Editing a saved suggestion: no installed file, version, side or relationships to show. */
  suggestion?: boolean;
}

export function ModEditDialog({
  mod,
  mods,
  categories,
  open,
  onOpenChange,
  onSave,
  saving,
  suggestion = false,
}: ModEditDialogProps) {
  const [name, setName] = useState("");
  const [version, setVersion] = useState("");
  const [authors, setAuthors] = useState("");
  const [websiteUrl, setWebsiteUrl] = useState("");
  const [loader, setLoader] = useState<ModLoaderKind>("unknown");
  const [side, setSide] = useState<ModSide>("unknown");
  const [selectedCategoryIds, setSelectedCategoryIds] = useState<string[]>([]);
  const [relationshipsExpanded, setRelationshipsExpanded] = useState(false);
  const { data: relationships, isError: relationshipsError } = useQuery({
    queryKey: ["mod-info-relationships", mod?.instanceId, mod?.id, mod?.filePath],
    queryFn: async () => {
      const [declared, manual] = await Promise.all([
        api.mods.truthRelationships(mod!.instanceId, mod!.filePath),
        api.mods.relationships(mod!.id),
      ]);
      return { declared, manual };
    },
    enabled: open && !!mod && !suggestion,
    staleTime: Infinity,
  });

  useEffect(() => {
    if (!mod) return;
    const meta = mod.metadata;
    setName(meta?.name ?? mod.fileName.replace(/\.jar$/i, ""));
    setVersion(meta?.version === "?" ? "" : meta?.version ?? "");
    setAuthors(meta?.authors?.join(", ") ?? "");
    setWebsiteUrl(mod.sourceUrl ?? meta?.modrinthUrl ?? "");
    setLoader((meta?.loader as ModLoaderKind) ?? "unknown");
    setSide(meta?.side ?? "unknown");
    setSelectedCategoryIds(mod.categories.map((category) => category.id));
    setRelationshipsExpanded(false);
  }, [mod]);

  if (!mod) return null;

  const toggleCategory = (categoryId: string) => {
    setSelectedCategoryIds((prev) =>
      prev.includes(categoryId)
        ? prev.filter((id) => id !== categoryId)
        : [...prev, categoryId]
    );
  };

  const handleSave = () => {
    const url = normalizeSourceUrl(websiteUrl);
    onSave({
      modId: mod.id,
      name: name.trim() || "Unknown Mod",
      version: version.trim() || "?",
      authors: authors
        .split(",")
        .map((author) => author.trim())
        .filter(Boolean),
      // The Website field may hold the jar's own homepage; that must not erase a known Modrinth link.
      modrinthUrl: url.includes("modrinth.com") ? url : mod.metadata?.modrinthUrl ?? null,
      sourceUrl: url || null,
      loader,
      side,
      modIdField: mod.metadata?.modId ?? null,
      categoryIds: selectedCategoryIds,
      relatedMods: (mod.relatedMods ?? []).filter((relatedMod) => relatedMod.targetModId),
    });
  };

  const openWebsite = () => {
    const url = normalizeSourceUrl(websiteUrl);
    if (url) {
      openUrl(url);
    }
  };

  const nameForPath = (path: string) => mods.find((item) => item.filePath === path)?.metadata?.name ?? path.split(/[\\/]/).pop() ?? path;
  const relatedNames = relationships ? [...new Set([
    ...relationships.declared.outgoing.filter((edge) => edge.targetFilePath).map((edge) => nameForPath(edge.targetFilePath!)),
    ...relationships.declared.incoming.map((edge) => nameForPath(edge.sourceFilePath)),
    ...relationships.manual.outgoing.map((edge) => edge.targetModName),
    ...relationships.manual.incoming.map((edge) => edge.sourceModName),
  ])].sort((a, b) => a.localeCompare(b)) : [];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="modly-modal-scrollbar max-h-[90vh] w-[calc(100vw-2rem)] max-w-lg min-w-0 overflow-x-hidden overflow-y-auto" {...(suggestion && { "aria-describedby": undefined })}>
        <DialogHeader className="min-w-0">
          <DialogTitle>{suggestion ? "Edit suggestion" : "Edit Mod Info"}</DialogTitle>
          {!suggestion && <DialogDescription className="truncate">
            {mod.fileName}
            {mod.metadata?.customized && (
              <span className="ml-2 text-amber-400">- customized</span>
            )}
          </DialogDescription>}
        </DialogHeader>

        <div className="grid min-w-0 gap-4 py-2">
          <div className="min-w-0 space-y-2">
            <Label htmlFor="mod-name">Display name</Label>
            <Input
              id="mod-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Sodium"
            />
          </div>
          <div className={`grid min-w-0 grid-cols-1 gap-4 ${suggestion ? "" : "sm:grid-cols-2"}`}>
            {!suggestion && <div className="min-w-0 space-y-2">
              <Label htmlFor="mod-version">Version</Label>
              <Input
                id="mod-version"
                value={version}
                onChange={(e) => setVersion(e.target.value)}
                placeholder="e.g. 0.5.11"
              />
            </div>}
            <div className="min-w-0 space-y-2">
              <Label htmlFor="mod-loader">Loader</Label>
              <ThemedSelect
                id="mod-loader"
                className="w-full"
                value={loader}
                onValueChange={(value) => setLoader(value as ModLoaderKind)}
                options={LOADERS.map((value) => ({ value, label: formatLoader(value) }))}
              />
            </div>
            {!suggestion && <div className="min-w-0 space-y-2">
              <Label htmlFor="mod-side">Side</Label>
              <ThemedSelect
                id="mod-side"
                className="w-full"
                value={side}
                onValueChange={(value) => setSide(value as ModSide)}
                placeholder="Client-side, Server-side, etc."
                mutedPlaceholder
                options={SIDES.map((value) => ({
                  value,
                  label: value === "client" ? "Client" : value === "server" ? "Server" : "Both",
                }))}
              />
            </div>}
          </div>
          <div className="min-w-0 space-y-2">
            <Label htmlFor="mod-authors">Authors (comma-separated)</Label>
            <Input
              id="mod-authors"
              value={authors}
              onChange={(e) => setAuthors(e.target.value)}
            />
          </div>
          <div className="min-w-0 space-y-2">
            <Label htmlFor="mod-website">Website URL (optional)</Label>
            <div className="relative min-w-0">
              <Input
                id="mod-website"
                className="pr-11"
                value={websiteUrl}
                onChange={(e) => setWebsiteUrl(e.target.value)}
                placeholder="https://modrinth.com/mod/... or https://curseforge.com/..."
              />
              <div className="absolute inset-y-0 right-1 flex items-center">
                <Tooltip content="Open website" align="end">
                  <button type="button" className="flex h-8 w-8 items-center justify-center rounded text-white hover:text-[var(--color-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] disabled:pointer-events-none" onClick={openWebsite} disabled={!normalizeSourceUrl(websiteUrl)} aria-label="Open website">
                    <ExternalLink aria-hidden="true" className="h-4 w-4" />
                  </button>
                </Tooltip>
              </div>
            </div>
          </div>
          <div className="min-w-0 space-y-2">
            <Label>Categories</Label>
            {categories.length === 0 ? (
              <p className="text-xs text-[var(--color-muted-foreground)]">
                No categories.
              </p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {categories.map((category) => {
                  const selected = selectedCategoryIds.includes(category.id);
                  return (
                    <button
                      key={category.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => toggleCategory(category.id)}
                      className="max-w-full rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--color-card)]"
                    >
                      <Badge
                        variant="secondary"
                        className={`max-w-full break-words ${selected ? "gap-1 ring-2 ring-white/70 ring-offset-2 ring-offset-[var(--color-card)]" : ""}`}
                        style={categoryPillStyle(category)}
                      >
                        {selected && <Check aria-hidden="true" className="h-3 w-3" />}
                        {category.name}
                      </Badge>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          {(relatedNames.length > 0 || relationshipsError) && <div className="min-w-0 border-t border-[var(--color-border)] pt-3">
            <button type="button" className="flex min-h-9 w-full items-center justify-between gap-2 text-left text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]" aria-expanded={relationshipsExpanded} onClick={() => setRelationshipsExpanded((expanded) => !expanded)}>
              Relationships
              <ChevronDown aria-hidden="true" className={`h-4 w-4 shrink-0 text-[var(--color-muted-foreground)] transition-transform motion-reduce:transition-none ${relationshipsExpanded ? "rotate-180" : ""}`} />
            </button>
            {relationshipsExpanded && (
              <div className="pt-2">
                {relationshipsError ? <p role="alert" className="text-sm text-[var(--color-destructive)]">Could not load relationships.</p> : (
                  <ul className="list-disc space-y-1 pl-5 text-sm">
                    {relatedNames.map((name) => <li key={name} className="break-words">{name}</li>)}
                  </ul>
                )}
              </div>
            )}
          </div>}
        </div>

        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={handleSave} disabled={saving}>
            <Save className="h-4 w-4" />
            Save
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
