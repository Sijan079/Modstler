import type { CrashAnalysis, CrashEvidenceKind, Instance, ObservedMod, PackArchiveIssue, PackTruth, SavedUpdateCheck } from "@/lib/types";

/** Evidence taken from the crash report itself; anything else is context only. */
const DIRECT_CRASH_EVIDENCE: readonly CrashEvidenceKind[] = ["explicitModId", "modFileEntry", "stackTrace"];

export type HealthCategory = "Crashes" | "Compatibility" | "Dependencies" | "Integrity" | "Updates" | "Orphans" | "Metadata";
export type HealthCertainty = "confirmed" | "knownIncompatibility" | "possible" | "unknown";
export type HealthSeverity = "error" | "warning" | "info";

export interface HealthFinding {
  id: string;
  category: HealthCategory;
  code: string;
  severity: HealthSeverity;
  certainty: HealthCertainty;
  title: string;
  detail: string;
  evidence: string[];
  remediation: string;
  filePaths: string[];
  /** A one-click action for this finding; absent on checks saved before fixes existed. */
  fix?: HealthFix;
}

export type HealthFix =
  /** Install or change the required mod so the requirement is met (missing mod or pinned version). */
  | { kind: "requirement"; key: string; dependentPath: string; targetModId: string; range: string | null }
  /** Swap the mod for a build made for this instance's loader and Minecraft version. */
  | { kind: "replace"; filePath: string }
  | { kind: "enable"; filePath: string }
  | { kind: "disable"; filePath: string }
  | { kind: "openLogs" }
  | { kind: "remove"; filePaths: string[] }
  | { kind: "openUpdates" };

/** Identifies one "dependent needs target" requirement across health checks and the resolver. */
/** The newest crash report and whether the pack has changed since the game crashed. */
export interface CrashEvidence {
  analysis: CrashAnalysis;
  reportPath: string;
  crashedAt: string;
  changedSince: boolean;
}

export function requirementKey(dependentModId: string, targetModId: string) {
  return `${dependentModId.toLowerCase()}>${targetModId.toLowerCase()}`;
}

export interface PackHealthResult {
  instanceId: string;
  checkedMods: number;
  findings: HealthFinding[];
}

export interface SavedPackHealthCheck {
  instanceId: string;
  checkedAt: string;
  result: PackHealthResult;
}

