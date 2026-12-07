import { api } from "@/lib/api";
import { CATEGORY_COLORS } from "@/lib/category-color";
import { selectNewCategories, type CategorySuggestion, type NewCategoryProposal } from "@/lib/new-categories";
import type { ModFile } from "@/lib/types";

/** Mods per Gemini request: small enough that progress names the mods being sorted. */
const BATCH_SIZE = 10;

/** "Sodium, Iris, …" */
export function describeMods(names: string[]) {
  return names.length <= 2 ? names.join(", ") : `${names.slice(0, 2).join(", ")}, …`;
}

/**
 * Gives uncategorised mods a category and saves it. The player's own choice for the same mod in
 * other instances comes first. Mods not yet sent to Gemini then get Gemini's pick of an existing
 * category, or else of a new one (at least two mods each, at most five per run). A failed batch is
 * skipped and tried again next scan. Returns how many mods were categorised and the first error,
 * or null when stopped before saving.
 */
export async function autoCategorize(instanceId: string, progress: {
  onBatch: (names: string[], processed: number, total: number) => void;
  stopped: () => boolean;
}): Promise<{ categorized: number; error: string | null } | null> {
  const mods = (await api.mods.list(instanceId)).filter((mod) => mod.categories.length === 0 && !mod.toBeDeleted);
  if (mods.length === 0) return { categorized: 0, error: null };
  const [categories, history, attempted] = await Promise.all([
    api.categories.list(instanceId),
    api.categorize.fromHistory(instanceId),
    api.categorize.attempted(instanceId),
  ]);
  const tried = new Set(attempted);
  const fromExisting = new Set(history.existing.map((item) => item.modId));
  const candidates = mods.filter((mod) => !fromExisting.has(mod.id) && !tried.has(mod.id));
  if (candidates.length === 0 && history.existing.length === 0 && history.proposals.length === 0) return { categorized: 0, error: null };

  let error: string | null = null;
  let skipped = 0;
  const log = (level: string, message: string) => api.updates.log(instanceId, level, message).catch(() => {});
  const nameOf = (mod: ModFile) => mod.metadata?.name || mod.fileName;
  const inBatches = async (batchMods: ModFile[], ask: (ids: string[]) => Promise<void>) => {
    for (let start = 0; start < batchMods.length; start += BATCH_SIZE) {
      if (progress.stopped()) return false;
      const batch = batchMods.slice(start, start + BATCH_SIZE);
      progress.onBatch(batch.map(nameOf), start, batchMods.length);
      try {
        await ask(batch.map((mod) => mod.id));
      } catch (cause) {
        error ??= String(cause);
        skipped += batch.length;
        await log("warn", `Categorizing skipped ${batch.map(nameOf).join(", ")}: ${cause}`);
      }
    }
    return true;
  };

  const suggestions: CategorySuggestion[] = [];
  if (categories.length > 0 && !(await inBatches(candidates, async (ids) => { suggestions.push(...await api.categorize.suggest(instanceId, ids)); }))) return null;
  // Mods with no existing fit get a second pass, for new categories.
  const suggested = new Set(suggestions.map((item) => item.modId));
  const proposals: NewCategoryProposal[] = [];
  if (!(await inBatches(candidates.filter((mod) => !suggested.has(mod.id)), async (ids) => { proposals.push(...await api.categorize.proposeNew(instanceId, ids)); }))) return null;
  if (progress.stopped()) {
    await log("warn", "Categorizing stopped before saving");
    return null;
  }

  // The player's own names come first, so they win over Gemini's for the same mod.
  const newCategories = selectNewCategories([...history.proposals, ...proposals]);
  const intoNew = new Map(newCategories.flatMap((group) => group.mods.map((item) => [item.modId, group.name] as const)));
  const existing = [...history.existing, ...suggestions].filter((item) => !intoNew.has(item.modId));
  const assignments = [
    ...existing.map((item) => ({ modId: item.modId, categoryId: item.categoryId })),
    ...[...intoNew].map(([modId, newCategory]) => ({ modId, newCategory })),
  ];
  const created = newCategories.map((group, index) => ({ name: group.name, color: CATEGORY_COLORS[(categories.length + index) % CATEGORY_COLORS.length] }));
  const categorized = assignments.length ? await api.categorize.apply(instanceId, assignments, created) : 0;
  const fromHistory = new Set([...history.existing.map((item) => item.modId), ...newCategories.flatMap((group) => group.mods.filter((item) => item.source).map((item) => item.modId))]);
  const parts = [
    `${fromHistory.size} from other instances`,
    `${existing.filter((item) => !fromHistory.has(item.modId)).length} into existing categories`,
    `${[...intoNew.keys()].filter((modId) => !fromHistory.has(modId)).length} into new categories${created.length ? ` (${created.map((item) => item.name).join(", ")})` : ""}`,
    `${mods.length - categorized} left uncategorized`,
  ];
  if (skipped) parts.push(`${skipped} skipped after errors`);
  await log(skipped ? "warn" : "info", `Categorized ${categorized} of ${mods.length} mods: ${parts.join(", ")}`);
  return { categorized, error };
}
