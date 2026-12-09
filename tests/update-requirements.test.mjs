import assert from "node:assert/strict";
import { test } from "node:test";
import { canReplaceArtifact, combinedTruth, resolveFixes, resolveUpdates, unmetRequirements } from "../src/lib/update-requirements.ts";

const meta = (modId, version, deps = {}) => ({
  name: modId, version, authors: [], modrinthUrl: null, loader: "neoforge", side: "both", modId, providedModIds: [],
  installedModrinthVersionId: null, customized: false, nameIsFallback: false,
  dependencies: Object.entries(deps).map(([id, range]) => ({ modId: id, versionRange: range, kind: "required", side: null })),
});

function pack(entries) {
  const mods = entries.map(([path, metadata]) => ({
    fileName: path.split("/").pop(), filePath: path, enabled: true, hashSha256: path, manifestPath: "m", parseStatus: "parsed",
    parseError: null, observed: metadata, minecraftConstraints: [], providerEnrichment: null, userAnnotation: null,
  }));
  const byId = new Map(mods.map((mod) => [mod.observed.modId, mod.filePath]));
  const relationships = mods.flatMap((mod) => mod.observed.dependencies.map((dep) => ({
    sourceFilePath: mod.filePath, targetModId: dep.modId, targetFilePath: byId.get(dep.modId) ?? null, kind: "required",
    versionRange: dep.versionRange, side: null, manifestPath: "m", resolution: byId.has(dep.modId) ? "installed" : "missing",
  })));
  return { instanceId: "pack", mods, relationships };
}

const modFile = (id, path, metadata, project) => ({
  id, instanceId: "pack", fileName: path.split("/").pop(), filePath: path, enabled: true, hashSha256: null, sourceUrl: null,
  installedAt: "", toBeDeleted: false, categories: [], relatedMods: [],
  metadata: { ...metadata, modrinthUrl: project ? `https://modrinth.com/project/${project}` : null },
});

function harness(base, mods, catalog, downloads) {
  const released = [];
  const found = [];
  const io = {
    async prepare(request, candidate) {
      const target = mods.find((mod) => mod.id === request.targetModId);
      const plan = {
        id: candidate.url, kind: request.kind, instanceId: "pack", oldFilePath: target?.filePath ?? null,
        newFilePath: `mods/${candidate.fileName}`, sourceSha256: candidate.url, candidate: downloads[candidate.url],
        truth: base, directDependents: [], transitiveDependents: [], backupPath: null,
      };
      return { request: { ...request, sourcePath: `/tmp/${candidate.fileName}`, downloadUrl: null }, plan };
    },
    async release(request) { released.push(request.sourcePath); },
    async findVersions(modId, projectId) { found.push([modId, projectId]); return catalog[projectId ?? modId] ?? null; },
  };
  return { io, released, found };
}

const option = (url, versionNumber, versionType = "release") => ({
  versionId: url, versionNumber, versionType, downloadUrl: url, fileName: `${url}.jar`, expectedSha256: null, releaseDate: "",
});

test("an update pinned to a newer dependency pulls in that dependency and re-pins its other dependents", async () => {
  const sodium = meta("sodium", "0.8.13");
  const reeses = meta("reeses", "2.2.4", { sodium: "[0.8.13]" });
  const extra = meta("extra", "0.6.0", { sodium: "[0.8.13]" });
  const base = pack([["mods/sodium.jar", sodium], ["mods/reeses.jar", reeses], ["mods/extra.jar", extra]]);
  const mods = [modFile("s", "mods/sodium.jar", sodium, "sodium"), modFile("r", "mods/reeses.jar", reeses, "reeses"), modFile("e", "mods/extra.jar", extra, "extra")];
  const downloads = {
    "reeses-new": meta("reeses", "2.2.6", { sodium: "[0.8.14-beta.3]" }),
    "sodium-b4": meta("sodium", "0.8.14-beta.4"),
    "sodium-b3": meta("sodium", "0.8.14-beta.3"),
    "extra-new": meta("extra", "0.6.1", { sodium: "[0.8.14-beta.3]" }),
  };
  const catalog = {
    sodium: { projectId: "sodium", title: "Sodium", versions: [option("sodium-b4", "0.8.14-beta.4", "beta"), option("sodium-b3", "0.8.14-beta.3", "beta")] },
    extra: { projectId: "extra", title: "Sodium Extra", versions: [option("extra-new", "0.6.1")] },
  };
  const { io, released } = harness(base, mods, catalog, downloads);
  const row = { itemId: "r", fileName: "reeses.jar", currentVersion: "2.2.4", latestVersion: "2.2.6", latestVersionId: "v", latestFile: { url: "reeses-new", fileName: "reeses-new.jar", sha256: null } };

  const { items, blocked } = await resolveUpdates({ id: "pack", loader: "neoforge", mcVersion: "1.21.1" }, [row], mods, io);

  assert.equal(blocked.size, 0);
  assert.deepEqual(items.map((item) => [item.key, item.toVersion, item.versionType]), [
    ["r", "2.2.6", "release"], ["s", "0.8.14-beta.3", "beta"], ["e", "0.6.1", "release"],
  ]);
  assert.ok(items.every((item) => item.group === items[0].group));
  // 0.8.14-beta.4 is outside the pinned range by its version number alone, so it is never downloaded.
  assert.deepEqual(released, []);
});

