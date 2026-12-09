import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { proposedTruth, changeFindings, describeApplyFailure } from "../src/lib/change-plan.ts";

const base = JSON.parse(readFileSync(new URL("./fixtures/phase2/pack.json", import.meta.url), "utf8"));
const instance = { loader: "fabric", mcVersion: "1.20.1" };
const plan = (kind, oldFilePath, newFilePath, candidate = null) => ({
  id: "test", kind, instanceId: "pack", oldFilePath, newFilePath,
  sourceSha256: newFilePath ? "candidate-hash" : null, candidate,
  truth: structuredClone(base), directDependents: [], transitiveDependents: [], backupPath: null,
});

test("removing a required library exposes dependent failure before apply", () => {
  const change = plan("remove", "mods/library.jar", null);
  assert.equal(proposedTruth(change).mods.length, 1);
  assert.ok(changeFindings(change, instance).some((finding) => finding.code === "missingDependency"));
});

test("candidate loader, Minecraft and conflict declarations are reviewed", () => {
  const candidate = {
    name: "Candidate", version: "1.0.0", modId: "candidate", providedModIds: [],
    loader: "forge", dependencies: [
      { modId: "minecraft", kind: "required", versionRange: "[1.19,1.20)", side: null },
      { modId: "app", kind: "incompatible", versionRange: "*", side: null },
    ],
  };
  const change = plan("add", null, "mods/candidate.jar", candidate);
  const codes = changeFindings(change, instance).map((finding) => finding.code);
  assert.ok(codes.includes("loaderMismatch"));
  assert.ok(codes.includes("minecraftMismatch"));
  assert.ok(codes.includes("declaredConflict"));
});

test("updating a library reports dependent version break", () => {
  const candidate = { ...base.mods[1].observed, version: "3.0.0" };
  const change = plan("update", "mods/library.jar", "mods/library.jar", candidate);
  assert.ok(changeFindings(change, instance).some((finding) => finding.code === "dependencyVersion"));
});

test("a dependency bundled inside another jar stays satisfied after an unrelated update", () => {
  const change = plan("update", "mods/library.jar", "mods/library.jar", { ...base.mods[1].observed, version: "2.2.0" });
  const edge = (source, targetModId, kind, resolution) => ({ sourceFilePath: source, targetModId, targetFilePath: null, kind, versionRange: null, side: null, manifestPath: "mods.toml", resolution });
  change.truth.mods.push({ ...structuredClone(base.mods[0]), fileName: "bundler.jar", filePath: "mods/bundler.jar", observed: { ...base.mods[0].observed, name: "Bundler", modId: "bundler" } });
  change.truth.relationships.push(
    edge("mods/app.jar", "foundation", "required", "embedded"),
    edge("mods/bundler.jar", "foundation", "embedded", "embedded"),
  );
  assert.ok(!changeFindings(change, instance).some((finding) => finding.code === "missingDependency"));
});

test("same-filename update does not report an unchanged compatibility warning", () => {
  const change = plan("update", "mods/app.jar", "mods/app.jar", { ...base.mods[0].observed });
  change.truth.mods[0].observed.loader = "forge";
  change.candidate.loader = "forge";
  assert.ok(!changeFindings(change, instance).some((finding) => finding.code === "loaderMismatch"));
});

test("apply failures say whether the pack was left unchanged or needs manual recovery", () => {
  const rolledBack = describeApplyFailure("Change failed; rolled-back: Injected failure after backup. Backup ID: abc");
  assert.equal(rolledBack.needsRecovery, false);
  assert.match(rolledBack.headline, /undone/);

  const untouched = describeApplyFailure("Change failed; failed-before-mutation: disk full. Backup ID: abc");
  assert.equal(untouched.needsRecovery, false);
  assert.match(untouched.headline, /unchanged/);

  const broken = describeApplyFailure("Change failed: copy error. Rollback incomplete: restore old: denied. Backup ID: abc");
  assert.equal(broken.needsRecovery, true);
  assert.match(broken.headline, /could not be fully undone/);

  assert.equal(describeApplyFailure("Pack changed since preview; review a new plan").headline, null);
});
