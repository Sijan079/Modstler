import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const { create } = require("zustand");

function createJob({ failConfigs = false } = {}) {
  const lock = create(() => ({ activeJob: null, currentMod: "" }));
  let scans = 0;
  const api = {
    mods: { scan: async () => { scans++; return []; }, cancelScan: async () => {} },
    packs: { scan: async () => [] },
    configs: { scanTree: async () => { if (failConfigs) throw new Error("Config folder unavailable"); return []; } },
  };
  const acquireModChangeJob = (kind) => {
    if (lock.getState().activeJob) return false;
    lock.setState({ activeJob: kind, currentMod: "" });
    return true;
  };
  const releaseModChangeJob = (kind) => {
    if (lock.getState().activeJob === kind) lock.setState({ activeJob: null, currentMod: "" });
  };
  const source = readFileSync(new URL("../src/store/instance-load-job.ts", import.meta.url), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  const modules = {
    "@tauri-apps/api/event": { listen: async () => () => {} },
    zustand: { create },
    "@/lib/api": { api },
    "@/lib/instance-paths": { getResolvedConfigPath: () => "config" },
    "@/store/pack-health-job": { startPackHealthJob: () => true },
    "@/store/mod-change-job-lock": { acquireModChangeJob, releaseModChangeJob, useModChangeJobLock: lock },
    "@/store/worker-scheduler": { routeWorker: ({ start }) => start(), workerResources: () => [] },
  };
  runInNewContext(code, { exports, require: (id) => modules[id], crypto: { randomUUID: () => "test-job" } });
  return { ...exports, acquireModChangeJob, releaseModChangeJob, lock, get scans() { return scans; } };
}

const instance = { id: "instance-1", name: "Test Pack", gameDir: "C:\\TestPack" };
const queryClient = { invalidateQueries: async () => {} };

async function waitForCompletion(store) {
  for (let attempt = 0; attempt < 30; attempt++) {
    if (store.getState().status !== "running") return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error("Instance load did not finish");
}

test("instance load completes all scans and releases the mod slot", async () => {
  const job = createJob();
  assert.equal(job.startInstanceLoadJob(instance, false, queryClient), true);
  await waitForCompletion(job.useInstanceLoadJob);
  assert.equal(job.useInstanceLoadJob.getState().status, "success");
  assert.equal(job.useInstanceLoadJob.getState().completed, 5);
  assert.equal(job.scans, 1);
  assert.equal(job.lock.getState().activeJob, null);
});

test("instance load waits for another mod change and can be canceled while waiting", async () => {
  const job = createJob();
  job.acquireModChangeJob("scan");
  job.startInstanceLoadJob(instance, false, queryClient);
  assert.equal(job.useInstanceLoadJob.getState().waiting, true);
  job.useInstanceLoadJob.getState().cancel();
  await waitForCompletion(job.useInstanceLoadJob);
  assert.equal(job.useInstanceLoadJob.getState().status, "cancelled");
  assert.equal(job.scans, 0);
  job.releaseModChangeJob("scan");
});

test("instance load starts after the active mod change releases its slot", async () => {
  const job = createJob();
  job.acquireModChangeJob("scan");
  job.startInstanceLoadJob(instance, false, queryClient);
  assert.equal(job.scans, 0);
  job.releaseModChangeJob("scan");
  await waitForCompletion(job.useInstanceLoadJob);
  assert.equal(job.useInstanceLoadJob.getState().status, "success");
  assert.equal(job.scans, 1);
});

test("instance load reports a failed folder scan without hiding completed work", async () => {
  const job = createJob({ failConfigs: true });
  job.startInstanceLoadJob(instance, false, queryClient);
  await waitForCompletion(job.useInstanceLoadJob);
  assert.equal(job.useInstanceLoadJob.getState().status, "error");
  assert.match(job.useInstanceLoadJob.getState().error, /Configs: Error: Config folder unavailable/);
  assert.equal(job.useInstanceLoadJob.getState().completed, 5);
  assert.equal(job.lock.getState().activeJob, null);
});