test("a missing library is added as a new mod", async () => {
  const liteminer = meta("liteminer", "1.0.3");
  const base = pack([["mods/liteminer.jar", liteminer]]);
  const mods = [modFile("l", "mods/liteminer.jar", liteminer, "liteminer")];
  const downloads = { "liteminer-new": meta("liteminer", "4.7.2", { konfig: null }), "konfig-1": meta("konfig", "1.0") };
  const catalog = { konfig: { projectId: "konfig", title: "Konfig", versions: [option("konfig-1", "1.0")] } };
  const { io } = harness(base, mods, catalog, downloads);
  const row = { itemId: "l", fileName: "liteminer.jar", currentVersion: "1.0.3", latestVersion: "4.7.2", latestVersionId: "v", latestFile: { url: "liteminer-new", fileName: "liteminer-new.jar", sha256: null } };

  const { items, blocked } = await resolveUpdates({ id: "pack", loader: "neoforge", mcVersion: "1.21.1" }, [row], mods, io);

  assert.equal(blocked.size, 0);
  assert.equal(items[1].isNew, true);
  assert.equal(items[1].request.kind, "add");
  assert.equal(items[1].reason, "Needed by liteminer");
});

test("an update whose requirement cannot be met is blocked with a reason", async () => {
  const liteminer = meta("liteminer", "1.0.3");
  const base = pack([["mods/liteminer.jar", liteminer]]);
  const mods = [modFile("l", "mods/liteminer.jar", liteminer, "liteminer")];
  const downloads = { "liteminer-new": meta("liteminer", "4.7.2", { konfig: null }) };
  const { io } = harness(base, mods, {}, downloads);
  const row = { itemId: "l", fileName: "liteminer.jar", currentVersion: "1.0.3", latestVersion: "4.7.2", latestVersionId: "v", latestFile: { url: "liteminer-new", fileName: "liteminer-new.jar", sha256: null } };

  const { blocked } = await resolveUpdates({ id: "pack", loader: "neoforge", mcVersion: "1.21.1" }, [row], mods, io);

  assert.match(blocked.get(0), /needs konfig; no compatible download/);
});

const sodiumFamily = () => {
  const sodium = meta("sodium", "0.8.13");
  const reeses = meta("reeses", "2.2.4", { sodium: "[0.8.13]" });
  const extra = meta("sodium_extra", "0.6.0", { sodium: "[0.8.13]" });
  const base = pack([["mods/sodium.jar", sodium], ["mods/reeses.jar", reeses], ["mods/extra.jar", extra]]);
  const downloads = {
    "reeses-new": meta("reeses", "2.2.6", { sodium: "[0.8.14-beta.3]" }),
    "sodium-b3": meta("sodium", "0.8.14-beta.3"),
    "extra-new": meta("sodium_extra", "0.6.1", { sodium: "[0.8.14-beta.3]" }),
  };
  const catalog = {
    sodium: { projectId: "sodium", title: "Sodium", versions: [option("sodium-b3", "0.8.14-beta.3", "beta")] },
    "extra-proj": { projectId: "extra-proj", title: "Sodium Extra", versions: [option("extra-new", "0.6.1")] },
  };
  const row = (itemId, url, version) => ({ itemId, fileName: `${url}.jar`, currentVersion: "old", latestVersion: version, latestVersionId: url, latestFile: { url, fileName: `${url}.jar`, sha256: null } });
  return { sodium, reeses, extra, base, downloads, catalog, row };
};

