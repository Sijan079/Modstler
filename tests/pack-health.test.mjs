import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { analyzePackHealth, satisfiesVersion } from "../src/lib/pack-health.ts";

const base = JSON.parse(readFileSync(new URL("./fixtures/phase2/pack.json", import.meta.url), "utf8"));
const instance = { loader: "fabric", mcVersion: "1.20.1" };
const pack = () => structuredClone(base);
const codes = (snapshot, config = instance, updates = null) => analyzePackHealth(snapshot, config, updates).findings.map((finding) => finding.code);
const edge = (source, target, kind = "required", range = "*") => ({ sourceFilePath: source, targetModId: target, targetFilePath: null, kind, versionRange: range, side: null, manifestPath: "fabric.mod.json", resolution: "missing" });

test("baseline fixture has no findings or claim of safety", () => {
  const result = analyzePackHealth(pack(), instance, null);
  assert.deepEqual(result.findings, []);
  assert.equal(result.checkedMods, 2);
  assert.equal("safe" in result, false);
});

test("recorded missing JARs and unreadable disabled JARs appear in Pack Health", () => {
  const snapshot = pack();
  snapshot.mods[0].enabled = false;
  const missing = "C:\\pack\\mods\\missing.jar";
  const findings = analyzePackHealth(snapshot, instance, null, [
    { filePath: missing, message: "File is missing from disk.", kind: "missingRecordedJar" },
    { filePath: snapshot.mods[0].filePath, message: "Archive has no entries", kind: "unreadableArchive" },
  ]).findings;
  assert.equal(findings.find((finding) => finding.code === "missingRecordedJar")?.severity, "error");
  assert.equal(findings.find((finding) => finding.code === "corruptArchive")?.severity, "error");
  assert.ok(findings.some((finding) => finding.title === "Missing JAR: missing.jar"));
});

test("missing and disabled required dependencies, while optional and external dependencies do not trigger", () => {
  const p = pack();
  p.relationships.push(edge("mods/app.jar", "absent"), edge("mods/app.jar", "optional", "optional"), edge("mods/app.jar", "minecraft"));
  p.relationships.at(-1).resolution = "external";
  p.mods[1].enabled = false;
  assert.equal(codes(p).filter((code) => code === "missingDependency").length, 2);
  p.mods[1].enabled = true;
  p.relationships = base.relationships;
  assert.deepEqual(codes(p), []);
});

test("dependency ranges detect mismatch and avoid unsupported-syntax guesses", () => {
  const p = pack();
  p.mods[1].observed.version = "3.0.0";
  assert.ok(codes(p).includes("dependencyVersion"));
  p.relationships[0].versionRange = "${file.jar}";
  assert.ok(codes(p).includes("unknownDependencyVersion"));
  assert.ok(!codes(p).includes("dependencyVersion"));
  assert.equal(satisfiesVersion("2.1.0", "[2.0,3.0)"), true);
  assert.equal(satisfiesVersion("3.0.0", "[2.0,3.0)"), false);
  assert.equal(satisfiesVersion("2.1.0", ">=2.0 <3.0"), true);
  assert.equal(satisfiesVersion("2.1.0-beta", ">=2.0"), true);
  assert.equal(satisfiesVersion("?", "*"), true);
});

test("a newer numeric release satisfies a beta lower bound despite build metadata", () => {
  assert.equal(satisfiesVersion("3.0.0+1.21.1", "[1.2.0-beta.5,)"), true);
  assert.equal(satisfiesVersion("1.1.0+1.21.1", "[1.2.0-beta.5,)"), false);
  assert.equal(satisfiesVersion("1.2.0+1.21.1", "[1.2.0-beta.5,)"), null);
  const p = pack();
  p.mods[1].observed.version = "3.0.0+1.21.1";
  p.relationships[0].versionRange = "[1.2.0-beta.5,)";
  assert.ok(!codes(p).includes("unknownDependencyVersion"));
});

test("repeated plus segments do not obscure a decisive numeric version", () => {
  assert.equal(satisfiesVersion("0.7.6+1.21+neoforge", "[0.7.5,)"), true);
  assert.equal(satisfiesVersion("0.7.4+1.21+neoforge", "[0.7.5,)"), false);
  assert.equal(satisfiesVersion("0.7.6+1.21+neoforge", ">=0.7.5+1.21+neoforge"), true);
  assert.equal(satisfiesVersion("0.7.5+1.21+neoforge", "[0.7.5,)"), null);
  const p = pack();
  p.mods[1].observed.version = "0.7.6+1.21+neoforge";
  p.relationships[0].versionRange = "[0.7.5,)";
  assert.ok(!codes(p).includes("unknownDependencyVersion"));
  assert.ok(!codes(p).includes("dependencyVersion"));
});

