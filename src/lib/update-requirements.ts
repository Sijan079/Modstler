import { proposedTruth } from "./change-plan.ts";
import { analyzePackHealth, requirementKey, satisfiesVersion, type HealthFinding } from "./pack-health.ts";
import type { ChangePlan, ChangeRequest, Instance, ModFile, PackTruth, RequirementVersionOption, RequirementVersions, UpdateRow } from "./types.ts";

// Plans a batch of mod updates so it installs as a working set: when an update needs a mod that is
// missing (Liteminer needs Konfig) or a different version of an installed mod (Reese's Sodium
// Options pins one Sodium version), the matching download is added; when an update breaks another
// installed mod's pin (Sodium Extra pins the old Sodium), that mod's update is added. Items that
// depend on each other share a group, which the update job installs all-or-nothing.

export interface PlannedUpdate {
  key: string;
  request: ChangeRequest;
  plan: ChangePlan;
  name: string;
  fromVersion: string | null;
  toVersion: string | null;
  versionType: string;
  reason: string | null;
  isNew: boolean;
  group: number;
}

export interface UpdateResolution {
  items: PlannedUpdate[];
  /** Groups that cannot be made to work, with the reason. Their items must not be installed. */
  blocked: Map<number, string>;
}

export interface Candidate {
  url: string;
  sha256: string | null;
  fileName: string;
  versionId: string | null;
  versionType: string;
}

export interface RequirementIo {
  /** Downloads the candidate and previews it as `request`; returns the plan (already discarded on the server). */
  prepare(request: Omit<ChangeRequest, "sourcePath" | "downloadUrl">, candidate: Candidate, label: string): Promise<{ request: ChangeRequest; plan: ChangePlan }>;
  /** Drops a downloaded candidate that was not used. */
  release(request: ChangeRequest): Promise<void>;
  findVersions(modId: string, projectId: string | null, dependentVersionId: string | null): Promise<RequirementVersions | null>;
}

interface Unmet {
  key: string;
  sourcePath: string;
  dependentModId: string;
  targetModId: string;
  range: string | null;
  missing: boolean;
}

const MAX_ROUNDS = 6;
const MAX_CANDIDATES = 6;

export function versionTypeFromLabel(label: string | null | undefined): string {
  const value = (label ?? "").toLowerCase();
  if (["alpha", "snapshot"].some((marker) => value.includes(marker))) return "alpha";
  if (["beta", "-pre", "-rc", ".rc"].some((marker) => value.includes(marker))) return "beta";
  return "release";
}

export function combinedTruth(base: PackTruth, plans: ChangePlan[]): PackTruth {
  return plans.reduce((truth, plan) => proposedTruth({ ...plan, truth }), base);
}

/** Required dependencies that are missing or whose installed version falls outside the declared range. */
export function unmetRequirements(truth: PackTruth): Unmet[] {
  const byPath = new Map(truth.mods.map((mod) => [mod.filePath, mod]));
  const unmet: Unmet[] = [];
  for (const edge of truth.relationships) {
    if (edge.kind !== "required") continue;
    const source = byPath.get(edge.sourceFilePath);
    if (!source?.enabled) continue;
    // A client- or server-only dependency may legitimately be absent, but a pinned version of one
    // that is installed still has to match.
    const sideScoped = edge.side === "client" || edge.side === "server";
    const dependentModId = source.observed?.modId ?? source.fileName;
    const base = { sourcePath: edge.sourceFilePath, dependentModId, targetModId: edge.targetModId, range: edge.versionRange };
    const key = requirementKey(dependentModId, edge.targetModId);
    if (edge.resolution === "missing") {
      if (!sideScoped) unmet.push({ ...base, key, missing: true });
      continue;
    }
    const target = edge.targetFilePath ? byPath.get(edge.targetFilePath) : undefined;
    const actual = target?.observed?.version;
    if (!target || !edge.versionRange || !actual || target.observed?.modId?.toLowerCase() !== edge.targetModId.toLowerCase()) continue;
    if (satisfiesVersion(actual, edge.versionRange) === false) unmet.push({ ...base, key, missing: false });
  }
  return unmet;
}

