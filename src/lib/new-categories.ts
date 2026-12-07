/** A mod for an existing category; source names the other instance the choice came from. */
export type CategorySuggestion = { modId: string; modName: string; categoryId: string; source: string | null };
export type NewCategoryProposal = { modId: string; modName: string; name: string; key: string; source: string | null };
export type NewCategory = { name: string; key: string; mods: NewCategoryProposal[] };

/**
 * Picks the new categories for a whole run: each needs at least two mods, and at most five are
 * kept, largest first. A mod may have several proposals, most preferred first; when its group is
 * dropped it falls back to its next one. A name the player already uses elsewhere wins over a
 * standard one in the same group.
 */
export function selectNewCategories(proposals: NewCategoryProposal[], minMods = 2, maxCategories = 5): NewCategory[] {
  const dropped = new Set<string>();
  for (;;) {
    const groups = new Map<string, NewCategory>();
    const seenMods = new Set<string>();
    for (const proposal of proposals) {
      if (dropped.has(proposal.key) || seenMods.has(proposal.modId)) continue;
      seenMods.add(proposal.modId);
      const group = groups.get(proposal.key) ?? { name: proposal.name, key: proposal.key, mods: [] };
      if (proposal.source && !group.mods.some((item) => item.source)) group.name = proposal.name;
      group.mods.push(proposal);
      groups.set(proposal.key, group);
    }
    const ranked = [...groups.values()]
      .sort((left, right) => right.mods.length - left.mods.length || left.name.localeCompare(right.name));
    // Ranked largest first, so when any group is too small or past the cap, the last one is too.
    const last = ranked[ranked.length - 1];
    if (!last || (last.mods.length >= minMods && ranked.length <= maxCategories)) return ranked;
    dropped.add(last.key);
  }
}