test("known prerelease qualifiers compare within the same numeric version", () => {
  assert.equal(satisfiesVersion("1.2.0-beta.4", "[1.2.0-beta.5,)"), false);
  assert.equal(satisfiesVersion("1.2.0-rc.1", "[1.2.0-beta.5,)"), true);
  assert.equal(satisfiesVersion("1.2.0", "[1.2.0-beta.5,)"), true);
  assert.equal(satisfiesVersion("1.2.0-preview.1", "[1.2.0-beta.5,)"), null);
  assert.equal(satisfiesVersion("1.2.0+build.2", "[1.2.0-beta.5,)"), null);
  assert.equal(satisfiesVersion("1.2.0-preview.1", "[2.0,3.0)"), false);
});

test("matching textual version parts allow numeric dependency comparison", () => {
  assert.equal(satisfiesVersion("1.21.1-NeoForge-5.1.9", "[1.21.1-NeoForge-5.1.4,)"), true);
  assert.equal(satisfiesVersion("1.21.1-NeoForge-5.1.3", "[1.21.1-NeoForge-5.1.4,)"), false);
  assert.equal(satisfiesVersion("1.21.1-neoforge-5.1.4", "[1.21.1-NeoForge-5.1.4,)"), true);
  assert.equal(satisfiesVersion("2.0-custom10", "[2.0-custom9,)"), true);
  assert.equal(satisfiesVersion("1.21.1-Fabric-5.1.9", "[1.21.1-NeoForge-5.1.4,)"), null);
  const p = pack();
  p.mods[1].observed.version = "1.21.1-NeoForge-5.1.9";
  p.relationships[0].versionRange = "[1.21.1-NeoForge-5.1.4,)";
  assert.ok(!codes(p).includes("unknownDependencyVersion"));
  assert.ok(!codes(p).includes("dependencyVersion"));
});

test("a Maven single-version range accepts only its exact version", () => {
  assert.equal(satisfiesVersion("0.8.13+mc1.21.1", "[0.8.13+mc1.21.1]"), true);
  assert.equal(satisfiesVersion("0.8.13+MC1.21.1", "[0.8.13+mc1.21.1]"), true);
  assert.equal(satisfiesVersion("0.8.14+mc1.21.1", "[0.8.13+mc1.21.1]"), false);
  assert.equal(satisfiesVersion("0.8.13+mc1.21.2", "[0.8.13+mc1.21.1]"), null);
  assert.equal(satisfiesVersion("1.1", "(,1.0],[1.2,)"), false);
  assert.equal(satisfiesVersion("1.2", "(,1.0],[1.2,)"), true);
  const p = pack();
  p.mods[1].observed.version = "0.8.13+mc1.21.1";
  p.relationships[0].versionRange = "[0.8.13+mc1.21.1]";
  assert.ok(!codes(p).includes("unknownDependencyVersion"));
});

test("Minecraft and loader mismatches require a known version and loader", () => {
  const p = pack();
  p.mods[0].minecraftConstraints = ["[1.19,1.20)"];
  p.mods[1].observed.loader = "forge";
  assert.ok(codes(p).includes("minecraftMismatch"));
  assert.ok(codes(p).includes("loaderMismatch"));
  assert.ok(!codes(p, {loader: "unknown", mcVersion: null}).includes("loaderMismatch"));
  assert.ok(codes(p, {loader: "unknown", mcVersion: null}).includes("unknownMinecraftVersion"));
  assert.ok(codes(p, {loader: "vanilla", mcVersion: "1.20.1"}).includes("loaderMismatch"));
  p.mods[1].observed.loader = "fabric";
  assert.equal(analyzePackHealth(p, {loader: "quilt", mcVersion: "1.20.1"}, null).findings.find((finding) => finding.code === "loaderMismatch")?.certainty, "possible");
});

test("duplicate IDs and identical archives are distinct evidence", () => {
  const p = pack();
  p.mods[1].observed.providedModIds = ["app"];
  p.mods[1].hashSha256 = p.mods[0].hashSha256;
  assert.ok(codes(p).includes("duplicateId"));
  assert.ok(codes(p).includes("duplicateArchive"));
  p.mods[1].enabled = false;
  assert.ok(!codes(p).includes("duplicateId"));
  assert.ok(!codes(p).includes("duplicateArchive"));
});

test("unreadable archives and incomplete metadata remain separate", () => {
  const p = pack();
  p.mods[0].parseStatus = "parseFailed";
  p.mods[0].parseError = "invalid zip";
  p.mods[0].observed = null;
  p.mods[1].observed.modId = null;
  assert.ok(codes(p).includes("unreadableMetadata"));
  assert.ok(codes(p).includes("incompleteMetadata"));
  p.mods[0].parseStatus = "missingManifest";
  assert.ok(!codes(p).includes("unreadableMetadata"));
});

