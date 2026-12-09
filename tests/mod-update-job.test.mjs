import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const { create } = require("zustand");
const instance = { id: "pack", name: "Pack", loader: "neoforge", mcVersion: "1.21.1" };

function loadJob(api) {
  const source = readFileSync(new URL("../src/store/mod-update-job.ts", import.meta.url), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  let active = null;
  const modules = {
    zustand: { create },
    "@/lib/api": { api },
    "@/lib/change-plan": { changeFindings: () => [] },
    "@/store/mod-change-job-lock": {
      acquireModChangeJob: () => {
        if (active) return false;
        active = "update";
        return true;
      },
      releaseModChangeJob: () => { active = null; },
      useModChangeJobLock: { getState: () => ({ activeJob: active }) },
    },
    "@/store/worker-scheduler": { routeWorker: ({ start }) => start(), workerResources: () => [] },
    "@/store/worker-pause": { createWorkerPauseGate: () => ({ wait: async () => {}, resume: () => {} }) },
  };
  const exports = {};
  runInNewContext(code, { exports, require: (id) => modules[id], crypto, setTimeout });
  return exports;
}

const item = (key, group, oldFilePath, newFilePath) => ({
  key, group, name: key, fromVersion: "1", toVersion: "2", versionType: "release", reason: null, isNew: !oldFilePath,
  request: { kind: oldFilePath ? "update" : "add", instanceId: "pack", targetModId: oldFilePath ? key : null, sourcePath: `/tmp/${key}.jar` },
  plan: { oldFilePath, newFilePath },
});

async function finished(store) {
  for (let i = 0; i < 500 && store.getState().status === "running"; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

test("a failure inside a group restores the group's earlier installs, newest first", async () => {
  const restored = [];
  const applied = [];
  const api = {
    changes: {
      preview: async (request) => ({ id: request.targetModId ?? "konfig", oldFilePath: request.targetModId ? `mods/${request.targetModId}.jar` : null, newFilePath: `mods/${request.targetModId ?? "konfig"}-2.jar` }),
      apply: async (planId) => {
        if (planId === "sodium") throw new Error("disk full");
        applied.push(planId);
        return { backupId: `backup-${planId}`, verified: true, modFile: null };
      },
      restore: async (_instanceId, backupId) => { restored.push(backupId); return { verified: true, warnings: [] }; },
      discard: async () => {},
      discardPrefetch: async () => {},
    },
    updates: { saveCheck: async () => {}, log: async () => {} },
  };
  const job = loadJob(api);
  const resolution = {
    items: [
      item("reeses", 0, "mods/reeses.jar", "mods/reeses-2.jar"),
      item("konfig", 0, null, "mods/konfig-2.jar"),
      item("sodium", 0, "mods/sodium.jar", "mods/sodium-2.jar"),
      item("other", 1, "mods/other.jar", "mods/other-2.jar"),
    ],
    blocked: new Map(),
  };
  const queryClient = { invalidateQueries: async () => {} };

  assert.equal(job.startModUpdateJob(resolution, [], instance, queryClient), true);
  await finished(job.useModUpdateJob);

  assert.deepEqual(restored, ["backup-konfig", "backup-reeses"]);
  assert.deepEqual(applied, ["reeses", "konfig", "other"]);
  const state = job.useModUpdateJob.getState();
  assert.equal(state.completed, 1);
  assert.deepEqual(state.failures.map((failure) => failure.name), ["reeses", "konfig", "sodium"]);
  assert.match(state.failures[2].reason, /disk full\. Rolled back/);
});

test("a confirmed install runs in the background and never deletes the attached jar", async () => {
  const applied = [];
  const discarded = [];
  const api = {
    changes: {
      preview: async (request) => ({ id: request.suggestionId, oldFilePath: null, newFilePath: "mods/lite.jar" }),
      apply: async (planId) => { applied.push(planId); return { backupId: "backup", verified: true, modFile: null }; },
      restore: async () => ({ verified: true, warnings: [] }),
      discard: async () => {},
      discardPrefetch: async (path) => { discarded.push(path); },
    },
    updates: { saveCheck: async () => { throw new Error("must not rewrite the update check"); }, log: async () => {} },
  };
  const job = loadJob(api);
  const request = { kind: "add", instanceId: "pack", suggestionId: "lite", sourcePath: "C:/Downloads/lite.jar" };

  assert.equal(job.startModInstallJob([{ request, name: "Liteminer", version: "4.7.2" }], instance, { invalidateQueries: async () => {} }), true);
  assert.equal(job.useModUpdateJob.getState().mode, "install");
  await finished(job.useModUpdateJob);

  assert.deepEqual(applied, ["lite"]);
  assert.deepEqual(discarded, []);
  assert.equal(job.useModUpdateJob.getState().status, "success");
});

test("a suggestion install plans inside the job and reports a build that cannot be used", async () => {
  const api = { changes: { discardPrefetch: async () => {} }, updates: { log: async () => {}, saveCheck: async () => {} } };
  const job = loadJob(api);
  const started = job.startSuggestionInstallJob("Liteminer", instance, { invalidateQueries: async () => {} },
    async (onProgress) => { onProgress("Liteminer 4.6"); return { items: [], blocked: new Map([[0, "No Liteminer build for neoforge 1.21.1 was found on Modrinth."]]) }; });

  assert.equal(started, true);
  await finished(job.useModUpdateJob);
  const state = job.useModUpdateJob.getState();
  assert.equal(state.status, "error");
  assert.deepEqual(state.failures.map((failure) => failure.name), ["Liteminer"]);
});
