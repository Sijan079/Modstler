import { useMemo, useState } from "react";
import { Check, ChevronDown, Info, Plus, Tag, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ThemedSelect } from "@/components/ui/themed-select";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Tooltip } from "@/components/ui/tooltip";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CATEGORY_COLORS, categoryColor, categoryPillStyle } from "@/lib/category-color";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  useCategories,
  useCreateCategory,
  useDeleteCategory,
  useUpdateCategoryColor,
} from "@/hooks/useCategories";
import { useMods } from "@/hooks/useMods";
import type { InstanceCategory } from "@/lib/types";

interface CategoryManagerProps {
  instanceId: string | null;
  onCategoryDeleted?: (categoryId: string) => void;
}

export function CategoryManager({
  instanceId,
  onCategoryDeleted,
}: CategoryManagerProps) {
  const { data: categories = [] } = useCategories(instanceId);
  const { data: mods = [] } = useMods(instanceId);
  const createMutation = useCreateCategory();
  const deleteMutation = useDeleteCategory();
  const updateColorMutation = useUpdateCategoryColor();
  const [newName, setNewName] = useState("");
  const [newColor, setNewColor] = useState<string | null>(null);
  const [colorTarget, setColorTarget] = useState<InstanceCategory | "new" | null>(null);
  const [colorDraft, setColorDraft] = useState("");
  const [expanded, setExpanded] = useState(true);
  const [pendingDeleteCategory, setPendingDeleteCategory] = useState<InstanceCategory | null>(null);
  const [deleteMode, setDeleteMode] = useState<"clear" | "recategorize">("clear");
  const [replacementCategoryId, setReplacementCategoryId] = useState("");

  const affectedModCount = useMemo(() => {
    if (!pendingDeleteCategory) return 0;
    return mods.filter((mod) =>
      mod.categories.some((category) => category.id === pendingDeleteCategory.id)
    ).length;
  }, [mods, pendingDeleteCategory]);

  const replacementOptions = useMemo(() => {
    if (!pendingDeleteCategory) return [];
    return categories.filter((category) => category.id !== pendingDeleteCategory.id);
  }, [categories, pendingDeleteCategory]);
  const canRecategorize = replacementOptions.length > 0;
  const selectedNewColor = newColor ?? CATEGORY_COLORS[categories.length % CATEGORY_COLORS.length];
  const validColorDraft = /^#[0-9a-f]{6}$/i.test(colorDraft);

  const openColorDialog = (category: InstanceCategory | "new") => {
    setColorTarget(category);
    setColorDraft(category === "new" ? selectedNewColor : categoryColor(category));
  };

  const saveColor = () => {
    if (!colorTarget || !validColorDraft) return;
    if (colorTarget === "new") {
      setNewColor(colorDraft);
      setColorTarget(null);
      return;
    }
    updateColorMutation.mutate(
      { categoryId: colorTarget.id, color: colorDraft },
      { onSuccess: () => setColorTarget(null) }
    );
  };

  const handleAdd = () => {
    if (!instanceId || !newName.trim()) return;
    createMutation.mutate(
      { instanceId, name: newName.trim(), color: selectedNewColor },
      { onSuccess: () => { setNewName(""); setNewColor(null); } }
    );
  };

  const openDeleteDialog = (category: InstanceCategory) => {
    setPendingDeleteCategory(category);
    setDeleteMode("clear");
    setReplacementCategoryId("");
  };

  const closeDeleteDialog = () => {
    setPendingDeleteCategory(null);
    setDeleteMode("clear");
    setReplacementCategoryId("");
  };

  const handleDelete = () => {
    if (!pendingDeleteCategory) return;
    const deletedCategoryId = pendingDeleteCategory.id;
    deleteMutation.mutate(
      {
        categoryId: deletedCategoryId,
        mode: deleteMode === "recategorize" && canRecategorize ? "recategorize" : "clear",
        replacementCategoryId:
          deleteMode === "recategorize" && canRecategorize
            ? replacementCategoryId || null
            : null,
      },
      {
        onSuccess: () => {
          onCategoryDeleted?.(deletedCategoryId);
          closeDeleteDialog();
        },
      }
    );
  };

  if (!instanceId) {
    return (
      <Card>
        <CardContent className="py-6 text-sm text-[var(--color-muted-foreground)]">
          Select an instance to manage categories.
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader className={`transition-[padding] duration-200 motion-reduce:transition-none ${expanded ? "pb-3" : "border-b-0 p-4"}`}>
        <div className="flex w-full items-start gap-2">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            <CardTitle className="text-base">
              <button type="button" className="flex min-h-8 items-center gap-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]" aria-expanded={expanded} onClick={() => setExpanded((current) => !current)}>
                {(expanded || categories.length > 0) && <Tag aria-hidden="true" className="h-4 w-4 shrink-0" />}
                <span>Instance Categories</span>
              </button>
            </CardTitle>
            <Tooltip content="Tags are unique per instance. Assign them when editing a mod.">
              <button type="button" aria-label="Tags are unique per instance. Assign them when editing a mod." className="rounded text-[var(--color-muted-foreground)] hover:text-[var(--color-foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"><Info aria-hidden="true" className="h-4 w-4" /></button>
            </Tooltip>
            {!expanded && categories.map((category) => <button key={category.id} type="button" aria-label={`Change color for ${category.name}`} onClick={() => openColorDialog(category)} className="rounded-full border px-2.5 py-0.5 text-xs font-semibold leading-5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]" style={categoryPillStyle(category)}>{category.name}</button>)}
          </div>
          <button type="button" aria-label={expanded ? "Collapse instance categories" : "Expand instance categories"} aria-expanded={expanded} className="flex h-8 shrink-0 items-center rounded text-[var(--color-muted-foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]" onClick={() => setExpanded((current) => !current)}><ChevronDown aria-hidden="true" className={`h-4 w-4 transition-transform motion-reduce:transition-none ${expanded ? "rotate-180" : ""}`} /></button>
        </div>
      </CardHeader>
      <div className={`grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none ${expanded ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`} aria-hidden={!expanded} inert={!expanded}>
        <div className="min-h-0 overflow-hidden">
      <CardContent className="space-y-3">
        <div className="flex gap-2">
          <Input
            placeholder="New category (e.g. Performance)"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleAdd()}
          />
          <button type="button" onClick={() => openColorDialog("new")} aria-label="Choose color for new category" className="h-9 w-9 shrink-0 rounded-md border border-[var(--color-border)] p-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"><span className="block h-full w-full rounded-sm" style={{ backgroundColor: selectedNewColor }} /></button>
          <Button
            size="icon"
            onClick={handleAdd}
            disabled={!newName.trim() || createMutation.isPending}
          >
            <Plus className="h-4 w-4" />
          </Button>
        </div>
        {categories.length === 0 ? (
          <p className="text-xs text-[var(--color-muted-foreground)]">
            No categories yet.
          </p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {categories.map((cat) => (
              <Badge
                key={cat.id}
                variant="secondary"
                className="gap-0 p-0"
                style={categoryPillStyle(cat)}
              >
                <button type="button" onClick={() => openColorDialog(cat)} aria-label={`Change color for ${cat.name}`} className="rounded-l-full px-2.5 py-0.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">{cat.name}</button>
                <button
                  type="button"
                  className="rounded-r-full px-1.5 py-0.5 hover:bg-black/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"
                  onClick={() => openDeleteDialog(cat)}
                  aria-label={`Remove ${cat.name}`}
                >
                  <X className="h-3 w-3" />
                </button>
              </Badge>
            ))}
          </div>
        )}
      </CardContent>
        </div>
      </div>
      <Dialog open={colorTarget !== null} onOpenChange={(open) => !open && setColorTarget(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{colorTarget === "new" ? "New category color" : `Color for ${colorTarget?.name ?? "category"}`}</DialogTitle>
            <DialogDescription className="sr-only">Choose a preset or custom color, then save it.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="flex flex-wrap gap-2" aria-label="Suggested colors">
              {CATEGORY_COLORS.map((color) => (
                <button key={color} type="button" aria-label={`Select ${color}`} aria-pressed={colorDraft.toLowerCase() === color} onClick={() => setColorDraft(color)} className="flex h-9 w-9 items-center justify-center rounded-full border-2 border-white/20 text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]" style={{ backgroundColor: color }}>
                  {colorDraft.toLowerCase() === color && <Check aria-hidden="true" className="h-4 w-4 drop-shadow" />}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-3">
              <label className="relative h-10 w-10 shrink-0 cursor-pointer overflow-hidden rounded-md border border-[var(--color-border)] focus-within:ring-2 focus-within:ring-[var(--color-ring)]" aria-label="Choose custom color">
                <span className="block h-full w-full" style={{ backgroundColor: validColorDraft ? colorDraft : "#ffffff" }} />
                <input type="color" value={validColorDraft ? colorDraft : "#ffffff"} onChange={(event) => setColorDraft(event.target.value)} aria-label="Choose custom color" className="absolute inset-0 h-full w-full cursor-pointer opacity-0" />
              </label>
              <div className="flex-1">
                <label htmlFor="category-color-hex" className="mb-1 block text-xs text-[var(--color-muted-foreground)]">Hex color</label>
                <Input id="category-color-hex" value={colorDraft} onChange={(event) => setColorDraft(event.target.value)} maxLength={7} spellCheck={false} aria-invalid={!validColorDraft} />
              </div>
            </div>
            {validColorDraft && <div className="flex justify-center"><span className="rounded-full border px-2.5 py-0.5 text-xs font-semibold" style={categoryPillStyle({ id: "preview", instanceId: "", name: "", color: colorDraft })}>{colorTarget === "new" ? newName.trim() || "Category" : colorTarget?.name}</span></div>}
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setColorTarget(null)}>Cancel</Button>
            <Button onClick={saveColor} disabled={!validColorDraft || updateColorMutation.isPending}>Save color</Button>
          </div>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={pendingDeleteCategory !== null}
        title="Delete category"
        description={
          affectedModCount > 0
            ? `"${pendingDeleteCategory?.name ?? ""}" is assigned to ${affectedModCount} mod${affectedModCount === 1 ? "" : "s"}. Choose whether to leave those mods blank or move them to another category in bulk.`
            : `Delete "${pendingDeleteCategory?.name ?? ""}"?`
        }
        confirmLabel={affectedModCount > 0 ? "Delete Category" : "Delete"}
        confirmDisabled={
          deleteMutation.isPending ||
          (affectedModCount > 0 &&
            canRecategorize &&
            deleteMode === "recategorize" &&
            !replacementCategoryId)
        }
        onConfirm={handleDelete}
        onOpenChange={(open) => !open && closeDeleteDialog()}
      >
        {affectedModCount > 0 && (
          <div className="space-y-4">
            <label className="flex gap-3 rounded-md border border-[var(--color-border)] p-3 text-sm">
              <input
                type="radio"
                name="delete-category-mode"
                className="mt-0.5"
                checked={deleteMode === "clear"}
                onChange={() => setDeleteMode("clear")}
              />
              <div>
                <p className="font-medium">Leave affected mods blank</p>
                <p className="text-xs text-[var(--color-muted-foreground)]">
                  Remove this category and leave the affected mods uncategorized.
                </p>
              </div>
            </label>
            {canRecategorize ? (
              <label className="flex gap-3 rounded-md border border-[var(--color-border)] p-3 text-sm">
                <input
                  type="radio"
                  name="delete-category-mode"
                  className="mt-0.5"
                  checked={deleteMode === "recategorize"}
                  onChange={() => setDeleteMode("recategorize")}
                />
                <div className="flex-1 space-y-2">
                  <p className="font-medium">Recategorize affected mods</p>
                  <p className="text-xs text-[var(--color-muted-foreground)]">
                    Move every affected mod to one replacement category before deleting this one.
                  </p>
                  <ThemedSelect
                    className="w-full"
                    value={replacementCategoryId}
                    onValueChange={setReplacementCategoryId}
                    disabled={deleteMode !== "recategorize"}
                    options={[{ value: "", label: "Select replacement category" }, ...replacementOptions.map((category) => ({ value: category.id, label: category.name }))]}
                  />
                </div>
              </label>
            ) : (
              <div className="rounded-md border border-[var(--color-border)] bg-[var(--color-muted)]/40 p-3 text-sm text-[var(--color-muted-foreground)]">
                This is the only category, so affected mods can only be left blank.
              </div>
            )}
          </div>
        )}
      </ConfirmDialog>
    </Card>
  );
}