test("a dependent with no saved Modrinth link is found through the update check's project", async () => {
  const { sodium, reeses, extra, base, downloads, catalog, row } = sodiumFamily();
  const mods = [modFile("s", "mods/sodium.jar", sodium, "sodium"), modFile("r", "mods/reeses.jar", reeses, "reeses"), modFile("e", "mods/extra.jar", extra, null)];
  const { io, found } = harness(base, mods, catalog, downloads);

  const { items, blocked } = await resolveUpdates({ id: "pack", loader: "neoforge", mcVersion: "1.21.1" }, [row("r", "reeses-new", "2.2.6")], mods, io, () => {}, new Map([["e", "extra-proj"]]));

  assert.equal(blocked.size, 0);
  assert.deepEqual(found.at(-1), ["sodium_extra", "extra-proj"]);
  assert.deepEqual(items.map((item) => item.key), ["r", "s", "e"]);
});

test("two selected updates needing the same new dependency share one download and one group", async () => {
  const { sodium, reeses, extra, base, downloads, catalog, row } = sodiumFamily();
  const mods = [modFile("s", "mods/sodium.jar", sodium, "sodium"), modFile("r", "mods/reeses.jar", reeses, "reeses"), modFile("e", "mods/extra.jar", extra, "extra-proj")];
  const { io } = harness(base, mods, catalog, downloads);

  const { items, blocked } = await resolveUpdates({ id: "pack", loader: "neoforge", mcVersion: "1.21.1" }, [row("r", "reeses-new", "2.2.6"), row("e", "extra-new", "0.6.1")], mods, io);

  assert.equal(blocked.size, 0);
  assert.deepEqual(items.map((item) => item.key).sort(), ["e", "r", "s"]);
  assert.equal(new Set(items.map((item) => item.group)).size, 1);
});

const instance = { id: "pack", loader: "neoforge", mcVersion: "1.21.1" };

test("fixing a missing requirement adds it and leaves other existing problems alone", async () => {
  const liteminer = meta("liteminer", "4.7.2", { konfig: null });
  const other = meta("other", "1.0", { absent: null });
  const base = pack([["mods/liteminer.jar", liteminer], ["mods/other.jar", other]]);
  const mods = [modFile("l", "mods/liteminer.jar", liteminer, "liteminer"), modFile("o", "mods/other.jar", other, "other")];
  const downloads = { "konfig-1": meta("konfig", "1.0") };
  const catalog = { konfig: { projectId: "konfig", title: "Konfig", versions: [option("konfig-1", "1.0")] }, absent: { projectId: "absent", title: "Absent", versions: [option("konfig-1", "1.0")] } };
  const { io, found } = harness(base, mods, catalog, downloads);

  const { items, blocked } = await resolveFixes(instance, base, [{ kind: "requirement", key: "liteminer>konfig", dependentPath: "mods/liteminer.jar" }], mods, io);

  assert.equal(blocked.size, 0);
  assert.deepEqual(items.map((item) => [item.key, item.isNew, item.reason]), [["new:konfig", true, "Needed by liteminer"]]);
  assert.ok(!found.some(([modId]) => modId === "absent"));
  const after = unmetRequirements(combinedTruth(base, items.map((item) => item.plan))).map((item) => item.key);
  assert.deepEqual(after, ["other>absent"]);
});

test("fixing a pinned version moves the dependency into range and re-pins its other dependents", async () => {
  const sodium = meta("sodium", "0.8.13");
  const reeses = meta("reeses", "2.2.6", { sodium: "[0.8.14-beta.3]" });
  const extra = meta("extra", "0.6.0", { sodium: "[0.8.13]" });
  const base = pack([["mods/sodium.jar", sodium], ["mods/reeses.jar", reeses], ["mods/extra.jar", extra]]);
  const mods = [modFile("s", "mods/sodium.jar", sodium, "sodium"), modFile("r", "mods/reeses.jar", reeses, "reeses"), modFile("e", "mods/extra.jar", extra, "extra")];
  const downloads = { "sodium-b3": meta("sodium", "0.8.14-beta.3"), "extra-new": meta("extra", "0.6.1", { sodium: "[0.8.14-beta.3]" }) };
  const catalog = {
    sodium: { projectId: "sodium", title: "Sodium", versions: [option("sodium-b3", "0.8.14-beta.3", "beta")] },
    extra: { projectId: "extra", title: "Sodium Extra", versions: [option("extra-new", "0.6.1")] },
  };
  const { io } = harness(base, mods, catalog, downloads);

  const { items, blocked } = await resolveFixes(instance, base, [{ kind: "requirement", key: "reeses>sodium", dependentPath: "mods/reeses.jar" }], mods, io);

  assert.equal(blocked.size, 0);
  assert.deepEqual(items.map((item) => [item.key, item.toVersion]), [["s", "0.8.14-beta.3"], ["e", "0.6.1"]]);
  assert.equal(new Set(items.map((item) => item.group)).size, 1);
  assert.deepEqual(unmetRequirements(combinedTruth(base, items.map((item) => item.plan))), []);
});

