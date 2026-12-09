import { analyzePackHealth, type HealthFinding } from "./pack-health.ts";
import type { ChangePlan, DeclaredRelationship, Instance, ObservedMod, PackTruth } from "./types.ts";

const externalIds = new Set(["minecraft", "fabricloader", "forge", "neoforge", "java"]);

export function proposedTruth(plan: ChangePlan): PackTruth {
  const mods = plan.truth.mods.filter((mod) => mod.filePath !== plan.oldFilePath);
  if (plan.candidate && plan.newFilePath) {
    const filename = plan.newFilePath.split(/[\\/]/).pop() ?? plan.newFilePath;
    const candidate: ObservedMod = {
      fileName: filename,
      filePath: plan.newFilePath,
      enabled: true,
      hashSha256: plan.sourceSha256,
      manifestPath: "candidate manifest",
      parseStatus: "parsed",
      parseError: null,
      observed: plan.candidate,
      minecraftConstraints: plan.candidate.dependencies
        .filter((dependency) => dependency.modId.toLowerCase() === "minecraft" && dependency.versionRange)
        .map((dependency) => dependency.versionRange!),
      providerEnrichment: null,
      userAnnotation: null,
    };
    mods.push(candidate);
  }
  const ids = new Map<string, string[]>();
  for (const mod of mods) {
    for (const id of [mod.observed?.modId, ...(mod.observed?.providedModIds ?? [])]) {
      if (id) ids.set(id.toLowerCase(), [...new Set([...(ids.get(id.toLowerCase()) ?? []), mod.filePath])]);
    }
  }
  const existing = plan.truth.relationships.filter((edge) => edge.sourceFilePath !== plan.oldFilePath);
  const candidateEdges: DeclaredRelationship[] = plan.candidate && plan.newFilePath
    ? plan.candidate.dependencies.filter((dependency) => dependency.modId.trim()).map((dependency) => ({
        sourceFilePath: plan.newFilePath!,
        targetModId: dependency.modId,
        targetFilePath: null,
        kind: dependency.kind,
        versionRange: dependency.versionRange,
        side: dependency.side ?? null,
        manifestPath: "candidate manifest",
        resolution: "missing" as const,
      }))
    : [];
  const allEdges = [...existing, ...candidateEdges];
  const enabledPaths = new Set(mods.filter((mod) => mod.enabled).map((mod) => mod.filePath));
  const bundledIds = new Set(allEdges.filter((edge) => edge.kind === "embedded" && enabledPaths.has(edge.sourceFilePath)).map((edge) => edge.targetModId.toLowerCase()));
  const relationships = allEdges.map((edge): DeclaredRelationship => {
    const id = edge.targetModId.toLowerCase();
    if (edge.kind === "embedded") return { ...edge, targetFilePath: null, resolution: "embedded" };
    if (externalIds.has(id)) return { ...edge, targetFilePath: null, resolution: "external" };
    const targets = ids.get(id) ?? [];
    // Same rule as the backend: a required dependency bundled inside an enabled jar is satisfied.
    if (edge.kind === "required" && !targets.some((path) => enabledPaths.has(path)) && bundledIds.has(id)) return { ...edge, targetFilePath: null, resolution: "embedded" };
    return { ...edge, targetFilePath: targets.length === 1 ? targets[0] : null,
      resolution: targets.length === 1 ? "installed" : targets.length ? "ambiguous" : "missing" };
  });
  return { instanceId: plan.instanceId, mods, relationships };
}

export function changeFindings(plan: ChangePlan, instance: Pick<Instance, "loader" | "mcVersion">): HealthFinding[] {
  const before = analyzePackHealth(plan.truth, instance, null).findings;
  const after = analyzePackHealth(proposedTruth(plan), instance, null).findings;
  const old = new Set(before.map((finding) => `${finding.code}:${finding.title}:${finding.detail}`));
  return after.filter((finding) =>
    (plan.newFilePath !== null && plan.newFilePath !== plan.oldFilePath && finding.filePaths.includes(plan.newFilePath)) ||
    !old.has(`${finding.code}:${finding.title}:${finding.detail}`));
}

/** Reads the backend's apply error (see apply_stored_change) to say whether the pack needs manual recovery. */
export function describeApplyFailure(message: string): { headline: string | null; needsRecovery: boolean } {
  if (message.includes("Rollback incomplete")) {
    return { headline: "The change failed and could not be fully undone. Restore it from the recovery point below.", needsRecovery: true };
  }
  if (message.includes("rolled-back")) {
    return { headline: "The change failed and was undone. Your pack files are back to how they were.", needsRecovery: false };
  }
  if (message.includes("failed-before-mutation")) {
    return { headline: "The change failed before any pack files were touched. Your pack is unchanged.", needsRecovery: false };
  }
  return { headline: null, needsRecovery: false };
}
