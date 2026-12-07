import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { createWorkerPauseGate } from "../src/store/worker-pause.ts";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const { create } = require("zustand");
const instance = { id: "pack-1", name: "Test Pack", loader: "neoforge", mcVersion: "1.21.1" };

function createJob(api) {
  const source = readFileSync(new URL("../src/store/pack-health-job.ts", import.meta.url), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  const modules = { zustand: { create }, "@/lib/api": { api }, "@/lib/pack-health": { analyzePackHealth: () => ({ checkedMods: 1, findings: [] }) }, "@/lib/pack-history": { snapshotMods: () => [] }, "@/store/worker-pause": { createWorkerPauseGate }, "@/store/worker-scheduler": { routeWorker: ({ start }) => start(), workerResources: () => [] } };
  runInNewContext(code, { exports, require: (id) => modules[id] });
  const saved = [];
  const queryClient = { setQueryData: (key, value) => saved.push({ key, value }) };
  return { ...exports, queryClient, saved };
}

async function waitForCompletion(store) {
  for (let attempt = 0; attempt < 30; attempt++) {
    if (store.getState().status !== "running") return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error("Pack Health job did not finish");
}

test("health refresh saves and publishes the result after all checks", async () => {
  const calls = [];
  const job = createJob({
    mods: {
      truth: async () => { calls.push("truth"); return { mods: [] }; },
      healthIntegrity: async () => { calls.push("integrity"); return []; },
      healthSave: async (instanceId, result) => { calls.push("save"); return { instanceId, checkedAt: "2026-10-21T00:00:00Z", result }; },
      saveHealthyState: async (instanceId, mods) => { calls.push("healthy"); return { instanceId, savedAt: "2026-10-21T00:00:00Z", mods }; },
    },
    updates: { latest: async () => { calls.push("updates"); return null; } },
    crash: { latestReport: async () => { calls.push("crash"); return null; } },
  });

  assert.equal(job.startPackHealthJob(instance, job.queryClient), true);
  assert.equal(job.startPackHealthJob(instance, job.queryClient), false);
  await waitForCompletion(job.usePackHealthJob);
  assert.equal(job.usePackHealthJob.getState().status, "success");
  assert.equal(job.usePackHealthJob.getState().completed, 5);
  assert.deepEqual(calls, ["truth", "integrity", "updates", "crash", "save", "healthy"]);
  assert.deepEqual([...job.saved[0].key], ["pack-health-saved", "pack-1"]);
  assert.deepEqual([...job.saved[1].key], ["pack-health", "pack-1", "neoforge", "1.21.1"]);
});

test("cancel stops after the current check and keeps the previous health result", async () => {
  let finishTruth;
  let integrityCalls = 0;
  const job = createJob({
    mods: {
      truth: () => new Promise((resolve) => { finishTruth = resolve; }),
      healthIntegrity: async () => { integrityCalls++; return []; },
    },
    updates: { latest: async () => null },
  });

  job.startPackHealthJob(instance, job.queryClient);
  job.usePackHealthJob.getState().cancel();
  finishTruth({ mods: [] });
  await waitForCompletion(job.usePackHealthJob);
  assert.equal(job.usePackHealthJob.getState().status, "cancelled");
  assert.equal(integrityCalls, 0);
  assert.equal(job.saved.length, 0);
});

test("pause waits before the next health check and resume continues", async () => {
  let finishTruth;
  let integrityCalls = 0;
  const job = createJob({
    mods: {
      truth: () => new Promise((resolve) => { finishTruth = resolve; }),
      healthIntegrity: async () => { integrityCalls++; return []; },
      healthSave: async (instanceId, result) => ({ instanceId, checkedAt: "2026-10-21T00:00:00Z", result }),
      saveHealthyState: async () => null,
    },
    updates: { latest: async () => null },
  });
  job.startPackHealthJob(instance, job.queryClient);
  job.usePackHealthJob.getState().pause();
  finishTruth({ mods: [] });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(job.usePackHealthJob.getState().paused, true);
  assert.equal(integrityCalls, 0);
  job.usePackHealthJob.getState().resume();
  await waitForCompletion(job.usePackHealthJob);
  assert.equal(integrityCalls, 1);
  assert.equal(job.usePackHealthJob.getState().status, "success");
});