test("declared conflicts apply only to installed versions within the range", () => {
  const p = pack();
  p.relationships.push({ ...edge("mods/app.jar", "library", "incompatible", "[2.0,3.0)"), targetFilePath: "mods/library.jar", resolution: "installed" });
  assert.ok(codes(p).includes("declaredConflict"));
  p.mods[1].observed.version = "3.0.0";
  p.relationships[0].versionRange = "*";
  assert.ok(!codes(p).includes("declaredConflict"));
});

test("a mod is not called unused merely because its ID ends in core or library", () => {
  const p = pack();
  p.relationships = [];
  p.mods[1].observed.modId = "ferritecore";
  p.mods[1].observed.name = "Ferrite Core";
  assert.ok(!codes(p).includes("possibleOrphan"));
  p.mods[1].observed.modId = "examplelibrary";
  assert.ok(!codes(p).includes("possibleOrphan"));
});

test("updates require exact confirmed match and matching installed version", () => {
  const p = pack();
  const update = { checkedAt: "2026-09-27", rows: [{ filePath: "mods/app.jar", status: "updateAvailable", matchConfidence: "exact", confirmed: true, latestVersion: "1.1.0", currentVersion: "1.0.0", source: "Modrinth", projectUrl: "https://modrinth.com/mod/app" }] };
  assert.ok(codes(p, instance, update).includes("compatibleUpdate"));
  update.rows[0].matchConfidence = "candidate";
  assert.ok(!codes(p, instance, update).includes("compatibleUpdate"));
  update.rows[0].matchConfidence = "exact";
  update.rows[0].currentVersion = "0.9.0";
  assert.ok(!codes(p, instance, update).includes("compatibleUpdate"));
  update.rows[0].currentVersion = null;
  assert.ok(!codes(p, instance, update).includes("compatibleUpdate"));
});

test("ambiguous dependency and unsupported conflict ranges remain uncertain", () => {
  const p = pack();
  p.relationships.push(edge("mods/app.jar", "ambiguous"));
  p.relationships.at(-1).resolution = "ambiguous";
  p.relationships.push({ ...edge("mods/app.jar", "library", "conflicting", "${unknown}"), targetFilePath: "mods/library.jar", resolution: "installed" });
  const findings = analyzePackHealth(p, instance, null).findings;
  assert.equal(findings.find((finding) => finding.code === "ambiguousDependency")?.certainty, "possible");
  assert.equal(findings.find((finding) => finding.code === "unknownConflictRange")?.certainty, "unknown");
  assert.ok(!findings.some((finding) => finding.code === "declaredConflict"));
});

test("full archive integrity reports override metadata parse errors and ignore disabled files", () => {
  const p = pack();
  p.mods[0].parseStatus = "parseFailed";
  p.mods[0].parseError = "bad archive";
  const issues = [{ filePath: "mods/app.jar", message: "CRC mismatch" }];
  assert.ok(analyzePackHealth(p, instance, null, issues).findings.some((finding) => finding.code === "corruptArchive"));
  assert.ok(!analyzePackHealth(p, instance, null, issues).findings.some((finding) => finding.code === "unreadableMetadata"));
  p.mods[0].enabled = false;
  assert.ok(!analyzePackHealth(p, instance, null, issues).findings.some((finding) => finding.code === "corruptArchive"));
});

test("side-scoped declarations and provided IDs do not create definitive incompatibilities", () => {
  const p = pack();
  p.relationships[0].side = "server";
  p.mods[1].observed.version = "3.0.0";
  assert.equal(analyzePackHealth(p, instance, null).findings.find((finding) => finding.code === "possibleDependencyVersion")?.certainty, "possible");
  p.relationships[0].side = null;
  p.relationships[0].targetModId = "library_alias";
  p.mods[1].observed.providedModIds = ["library_alias"];
  assert.ok(codes(p).includes("unknownDependencyVersion"));
  assert.ok(!codes(p).includes("dependencyVersion"));
  p.relationships.push({ ...edge("mods/app.jar", "library_alias", "conflicting", "[2,4)"), targetFilePath: "mods/library.jar", resolution: "installed" });
  assert.ok(codes(p).includes("unknownConflictRange"));
  assert.ok(!codes(p).includes("declaredConflict"));
});

test("side-scoped missing dependency is a warning until instance side is known", () => {
  const p = pack();
  p.relationships = [edge("mods/app.jar", "serverlib")];
  p.relationships[0].side = "server";
  const finding = analyzePackHealth(p, instance, null).findings.find((item) => item.code === "sideScopedDependency");
  assert.equal(finding?.certainty, "possible");
  assert.equal(finding?.severity, "warning");
  assert.ok(!codes(p).includes("missingDependency"));
});