function projectIdOf(mod: ModFile | undefined): string | null {
  const url = mod?.metadata?.modrinthUrl ?? mod?.sourceUrl ?? "";
  return url.match(/modrinth\.com\/(?:mod|project)\/([^/?#]+)/i)?.[1] ?? null;
}

function channelRank(versionType: string) {
  return versionType === "release" ? 0 : versionType === "beta" ? 1 : 2;
}

function toCandidate(option: RequirementVersionOption): Candidate {
  return { url: option.downloadUrl, sha256: option.expectedSha256, fileName: option.fileName, versionId: option.versionId, versionType: option.versionType };
}

export function resolveUpdates(
  instance: Pick<Instance, "id" | "loader" | "mcVersion">,
  rows: UpdateRow[],
  mods: ModFile[],
  io: RequirementIo,
  onProgress: (label: string) => void = () => {},
  /** Modrinth project per installed mod ID, from the update check; covers mods with no saved link. */
  projectByModFileId: Map<string, string> = new Map(),
): Promise<UpdateResolution> {
  return resolveChanges({ instance, rows, mods, io, onProgress, projectByModFileId });
}

/** A Pack Health problem to fix: a requirement to meet, or a mod to swap for a compatible build. */
export type FixSeed =
  | { kind: "requirement"; key: string; dependentPath: string }
  | { kind: "replace"; filePath: string }
  /** Install a new Modrinth project (Discover), or a saved suggestion at the version the user picked. */
  | { kind: "add"; projectId: string | null; slug: string; title: string; versionId?: string; suggestionId?: string };

/** Plans fixes for Pack Health findings, with the same requirement closure as updates. */
export function resolveFixes(
  instance: Pick<Instance, "id" | "loader" | "mcVersion">,
  truth: PackTruth,
  seeds: FixSeed[],
  mods: ModFile[],
  io: RequirementIo,
  onProgress: (label: string) => void = () => {},
  projectByModFileId: Map<string, string> = new Map(),
): Promise<UpdateResolution> {
  return resolveChanges({ instance, rows: [], seeds, baseTruth: truth, mods, io, onProgress, projectByModFileId });
}

async function resolveChanges({
  instance, rows, seeds = [], baseTruth, mods, io, onProgress, projectByModFileId,
}: {
  instance: Pick<Instance, "id" | "loader" | "mcVersion">;
  rows: UpdateRow[];
  seeds?: FixSeed[];
  baseTruth?: PackTruth;
  mods: ModFile[];
  io: RequirementIo;
  onProgress: (label: string) => void;
  projectByModFileId: Map<string, string>;
}): Promise<UpdateResolution> {
  const instanceId = instance.id;
  const items: PlannedUpdate[] = [];
  const blocked = new Map<number, string>();
  const modByPath = new Map(mods.map((mod) => [mod.filePath, mod]));
  const projectOf = (mod: ModFile | undefined) => (mod && projectByModFileId.get(mod.id)) ?? projectIdOf(mod);
  const modName = (mod: ModFile | undefined, fallback: string) => mod?.metadata?.name?.trim() || mod?.fileName || fallback;

  for (const [index, row] of rows.entries()) {
    if (!row.latestFile) continue;
    onProgress(row.fileName);
    const mod = mods.find((item) => item.id === row.itemId);
    try {
      const prepared = await io.prepare(
        { kind: "update", instanceId, targetModId: row.itemId, fileName: row.latestFile.fileName, expectedSha256: row.latestFile.sha256, versionId: row.latestVersionId },
        { url: row.latestFile.url, sha256: row.latestFile.sha256, fileName: row.latestFile.fileName, versionId: row.latestVersionId, versionType: versionTypeFromLabel(row.latestVersion) },
        row.fileName,
      );
      items.push({ key: row.itemId, ...prepared, name: modName(mod, row.fileName), fromVersion: row.currentVersion, toVersion: prepared.plan.candidate?.version ?? row.latestVersion, versionType: versionTypeFromLabel(row.latestVersion), reason: null, isNew: false, group: index });
    } catch (error) {
      blocked.set(index, `${row.fileName}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const base = baseTruth ?? items[0]?.plan.truth;
  if (!base) return { items, blocked };

  // Each fix gets its own group, numbered after the update rows.
  const seedGroups = new Map<string, number>();
  // A new or swapped build must not target another loader or Minecraft version.
  const fitsInstance = (plan: ChangePlan) => !analyzePackHealth(proposedTruth({ ...plan, truth: base }), instance, null).findings
    .some((finding) => (finding.code === "minecraftMismatch" || finding.code === "loaderMismatch") && finding.filePaths.includes(plan.newFilePath ?? ""));
  for (const [index, seed] of seeds.entries()) {
    const group = rows.length + index;
    if (seed.kind === "requirement") {
      seedGroups.set(seed.key, group);
      continue;
    }
    if (seed.kind === "add") {
      onProgress(seed.title);
      const found = await io.findVersions(seed.slug, seed.projectId, null).catch(() => null);
      const options = seed.versionId
        ? (found?.versions ?? []).filter((option) => option.versionId === seed.versionId)
        : [...(found?.versions ?? [])].sort((a, b) => channelRank(a.versionType) - channelRank(b.versionType));
      const chosen = options.length
        ? await tryCandidates(options, { kind: "add", instanceId, ...(seed.suggestionId ? { suggestionId: seed.suggestionId } : {}) }, seed.title, fitsInstance)
        : null;
      if (!chosen) {
        blocked.set(group, `No ${seed.title} build for ${`${instance.loader} ${instance.mcVersion ?? ""}`.trim()} was found on Modrinth.`);
        continue;
      }
      items.push({ key: `new:${found?.projectId ?? seed.projectId ?? seed.slug}`, request: chosen.request, plan: chosen.plan, name: chosen.plan.candidate?.name || seed.title, fromVersion: null, toVersion: chosen.plan.candidate?.version ?? chosen.option.versionNumber, versionType: chosen.option.versionType, reason: null, isNew: true, group });
      continue;
    }
    const mod = modByPath.get(seed.filePath);
    const name = modName(mod, seed.filePath);
    if (!mod) {
      blocked.set(group, `${name} is no longer installed.`);
      continue;
    }
    onProgress(name);
    const modId = mod.metadata?.modId ?? mod.fileName;
    const found = await io.findVersions(modId, projectOf(mod), null).catch(() => null);
    const chosen = found?.versions.length
      ? await tryCandidates([...found.versions].sort((a, b) => channelRank(a.versionType) - channelRank(b.versionType)), { kind: "update", instanceId, targetModId: mod.id }, name, fitsInstance)
      : null;
    const target = `${instance.loader} ${instance.mcVersion ?? ""}`.trim();
    if (!chosen) {
      blocked.set(group, found?.versions.length
        ? `Every recent ${name} build listed for ${target} on Modrinth still declares another Minecraft version or loader in its own manifest, so there is nothing better to install. If the game runs with it, the mod's declared range is likely a packaging mistake.`
        : `No ${name} build for ${target} was found on Modrinth.`);
      continue;
    }
    items.push({ key: mod.id, request: chosen.request, plan: chosen.plan, name, fromVersion: mod.metadata?.version ?? null, toVersion: chosen.plan.candidate?.version ?? chosen.option.versionNumber, versionType: chosen.option.versionType, reason: `Built for ${instance.loader} ${instance.mcVersion ?? ""}`.trim(), isNew: false, group });
  }

  // Requirements that were already unmet are left alone, except the ones being fixed.
  const preexisting = new Set(unmetRequirements(base).map((item) => item.key).filter((key) => !seedGroups.has(key)));
  const tried = new Set<string>();

  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const truth = combinedTruth(base, items.filter((item) => !blocked.has(item.group)).map((item) => item.plan));
    const open = unmetRequirements(truth).filter((item) => !preexisting.has(item.key) && !tried.has(item.key));
    if (open.length === 0) break;
    for (const unmet of open) {
      tried.add(unmet.key);
      const dependentItem = items.find((item) => item.plan.newFilePath === unmet.sourcePath);
      const seedGroup = seedGroups.get(unmet.key);
      if (dependentItem) {
        // The changed mod needs something else: bring in the required mod at a fitting version.
        if (blocked.has(dependentItem.group)) continue;
        const problem = await addRequirement(unmet, { name: dependentItem.name, group: dependentItem.group, versionId: dependentItem.request.versionId ?? null }, truth);
        if (problem) blocked.set(dependentItem.group, problem);
      } else if (seedGroup !== undefined) {
        // A requirement being fixed: change the required mod first, else the mod that requires it.
        if (blocked.has(seedGroup)) continue;
        const dependentMod = modByPath.get(unmet.sourcePath);
        const dependent = { name: modName(dependentMod, unmet.dependentModId), group: seedGroup, versionId: dependentMod?.metadata?.installedModrinthVersionId ?? null };
        const problem = await addRequirement(unmet, dependent, truth);
        const fallback = problem && !unmet.missing ? await updateDependent(unmet, seedGroup, truth) : problem;
        if (fallback) blocked.set(seedGroup, problem ?? fallback);
      } else {
        // An unchanged mod's pin broke because its dependency changed: update that mod too.
        const changedTarget = items.find((item) => item.plan.candidate?.modId?.toLowerCase() === unmet.targetModId.toLowerCase());
        const group = changedTarget?.group ?? items[0].group;
        if (blocked.has(group)) continue;
        const problem = await updateDependent(unmet, group, truth);
        if (problem) blocked.set(group, problem);
      }
    }
  }

  // The update job skips per-item checks inside a group (each step alone looks broken), so check
  // each group as a whole here: it must not introduce any new warning or error.
  const findingKey = (finding: HealthFinding) => `${finding.code}:${finding.title}:${finding.detail}`;
  const before = new Set(analyzePackHealth(base, instance, null).findings.map(findingKey));
  for (const group of new Set(items.map((item) => item.group))) {
    const members = items.filter((item) => item.group === group);
    if (members.length < 2 || blocked.has(group)) continue;
    const after = analyzePackHealth(combinedTruth(base, members.map((item) => item.plan)), instance, null).findings;
    const problem = after.find((finding) => finding.severity !== "info" && !before.has(findingKey(finding)));
    if (problem) blocked.set(group, `${problem.title}: ${problem.detail}`);
  }

  return { items, blocked };

  async function tryCandidates(
    options: RequirementVersionOption[],
    request: Omit<ChangeRequest, "sourcePath" | "downloadUrl">,
    label: string,
    accept: (plan: ChangePlan) => boolean,
  ) {
    for (const option of options.slice(0, MAX_CANDIDATES)) {
      onProgress(`${label} ${option.versionNumber}`);
      let prepared: { request: ChangeRequest; plan: ChangePlan } | null = null;
      try {
        prepared = await io.prepare({ ...request, fileName: option.fileName, expectedSha256: option.expectedSha256, versionId: option.versionId }, toCandidate(option), label);
      } catch {
        continue;
      }
      if (accept(prepared.plan)) return { ...prepared, option };
      await io.release(prepared.request);
    }
    return null;
  }

  function mergeGroups(from: number, into: number) {
    if (from === into) return;
    for (const item of items) if (item.group === from) item.group = into;
    const reason = blocked.get(from);
    if (reason) {
      blocked.delete(from);
      if (!blocked.has(into)) blocked.set(into, reason);
    }
  }

  async function addRequirement(unmet: Unmet, dependentItem: { name: string; group: number; versionId: string | null }, truth: PackTruth): Promise<string | null> {
    const label = unmet.range ? `${unmet.targetModId} ${unmet.range}` : unmet.targetModId;
    const installed = truth.mods.find((mod) => mod.observed?.modId?.toLowerCase() === unmet.targetModId.toLowerCase());
    // A batch item already replacing this mod (picked earlier, or earlier in this round), or
    // already adding it when it is not installed yet.
    const existing = installed
      ? items.find((item) => !blocked.has(item.group) && (item.plan.newFilePath === installed.filePath || item.plan.oldFilePath === installed.filePath))
      : items.find((item) => !blocked.has(item.group) && item.plan.candidate?.modId?.toLowerCase() === unmet.targetModId.toLowerCase());
    if (existing && (!unmet.range || satisfiesVersion(existing.plan.candidate?.version ?? "", unmet.range) !== false)) {
      mergeGroups(existing.group, dependentItem.group);
      return null;
    }
    const installedMod = modByPath.get(existing?.plan.oldFilePath ?? installed?.filePath ?? "");
    if (existing && !installedMod) return `${dependentItem.name} needs ${label}, which conflicts with another update in this batch.`;
    const found = await io.findVersions(unmet.targetModId, projectOf(installedMod), dependentItem.versionId).catch(() => null);
    if (!found || found.versions.length === 0) return `${dependentItem.name} needs ${label}; no compatible download was found on Modrinth.`;
    // With a range, try versions whose number already fits first and skip ones that clearly do not
    // (saves downloads); without one, prefer stable releases.
    const fit = (option: RequirementVersionOption) => (unmet.range ? satisfiesVersion(option.versionNumber, unmet.range) : null);
    const options = unmet.range
      ? found.versions.filter((option) => fit(option) !== false).sort((a, b) => Number(fit(b) === true) - Number(fit(a) === true))
      : [...found.versions].sort((a, b) => channelRank(a.versionType) - channelRank(b.versionType));
    const request = installedMod
      ? { kind: "update" as const, instanceId, targetModId: installedMod.id }
      : { kind: "add" as const, instanceId };
    const chosen = await tryCandidates(options, request, found.title, (plan) =>
      !unmet.range || satisfiesVersion(plan.candidate?.version ?? "", unmet.range) !== false);
    if (!chosen) return `${dependentItem.name} needs ${label}; none of the ${found.title} downloads match.`;
    if (existing) {
      // Another update in the batch picked a version that does not fit: replace it, and install
      // both groups together since they now depend on each other.
      items.splice(items.indexOf(existing), 1);
      await io.release(existing.request);
      mergeGroups(existing.group, dependentItem.group);
    }
    items.push({
      key: installedMod?.id ?? `new:${found.projectId}`,
      request: chosen.request,
      plan: chosen.plan,
      name: installedMod ? modName(installedMod, found.title) : chosen.plan.candidate?.name || found.title,
      fromVersion: installed?.observed?.version ?? null,
      toVersion: chosen.plan.candidate?.version ?? chosen.option.versionNumber,
      versionType: chosen.option.versionType,
      reason: `Needed by ${dependentItem.name}`,
      isNew: !installedMod,
      group: dependentItem.group,
    });
    return null;
  }

  async function updateDependent(unmet: Unmet, group: number, truth: PackTruth): Promise<string | null> {
    const dependentMod = modByPath.get(unmet.sourcePath);
    const name = modName(dependentMod, unmet.dependentModId);
    const target = truth.mods.find((mod) => mod.observed?.modId?.toLowerCase() === unmet.targetModId.toLowerCase());
    const targetVersion = target?.observed?.version ?? "";
    if (!dependentMod) return `${name} needs ${unmet.targetModId} ${unmet.range ?? ""}; it cannot be updated automatically.`;
    const already = items.find((item) => item.plan.oldFilePath === dependentMod.filePath);
    if (already) {
      mergeGroups(already.group, group);
      return null;
    }
    const found = await io.findVersions(unmet.dependentModId, projectOf(dependentMod), null).catch(() => null);
    if (!found || found.versions.length === 0) return `${name} only works with ${unmet.targetModId} ${unmet.range}; no other ${name} download was found.`;
    const chosen = await tryCandidates(found.versions, { kind: "update", instanceId, targetModId: dependentMod.id }, name, (plan) =>
      (plan.candidate?.dependencies ?? []).every((dependency) =>
        dependency.modId.toLowerCase() !== unmet.targetModId.toLowerCase() || !dependency.versionRange || satisfiesVersion(targetVersion, dependency.versionRange) !== false));
    if (!chosen) return `${name} only works with ${unmet.targetModId} ${unmet.range}; no ${name} version supports ${targetVersion}.`;
    items.push({
      key: dependentMod.id,
      request: chosen.request,
      plan: chosen.plan,
      name,
      fromVersion: dependentMod.metadata?.version ?? null,
      toVersion: chosen.plan.candidate?.version ?? chosen.option.versionNumber,
      versionType: chosen.option.versionType,
      reason: `Works with ${target?.observed?.name ?? unmet.targetModId} ${targetVersion}`,
      isNew: false,
      group,
    });
    return null;
  }
}

/** An update can be applied only for an exact, provider-confirmed mod match; nothing else
 * (a crash lead, a community report) makes a row updatable. */
export function canReplaceArtifact(row: UpdateRow): boolean {
  return (
    row.status === "updateAvailable" &&
    !!row.latestFile &&
    !!row.latestVersionId &&
    !!row.projectId &&
    row.matchConfidence === "exact" &&
    row.confirmed &&
    row.itemType === "mod"
  );
}
