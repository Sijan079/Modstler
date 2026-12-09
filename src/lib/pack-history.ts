import type { ChangeBackup, PackTruth } from "./types.ts";

// "What changed since it last worked": the mods of the last check with no health errors, compared
// with the pack now. Changes Modstler made itself have backups and can be undone; the rest cannot.

export interface StateMod {
  filePath: string;
  fileName: string;
  modId: string | null;
  name: string;
  version: string | null;
  hash: string | null;
  enabled: boolean;
}

export interface PackChange {
  kind: "added" | "removed" | "updated" | "enabled" | "disabled";
  name: string;
  from: string | null;
  to: string | null;
  beforePath: string | null;
  nowPath: string | null;
}

export function snapshotMods(truth: PackTruth): StateMod[] {
  return truth.mods.map((mod) => ({
    filePath: mod.filePath,
    fileName: mod.fileName,
    modId: mod.observed?.modId ?? null,
    name: mod.observed?.name || mod.fileName,
    version: mod.observed?.version ?? null,
    hash: mod.hashSha256,
    enabled: mod.enabled,
  }));
}

const keyOf = (mod: StateMod) => (mod.modId ?? mod.fileName).toLowerCase();

export function diffPackStates(before: StateMod[], now: StateMod[]): PackChange[] {
  const beforeByKey = new Map(before.map((mod) => [keyOf(mod), mod]));
  const nowByKey = new Map(now.map((mod) => [keyOf(mod), mod]));
  const changes: PackChange[] = [];
  for (const [key, current] of nowByKey) {
    const old = beforeByKey.get(key);
    if (!old) {
      changes.push({ kind: "added", name: current.name, from: null, to: current.version, beforePath: null, nowPath: current.filePath });
    } else if (old.hash === current.hash && old.enabled !== current.enabled) {
      // Toggling renames the file (.jar.disabled), so the same contents count as enabled/disabled.
      changes.push({ kind: current.enabled ? "enabled" : "disabled", name: current.name, from: null, to: null, beforePath: old.filePath, nowPath: current.filePath });
    } else if (old.hash !== current.hash || old.filePath !== current.filePath) {
      changes.push({ kind: "updated", name: current.name, from: old.version, to: current.version, beforePath: old.filePath, nowPath: current.filePath });
    }
  }
  for (const [key, old] of beforeByKey) {
    if (!nowByKey.has(key)) changes.push({ kind: "removed", name: old.name, from: old.version, to: null, beforePath: old.filePath, nowPath: null });
  }
  return changes.sort((a, b) => a.name.localeCompare(b.name));
}

/** Modstler changes made after `since` that are still in place, newest first (the order to undo them). */
export function undoableBackups(backups: ChangeBackup[], since: string): ChangeBackup[] {
  const cutoff = Date.parse(since);
  return backups
    .filter((backup) => backup.status === "applied" && Date.parse(backup.createdAt) > cutoff)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

/** Whether rolling back can undo this change: an enable/disable toggle, or a file change Modstler backed up. */
export function canUndo(change: PackChange, backups: ChangeBackup[]): boolean {
  if (change.kind === "enabled" || change.kind === "disabled") return true;
  return backups.some((backup) =>
    (change.nowPath !== null && backup.newFilePath === change.nowPath) || (change.beforePath !== null && backup.oldFilePath === change.beforePath));
}
