import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzePackHealth } from "../src/lib/pack-health.ts";

const instance = { loader: "neoforge", mcVersion: "1.21.1" };
const mod = (path, modId, version, { enabled = true, loader = "neoforge", deps = [] } = {}) => ({
  fileName: path.split("/").pop(), filePath: path, enabled, hashSha256: path, manifestPath: "m", parseStatus: "parsed", parseError: null,
  observed: { name: modId, version, modId, loader, authors: [], providedModIds: [], dependencies: [], side: "both", nameIsFallback: false },
  minecraftConstraints: [], providerEnrichment: null, userAnnotation: null, _deps: deps,
});
const edge = (source, targetModId, targetFilePath, resolution, versionRange = null) => ({
  sourceFilePath: source, targetModId, targetFilePath, kind: "required", versionRange, side: null, manifestPath: "m", resolution,
});
const fixes = (truth) => Object.fromEntries(analyzePackHealth(truth, instance, null).findings.map((finding) => [finding.code, finding.fix]));

test("dependency findings carry install, enable and version fixes", () => {
  const truth = {
    instanceId: "pack",
    mods: [mod("mods/a.jar", "a", "1.0"), mod("mods/lib.jar", "lib", "1.0", { enabled: false }), mod("mods/b.jar", "b", "1.0"), mod("mods/sodium.jar", "sodium", "0.8.13")],
    relationships: [
      edge("mods/a.jar", "konfig", null, "missing"),
      edge("mods/b.jar", "lib", "mods/lib.jar", "disabled"),
      edge("mods/a.jar", "sodium", "mods/sodium.jar", "installed", "[0.8.14-beta.3]"),
    ],
  };
  const found = analyzePackHealth(truth, instance, null).findings;
  const byTitle = Object.fromEntries(found.map((finding) => [finding.title, finding.fix]));
  assert.deepEqual(byTitle["a requires konfig"], { kind: "requirement", key: "a>konfig", dependentPath: "mods/a.jar", targetModId: "konfig", range: null });
  assert.deepEqual(byTitle["b requires lib"], { kind: "enable", filePath: "mods/lib.jar" });
  assert.equal(byTitle["a needs another sodium version"].key, "a>sodium");
});

test("duplicates keep the newest copy, and incomparable versions get no automatic choice", () => {
  const comparable = { instanceId: "pack", relationships: [], mods: [mod("mods/old.jar", "jei", "1.2.0"), mod("mods/new.jar", "jei", "1.10.0")] };
  assert.deepEqual(fixes(comparable).duplicateId, { kind: "remove", filePaths: ["mods/old.jar"] });
  const unclear = { instanceId: "pack", relationships: [], mods: [mod("mods/x.jar", "jei", "1.2.0+abc"), mod("mods/y.jar", "jei", "1.2.0+def")] };
  assert.equal(fixes(unclear).duplicateId, undefined);
});

test("a mod for another loader offers a compatible build", () => {
  const truth = { instanceId: "pack", relationships: [], mods: [mod("mods/f.jar", "f", "1.0", { loader: "fabric" })] };
  assert.deepEqual(fixes(truth).loaderMismatch, { kind: "replace", filePath: "mods/f.jar" });
});

const crashTruth = { instanceId: "pack", relationships: [], mods: [mod("mods/iris.jar", "iris", "1.0")] };
const crash = (changedSince, candidates) => ({
  reportPath: "crash-reports/crash.txt", crashedAt: "2026-12-03T10:00:00Z", changedSince,
  analysis: { exceptionType: "java.lang.NoSuchMethodError", exceptionMessage: "boom", candidates },
});

test("a crash since the last change is an error that offers to disable its single likely cause", () => {
  const [finding] = analyzePackHealth(crashTruth, instance, null, [], crash(false, [{ filePath: "mods/iris.jar", name: "Iris", evidence: [{ kind: "stackTrace", detail: "Appears in stack trace: mixin" }] }])).findings;
  assert.equal(finding.category, "Crashes");
  assert.equal(finding.severity, "error");
  assert.equal(finding.title, "Game crashed: NoSuchMethodError");
  assert.deepEqual(finding.fix, { kind: "disable", filePath: "mods/iris.jar" });
});

test("a mod listed only as a dependency of the suspect is context, not a suspect", () => {
  const truth = { instanceId: "pack", relationships: [], mods: [mod("mods/iris.jar", "iris", "1.0"), mod("mods/sodium.jar", "sodium", "1.0")] };
  const [finding] = analyzePackHealth(truth, instance, null, [], crash(false, [
    { filePath: "mods/iris.jar", name: "Iris", evidence: [{ kind: "stackTrace", detail: "Appears in stack trace: net.irisshaders.Core" }] },
    { filePath: "mods/sodium.jar", name: "Sodium", evidence: [{ kind: "declaredDependency", detail: "Possible relationship: declared required dependency mods/iris.jar → mods/sodium.jar" }] },
  ])).findings;
  assert.deepEqual(finding.fix, { kind: "disable", filePath: "mods/iris.jar" });
  assert.match(finding.detail, /Iris/);
  assert.doesNotMatch(finding.detail, /Sodium/);
  assert.doesNotMatch(finding.detail + finding.remediation, /cause/i);
});

test("a crash from before the latest change is only a note", () => {
  const [finding] = analyzePackHealth(crashTruth, instance, null, [], crash(true, [])).findings;
  assert.equal(finding.severity, "info");
  assert.deepEqual(finding.fix, { kind: "openLogs" });
});

test("a Minecraft range that excludes the instance version only at its own end point is a warning", () => {
  const withRange = (range) => {
    const jei = mod("mods/jei.jar", "jei", "19.76");
    jei.minecraftConstraints = [range];
    return analyzePackHealth({ instanceId: "pack", relationships: [], mods: [jei] }, instance, null).findings;
  };
  const [edge] = withRange("[1.21, 1.21.1)");
  assert.equal(edge.code, "minecraftRangeEdge");
  assert.equal(edge.severity, "warning");
  assert.equal(edge.fix, undefined);
  const [outside] = withRange("[1.20, 1.20.4]");
  assert.equal(outside.code, "minecraftMismatch");
  assert.equal(outside.severity, "error");
});