test("a mod built for another loader is swapped for a compatible build, or blocked with a reason", async () => {
  const wrong = { ...meta("jei", "1.0"), loader: "fabric" };
  const base = pack([["mods/jei.jar", wrong]]);
  const mods = [modFile("j", "mods/jei.jar", wrong, "jei")];
  const downloads = { "jei-neo": meta("jei", "1.1") };
  const { io } = harness(base, mods, { jei: { projectId: "jei", title: "JEI", versions: [option("jei-neo", "1.1")] } }, downloads);

  const fixed = await resolveFixes(instance, base, [{ kind: "replace", filePath: "mods/jei.jar" }], mods, io);
  assert.deepEqual(fixed.items.map((item) => [item.key, item.toVersion]), [["j", "1.1"]]);

  const { io: emptyIo } = harness(base, mods, {}, downloads);
  const missing = await resolveFixes(instance, base, [{ kind: "replace", filePath: "mods/jei.jar" }], mods, emptyIo);
  assert.match(missing.blocked.get(0), /No jei build for neoforge 1.21.1 was found/);
});

test("two fixes needing the same missing library install it once, in one group", async () => {
  const a = meta("a", "1.0", { konfig: null });
  const b = meta("b", "1.0", { konfig: null });
  const base = pack([["mods/a.jar", a], ["mods/b.jar", b]]);
  const mods = [modFile("a", "mods/a.jar", a, "a"), modFile("b", "mods/b.jar", b, "b")];
  const { io } = harness(base, mods, { konfig: { projectId: "konfig", title: "Konfig", versions: [option("konfig-1", "1.0")] } }, { "konfig-1": meta("konfig", "1.0") });

  const { items, blocked } = await resolveFixes(instance, base, [
    { kind: "requirement", key: "a>konfig", dependentPath: "mods/a.jar" },
    { kind: "requirement", key: "b>konfig", dependentPath: "mods/b.jar" },
  ], mods, io);

  assert.equal(blocked.size, 0);
  assert.equal(items.length, 1);
  assert.deepEqual(unmetRequirements(combinedTruth(base, items.map((item) => item.plan))), []);
});

test("a client-side version pin on the new build pulls in the pinned dependency", async () => {
  const sodium = meta("sodium", "0.6.13");
  const extra = { ...meta("sodium_extra", "0.6.0", { sodium: "[0.6.0,)" }), loader: "neoforge" };
  const base = pack([["mods/sodium.jar", sodium], ["mods/extra.jar", extra]]);
  base.relationships.forEach((edge) => { edge.side = "client"; });
  const mods = [modFile("s", "mods/sodium.jar", sodium, "sodium"), modFile("e", "mods/extra.jar", extra, "extra")];
  const downloads = { "extra-new": meta("sodium_extra", "0.9.5", { sodium: "[0.8.13]" }), "sodium-b": meta("sodium", "0.8.14-beta.1"), "sodium-13": meta("sodium", "0.8.13") };
  downloads["extra-new"].dependencies.forEach((dependency) => { dependency.side = "client"; });
  const catalog = {
    extra: { projectId: "extra", title: "Sodium Extra", versions: [option("extra-new", "0.9.5")] },
    sodium: { projectId: "sodium", title: "Sodium", versions: [option("sodium-b", "0.8.14-beta.1", "beta"), option("sodium-13", "0.8.13")] },
  };
  const { io, released } = harness(base, mods, catalog, downloads);

  const { items, blocked } = await resolveFixes(instance, base, [{ kind: "replace", filePath: "mods/extra.jar" }], mods, io);

  assert.equal(blocked.size, 0);
  assert.deepEqual(items.map((item) => [item.key, item.toVersion]), [["e", "0.9.5"], ["s", "0.8.13"]]);
  assert.deepEqual(released, []);
});