// A null result means the declared syntax or installed version is not understood.
export function satisfiesVersion(version: string, range: string): boolean | null {
  if (range.trim() === "*") return true;
  const alternatives = range.split(/\|\||,(?=\s*[[(])/).map((part) => part.trim());
  let unknown = false;
  for (const alternative of alternatives) {
    if (!alternative) { unknown = true; continue; }
    if (alternative === "*") return true;
    const exact = alternative.match(/^\[\s*([^\[\](),]+?)\s*\]$/);
    if (exact) {
      const relation = compareVersion(version, exact[1]);
      if (relation === 0) return true;
      if (relation === null) unknown = true;
      continue;
    }
    const interval = alternative.match(/^([[(])\s*([^,]*)\s*,\s*([^,]*)\s*([)\]])$/);
    if (interval) {
      const lower = interval[2] ? compareVersion(version, interval[2]) : null;
      const upper = interval[3] ? compareVersion(version, interval[3]) : null;
      if ((lower !== null && lower < (interval[1] === "[" ? 0 : 1)) ||
          (upper !== null && upper > (interval[4] === "]" ? 0 : -1))) continue;
      if ((interval[2] && lower === null) || (interval[3] && upper === null)) { unknown = true; continue; }
      return true;
    }
    const parts = alternative.split(/\s*,\s*|\s+/).filter(Boolean);
    let matched = true;
    for (const part of parts) {
      const parsed = part.match(/^(>=|<=|>|<|=|\^|~)?(\d+(?:\.\d+)*(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)*)$/);
      if (!parsed) { unknown = true; matched = false; break; }
      const relation = compareVersion(version, parsed[2]);
      if (relation === null) { unknown = true; matched = false; break; }
      const op = parsed[1] ?? "=";
      if (op === "^" || op === "~") {
        const target = numericVersion(parsed[2]);
        if (!target) { unknown = true; matched = false; break; }
        const upper = [...target];
        const index = op === "~" ? Math.min(1, upper.length - 1) : (target.findIndex((n) => n !== 0) + target.length) % target.length;
        upper[index] += 1;
        upper.splice(index + 1);
        const upperRelation = compareVersion(version, upper.join("."));
        if (upperRelation === null) { unknown = true; matched = false; break; }
        if (relation < 0 || upperRelation >= 0) matched = false;
      } else if (!(op === ">=" ? relation >= 0 : op === ">" ? relation > 0 : op === "<=" ? relation <= 0 : op === "<" ? relation < 0 : relation === 0)) matched = false;
    }
    if (matched) return true;
  }
  return unknown ? null : false;
}

function numericVersion(value: string): number[] | null {
  if (!/^\d+(?:\.\d+)*$/.test(value.trim())) return null;
  return value.trim().split(".").map(Number);
}

function compareVersion(version: string, boundary: string): number | null {
  // A different numeric core is decisive; equal cores need comparable suffixes.
  const pattern = /^(\d+(?:\.\d+)*)(?:-([0-9A-Za-z.-]+))?((?:\+[0-9A-Za-z.-]+)*)$/;
  const current = version.match(pattern);
  const required = boundary.match(pattern);
  if (!current || !required) return null;
  const core = compare(current[1].split(".").map(Number), required[1].split(".").map(Number));
  if (core !== 0) return core;
  if (version.toLowerCase() === boundary.toLowerCase() || (numericVersion(version) && numericVersion(boundary))) return 0;
  if (current[3] || required[3]) return null;
  const qualifier = (value: string | undefined) => {
    if (!value) return { rank: 5, number: 0 };
    const match = value.match(/^(alpha|beta|milestone|rc|cr|snapshot|ga|final|release|sp)(?:[.-]?(\d+))?$/i);
    if (!match) return null;
    const ranks: Record<string, number> = { alpha: 0, beta: 1, milestone: 2, rc: 3, cr: 3, snapshot: 4, ga: 5, final: 5, release: 5, sp: 6 };
    return { rank: ranks[match[1].toLowerCase()], number: Number(match[2] ?? 0) };
  };
  const currentQualifier = qualifier(current[2]);
  const requiredQualifier = qualifier(required[2]);
  if (currentQualifier && requiredQualifier) return currentQualifier.rank - requiredQualifier.rank || currentQualifier.number - requiredQualifier.number;
  if (!current[2] || !required[2]) return null;
  const currentParts = current[2].match(/[A-Za-z]+|\d+|[.-]/g);
  const requiredParts = required[2].match(/[A-Za-z]+|\d+|[.-]/g);
  if (!currentParts || !requiredParts || currentParts.length !== requiredParts.length) return null;
  for (let i = 0; i < currentParts.length; i++) {
    const left = currentParts[i];
    const right = requiredParts[i];
    if (/^\d+$/.test(left) && /^\d+$/.test(right)) {
      const difference = BigInt(left) - BigInt(right);
      if (difference !== 0n) return difference > 0n ? 1 : -1;
    } else if (left.toLowerCase() !== right.toLowerCase()) return null;
  }
  return 0;
}

/** Whether `version` is the excluded end point of a range like "[1.21, 1.21.1)". */
function rangeEndsAt(range: string, version: string) {
  return range.split(/[,\s]+/).some((part) => part.replace(/[[\]()]/g, "") === version && /\)$/.test(part));
}

/** Removes all but the newest copy, when every copy is the same mod with a comparable version. */
function olderCopies(id: string, mods: ObservedMod[]): HealthFix | undefined {
  if (!mods.every((mod) => mod.observed?.modId?.toLowerCase() === id)) return undefined;
  const sorted = [...mods];
  if (sorted.some((a) => sorted.some((b) => compareVersion(a.observed!.version, b.observed!.version) === null))) return undefined;
  sorted.sort((a, b) => compareVersion(b.observed!.version, a.observed!.version) ?? 0);
  return { kind: "remove", filePaths: sorted.slice(1).map((mod) => mod.filePath) };
}

function compare(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) - (b[i] ?? 0);
  }
  return 0;
}

export function analyzePackHealth(truth: PackTruth, instance: Pick<Instance, "loader" | "mcVersion">, updates: SavedUpdateCheck | null, archiveIssues: PackArchiveIssue[] = [], crash: CrashEvidence | null = null): PackHealthResult {
  const active = truth.mods.filter((mod) => mod.enabled);
  const byPath = new Map(active.map((mod) => [mod.filePath, mod]));
  const findings: HealthFinding[] = [];
  const add = (code: string, category: HealthCategory, severity: HealthSeverity, certainty: HealthCertainty, title: string, detail: string, evidence: string[], remediation: string, filePaths: string[], fix?: HealthFix) => {
    findings.push({ id: `${code}:${filePaths.join("|")}:${title}`, code, category, severity, certainty, title, detail, evidence, remediation, filePaths, ...(fix ? { fix } : {}) });
  };
  const dependentId = (mod: ObservedMod) => mod.observed?.modId ?? mod.fileName;
  const name = (mod: ObservedMod) => mod.observed?.name || mod.fileName;
  const source = (mod: ObservedMod) => `${mod.fileName} / ${mod.manifestPath ?? "no supported manifest"}`;
  const relationships = truth.relationships.filter((edge) => byPath.has(edge.sourceFilePath));

  for (const issue of archiveIssues.filter((item) => item.kind === "missingRecordedJar")) {
    const fileName = issue.filePath.split(/[\\/]/).pop() || issue.filePath;
    add("missingRecordedJar", "Integrity", "error", "confirmed", `Missing JAR: ${fileName}`, "A mod recorded in Modstler is missing from disk.", [issue.filePath], "Restore the JAR or scan mods to reconcile the record.", [issue.filePath]);
  }
  for (const issue of archiveIssues.filter((item) => item.kind === "unreadableArchive" && !byPath.has(item.filePath))) {
    const fileName = issue.filePath.split(/[\\/]/).pop() || issue.filePath;
    add("corruptArchive", "Integrity", "error", "confirmed", `Unreadable archive: ${fileName}`, issue.message, [issue.filePath, issue.message], "Replace or remove the file, then rescan.", [issue.filePath]);
  }

  for (const mod of active) {
    const archiveIssue = archiveIssues.find((issue) => issue.filePath === mod.filePath);
    if (archiveIssue) {
      add("corruptArchive", "Integrity", "error", "confirmed", `Unreadable archive: ${mod.fileName}`, archiveIssue.message, [mod.filePath, archiveIssue.message], "Replace or remove the file, then rescan.", [mod.filePath]);
      continue;
    }
    if (mod.parseStatus === "parseFailed") {
      add("unreadableMetadata", "Integrity", "error", "confirmed", `Cannot read ${mod.fileName}`, mod.parseError ?? "The archive or manifest could not be parsed.", [mod.filePath, mod.parseError ?? "Parse failed"], "Replace or remove the file, then rescan.", [mod.filePath]);
      continue;
    }
    if (mod.parseStatus === "missingManifest" || !mod.observed?.modId || mod.observed.version === "?" || mod.observed.nameIsFallback) {
      add("incompleteMetadata", "Metadata", "info", "unknown", `Incomplete metadata: ${mod.fileName}`, "Modstler cannot fully identify this mod from its local manifest.", [source(mod)], "Inspect the JAR or identify it manually; compatibility checks may be incomplete.", [mod.filePath]);
    }
    if (!mod.observed) continue;
    if (instance.loader !== "unknown" && mod.observed.loader !== "unknown" && mod.observed.loader !== instance.loader) {
      const fabricOnQuilt = instance.loader === "quilt" && mod.observed.loader === "fabric";
      add("loaderMismatch", "Compatibility", fabricOnQuilt ? "warning" : "error", fabricOnQuilt ? "possible" : "knownIncompatibility", `${name(mod)} targets ${mod.observed.loader}`, `This instance is configured for ${instance.loader}.`, [source(mod), `Instance loader: ${instance.loader}`], fabricOnQuilt ? "Check whether this Fabric mod supports Quilt." : "Install a build for this instance's loader or change the instance loader.", [mod.filePath], fabricOnQuilt ? undefined : { kind: "replace", filePath: mod.filePath });
    }
    for (const constraint of mod.minecraftConstraints) {
      if (!instance.mcVersion) {
        add("unknownMinecraftVersion", "Compatibility", "info", "unknown", `Cannot check Minecraft version for ${name(mod)}`, "The instance has no Minecraft version set.", [source(mod), `Declared range: ${constraint}`], "Set the instance Minecraft version, then rescan.", [mod.filePath]);
      } else {
        const result = satisfiesVersion(instance.mcVersion, constraint);
        if (result === false && rangeEndsAt(constraint, instance.mcVersion)) add("minecraftRangeEdge", "Compatibility", "warning", "possible", `${name(mod)} may be outside its Minecraft range`, `Its range ${constraint} stops just before ${instance.mcVersion}. Authors often mean to include that version, so the mod may work fine.`, [source(mod), `Instance version: ${instance.mcVersion}`, `Declared range: ${constraint}`], "If the game runs with this mod, ignore this. If it fails to load, look for a newer build.", [mod.filePath]);
        else if (result === false) add("minecraftMismatch", "Compatibility", "error", "knownIncompatibility", `${name(mod)} targets another Minecraft version`, `${instance.mcVersion} is outside ${constraint}.`, [source(mod), `Instance version: ${instance.mcVersion}`, `Declared range: ${constraint}`], "Use a compatible mod build or instance version.", [mod.filePath], { kind: "replace", filePath: mod.filePath });
        if (result === null) add("unknownMinecraftRange", "Compatibility", "info", "unknown", `Cannot evaluate ${name(mod)} Minecraft range`, "The declared version syntax is unsupported or the instance version is not numeric.", [source(mod), `Instance version: ${instance.mcVersion}`, `Declared range: ${constraint}`], "Review the declared range manually.", [mod.filePath]);
      }
    }
  }

  const ids = new Map<string, ObservedMod[]>();
  for (const mod of active) {
    if (!mod.observed) continue;
    for (const id of new Set([mod.observed.modId, ...(mod.observed.providedModIds ?? [])].filter((id): id is string => !!id))) {
      const key = id.toLowerCase();
      ids.set(key, [...(ids.get(key) ?? []), mod]);
    }
  }
  for (const [id, mods] of ids) if (mods.length > 1) {
    add("duplicateId", "Compatibility", "error", "confirmed", `Duplicate mod ID: ${id}`, "Multiple enabled JARs declare the same ID.", mods.map(source), "Keep one compatible version of the mod.", mods.map((mod) => mod.filePath), olderCopies(id, mods));
  }
  const hashes = new Map<string, ObservedMod[]>();
  for (const mod of active) if (mod.hashSha256) hashes.set(mod.hashSha256, [...(hashes.get(mod.hashSha256) ?? []), mod]);
  for (const [hash, mods] of hashes) if (mods.length > 1) {
    add("duplicateArchive", "Integrity", "warning", "possible", "Identical JAR files installed", "These files have the same SHA-256 hash; they may be duplicate libraries.", [`SHA-256: ${hash}`, ...mods.map((mod) => mod.fileName)], "Review these files and remove an unnecessary copy.", mods.map((mod) => mod.filePath), { kind: "remove", filePaths: mods.slice(1).map((mod) => mod.filePath) });
  }

  for (const edge of relationships) {
    const mod = byPath.get(edge.sourceFilePath)!;
    const target = edge.targetFilePath ? byPath.get(edge.targetFilePath) : undefined;
    const evidence = [`${source(mod)} declares ${edge.kind} ${edge.targetModId}${edge.versionRange ? ` ${edge.versionRange}` : ""}`, `Resolution: ${edge.resolution}`, ...(edge.side ? [`Side: ${edge.side}`] : [])];
    const sideScoped = edge.side === "client" || edge.side === "server";
    if (edge.kind === "required" && edge.resolution !== "external" && edge.resolution !== "embedded" && !target) {
      const ambiguous = edge.resolution === "ambiguous";
      const uncertain = ambiguous || sideScoped;
      add(ambiguous ? "ambiguousDependency" : sideScoped ? "sideScopedDependency" : "missingDependency", "Dependencies", uncertain ? "warning" : "error", uncertain ? "possible" : "confirmed", `${name(mod)} requires ${edge.targetModId}`, ambiguous ? "Multiple installed files provide this ID; the dependency cannot be resolved uniquely." : sideScoped ? `This dependency applies to the ${edge.side} side; the instance side is unknown.` : edge.targetFilePath ? "The matching JAR is disabled." : "No enabled JAR provides this ID.", evidence, "Inspect the dependency and install or enable one compatible copy.", [mod.filePath, ...(edge.targetFilePath ? [edge.targetFilePath] : [])],
        uncertain ? undefined : edge.targetFilePath ? { kind: "enable", filePath: edge.targetFilePath } : edge.resolution === "missing" ? { kind: "requirement", key: requirementKey(dependentId(mod), edge.targetModId), dependentPath: mod.filePath, targetModId: edge.targetModId, range: edge.versionRange } : undefined);
    }
    if (target && edge.versionRange && edge.kind === "required") {
      const primaryIdMatches = target.observed?.modId?.toLowerCase() === edge.targetModId.toLowerCase();
      const actual = target.observed?.version;
      const result = actual && primaryIdMatches ? satisfiesVersion(actual, edge.versionRange) : null;
      if (result === false) add(sideScoped ? "possibleDependencyVersion" : "dependencyVersion", "Dependencies", sideScoped ? "warning" : "error", sideScoped ? "possible" : "knownIncompatibility", `${name(mod)} needs another ${edge.targetModId} version`, `Installed version ${actual} is outside ${edge.versionRange}.`, [...evidence, `${target.fileName} declares version ${actual}`], "Install a dependency version within the declared range.", [mod.filePath, target.filePath],
        sideScoped ? undefined : { kind: "requirement", key: requirementKey(dependentId(mod), edge.targetModId), dependentPath: mod.filePath, targetModId: edge.targetModId, range: edge.versionRange });
      if (result === null) add("unknownDependencyVersion", "Dependencies", "info", "unknown", `Cannot check ${edge.targetModId} version`, "The dependency version or declared range cannot be compared reliably.", [...evidence, `${target.fileName} version: ${actual ?? "unknown"}`], "Review the dependency versions manually.", [mod.filePath, target.filePath]);
    }
    if (target && (edge.kind === "incompatible" || edge.kind === "conflicting")) {
      const actual = target.observed?.version;
      const primaryIdMatches = target.observed?.modId?.toLowerCase() === edge.targetModId.toLowerCase();
      const result = edge.versionRange ? (actual && primaryIdMatches ? satisfiesVersion(actual, edge.versionRange) : null) : true;
      if (result === true) add(sideScoped ? "possibleConflict" : "declaredConflict", "Compatibility", sideScoped ? "warning" : "error", sideScoped ? "possible" : "knownIncompatibility", `${name(mod)} conflicts with ${name(target)}`, "Both mods are enabled and the declared incompatibility applies.", [...evidence, `${target.fileName} version: ${actual ?? "unknown"}`], "Remove one mod or install versions that do not conflict.", [mod.filePath, target.filePath]);
      if (result === null) add("unknownConflictRange", "Compatibility", "info", "unknown", `Cannot check conflict with ${name(target)}`, "The declared conflict range or installed version cannot be compared reliably.", evidence, "Review the declared conflict manually.", [mod.filePath, target.filePath]);
    }
  }

  for (const row of updates?.rows ?? []) {
    const mod = byPath.get(row.filePath);
    if (!mod || row.status !== "updateAvailable" || row.matchConfidence !== "exact" || !row.confirmed || !row.latestVersion) continue;
    if (!row.currentVersion || mod.observed?.version !== row.currentVersion) continue;
    add("compatibleUpdate", "Updates", "info", "possible", `Update available for ${name(mod)}`, `Provider reported ${row.latestVersion} as compatible when last checked. Availability may have changed.`, [`${row.source}: ${row.projectUrl ?? row.projectId ?? "matched project"}`, `Checked: ${updates!.checkedAt}`, `Installed: ${row.currentVersion ?? "unknown"}`], "Open Updates to review and confirm before applying.", [mod.filePath], { kind: "openUpdates" });
  }
  if (crash) {
    const { analysis } = crash;
    const exception = analysis.exceptionType?.split(".").pop() ?? "unknown error";
    // Only mods the report itself points at are leads; dependency or recent-change links are context.
    const leads = analysis.candidates.filter((candidate) => candidate.evidence.some((item) => DIRECT_CRASH_EVIDENCE.includes(item.kind)));
    const evidence = [`Report: ${crash.reportPath}`, `Crashed: ${crash.crashedAt}`, ...(analysis.exceptionMessage ? [analysis.exceptionMessage] : []), ...analysis.candidates.map((candidate) => `${candidate.name}: ${candidate.evidence.map((item) => item.detail).join("; ")}`)];
    const paths = leads.map((lead) => lead.filePath);
    if (crash.changedSince) {
      add("crashBeforeChange", "Crashes", "info", "possible", `Last crash (${exception}) happened before your latest change`, "The pack has changed since the game last crashed, so the crash may already be fixed.", evidence, "Launch the game to confirm. A new crash will show up here on the next check.", paths, { kind: "openLogs" });
    } else {
      const names = leads.map((lead) => lead.name).join(", ");
      add("crash", "Crashes", "error", "possible", `Game crashed: ${exception}`, leads.length ? `The report points at ${names}. Worth investigating, not confirmed.` : "No single mod stood out in the crash report.", evidence,
        leads.length === 1 ? `Disable ${leads[0].name} and launch again. Open Logs for the full analysis.` : leads.length ? "Disable these mods one at a time and launch again. Open Logs for the full analysis." : "Open Logs for the full analysis.",
        paths, leads.length === 1 ? { kind: "disable", filePath: leads[0].filePath } : { kind: "openLogs" });
    }
  }
  findings.sort((a, b) => a.category.localeCompare(b.category) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
  return { instanceId: truth.instanceId, checkedMods: active.length, findings };
}