test("a build swap is refused when every candidate still targets another Minecraft version", async () => {
  const jei = { ...meta("jei", "19.39"), loader: "neoforge" };
  const base = pack([["mods/jei.jar", jei]]);
  base.mods[0].minecraftConstraints = ["[1.20, 1.20.4]"];
  const mods = [modFile("j", "mods/jei.jar", jei, "jei")];
  const { io, released } = harness(base, mods, { jei: { projectId: "jei", title: "JEI", versions: [option("jei-new", "19.76")] } }, { "jei-new": meta("jei", "19.76", { minecraft: "[1.20, 1.20.4]" }) });

  const { items, blocked } = await resolveFixes(instance, base, [{ kind: "replace", filePath: "mods/jei.jar" }], mods, io);

  assert.equal(items.length, 0);
  assert.match(blocked.get(0), /still declares another Minecraft version/);
  assert.deepEqual(released, ["/tmp/jei-new.jar"]);
});

test("installing a new project adds it with the libraries it requires, preferring a stable release", async () => {
  const base = pack([]);
  const downloads = { "lite-beta": meta("liteminer", "4.8-beta"), "lite": meta("liteminer", "4.7.2", { konfig: null }), "konfig-1": meta("konfig", "1.0") };
  const catalog = {
    liteminer: { projectId: "liteminer", title: "Liteminer", versions: [option("lite-beta", "4.8-beta", "beta"), option("lite", "4.7.2")] },
    konfig: { projectId: "konfig", title: "Konfig", versions: [option("konfig-1", "1.0")] },
  };
  const { io } = harness(base, [], catalog, downloads);

  const { items, blocked } = await resolveFixes(instance, base, [{ kind: "add", projectId: "liteminer", slug: "liteminer", title: "Liteminer" }], [], io);

  assert.equal(blocked.size, 0);
  assert.deepEqual(items.map((item) => [item.key, item.toVersion, item.isNew, item.reason]), [
    ["new:liteminer", "4.7.2", true, null],
    ["new:konfig", "1.0", true, "Needed by liteminer"],
  ]);
  assert.equal(new Set(items.map((item) => item.group)).size, 1);
});

test("installing a suggestion keeps the picked version and adds a missing library once", async () => {
  const base = pack([]);
  const downloads = { "lite-old": meta("liteminer", "4.6", { konfig: null }), "lite": meta("liteminer", "4.7.2", { konfig: null }), "konfig-1": meta("konfig", "1.0") };
  const catalog = {
    liteminer: { projectId: "liteminer", title: "Liteminer", versions: [option("lite", "4.7.2"), option("lite-old", "4.6")] },
    konfig: { projectId: "konfig", title: "Konfig", versions: [option("konfig-1", "1.0")] },
  };
  const { io } = harness(base, [], catalog, downloads);

  const { items, blocked } = await resolveFixes(instance, base, [{ kind: "add", projectId: null, slug: "liteminer", title: "Liteminer", versionId: "lite-old", suggestionId: "s1" }], [], io);

  assert.equal(blocked.size, 0);
  assert.deepEqual(items.map((item) => [item.key, item.toVersion, item.request.suggestionId ?? null]), [
    ["new:liteminer", "4.6", "s1"],
    ["new:konfig", "1.0", null],
  ]);
});

test("only an exact, provider-confirmed match can be updated", () => {
  const row = {
    status: "updateAvailable", latestFile: { url: "https://cdn.modrinth.com/x.jar" }, latestVersionId: "v2",
    projectId: "alpha", matchConfidence: "exact", confirmed: true, itemType: "mod",
  };
  assert.equal(canReplaceArtifact(row), true);
  assert.equal(canReplaceArtifact({ ...row, confirmed: false }), false, "a crash link or issue label alone never enables an update");
  assert.equal(canReplaceArtifact({ ...row, matchConfidence: "probable" }), false);
  assert.equal(canReplaceArtifact({ ...row, status: "upToDate" }), false);
  assert.equal(canReplaceArtifact({ ...row, latestFile: null }), false);
  assert.equal(canReplaceArtifact({ ...row, itemType: "resourcepack" }), false);
});
