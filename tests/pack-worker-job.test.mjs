import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { createWorkerPauseGate } from "../src/store/worker-pause.ts";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const { create } = require("zustand");
const source = { id: "source", name: "Source" };
const destination = { id: "destination", name: "Destination" };

function createJob(api) {
  const sourceText = readFileSync(new URL("../src/store/pack-worker-job.ts", import.meta.url), "utf8");
  const code = ts.transpileModule(sourceText, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  const modules = { zustand: { create }, "@/lib/api": { api }, "@/lib/instance-paths": { getResolvedPackPath: (instance, type) => `${instance.id}/${type}` }, "@/store/worker-pause": { createWorkerPauseGate }, "@/store/worker-scheduler": { routeWorker: ({ start }) => start(), workerResources: () => [] } };
  runInNewContext(code, { exports, require: (id) => modules[id] });
  const invalidated = [];
  const queryClient = { invalidateQueries: async ({ queryKey }) => invalidated.push([...queryKey]) };
  return { ...exports, queryClient, invalidated };
}

async function waitForCompletion(store) {
  for (let attempt = 0; attempt < 30; attempt++) {
    if (store.getState().status !== "running") return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error("Pack job did not finish");
}

test("scan runs in the background, refreshes each pack type, and stops between types", async () => {
  let finishFirst;
  const calls = [];
  const job = createJob({ packs: { scan: (instanceId, type) => {
    calls.push([instanceId, type]);
    return calls.length === 1 ? new Promise((resolve) => { finishFirst = resolve; }) : Promise.resolve();
  } } });
  assert.equal(job.startPackScanJob(source, job.queryClient), true);
  assert.equal(job.startPackScanJob(source, job.queryClient), false);
  job.usePackWorkerJob.getState().cancel();
  finishFirst();
  await waitForCompletion(job.usePackWorkerJob);
  assert.equal(job.usePackWorkerJob.getState().status, "cancelled");
  assert.equal(job.usePackWorkerJob.getState().completed, 1);
  assert.deepEqual(calls, [["source", "resourcePack"]]);
  assert.deepEqual(job.invalidated, [["packs", "source", "resourcePack"], ["pack-files", "source/resourcePack"]]);
});

test("scan completes all three pack types and publishes their refreshed lists", async () => {
  const calls = [];
  const job = createJob({ packs: { scan: async (_instanceId, type) => calls.push(type) } });
  assert.equal(job.startPackScanJob(source, job.queryClient), true);
  await waitForCompletion(job.usePackWorkerJob);
  assert.equal(job.usePackWorkerJob.getState().status, "success");
  assert.equal(job.usePackWorkerJob.getState().completed, 3);
  assert.deepEqual(calls, ["resourcePack", "shaderPack", "datapack"]);
  assert.equal(job.invalidated.length, 6);
});

test("pause holds the next pack scan until resumed, and stop releases a paused job", async () => {
  let finishFirst;
  const calls = [];
  const job = createJob({ packs: { scan: (_id, type) => {
    calls.push(type);
    return calls.length === 1 ? new Promise((resolve) => { finishFirst = resolve; }) : Promise.resolve();
  } } });
  job.startPackScanJob(source, job.queryClient);
  job.usePackWorkerJob.getState().pause();
  finishFirst();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(job.usePackWorkerJob.getState().paused, true);
  assert.deepEqual(calls, ["resourcePack"]);
  job.usePackWorkerJob.getState().resume();
  await waitForCompletion(job.usePackWorkerJob);
  assert.deepEqual(calls, ["resourcePack", "shaderPack", "datapack"]);

  let finishAgain;
  const second = createJob({ packs: { scan: () => new Promise((resolve) => { finishAgain = resolve; }) } });
  second.startPackScanJob(source, second.queryClient);
  second.usePackWorkerJob.getState().pause();
  finishAgain();
  await new Promise((resolve) => setImmediate(resolve));
  second.usePackWorkerJob.getState().cancel();
  await waitForCompletion(second.usePackWorkerJob);
  assert.equal(second.usePackWorkerJob.getState().status, "cancelled");
});

test("copy and delete refresh the destination and source lists after completion", async () => {
  const calls = [];
  const job = createJob({ packs: {
    copy: async (...args) => calls.push(["copy", ...args]),
    delete: async (...args) => calls.push(["delete", ...args]),
  } });
  assert.equal(job.startPackCopyJob(source, destination, "shaderPack", "source/shader.zip", "shader.zip", job.queryClient), true);
  await waitForCompletion(job.usePackWorkerJob);
  assert.equal(job.usePackWorkerJob.getState().status, "success");
  assert.equal(job.startPackDeleteJob(source, "shaderPack", "source/shader.zip", "shader.zip", job.queryClient), true);
  await waitForCompletion(job.usePackWorkerJob);
  assert.equal(job.usePackWorkerJob.getState().status, "success");
  assert.deepEqual(calls, [["copy", "source", "shaderPack", "source/shader.zip", "destination"], ["delete", "source", "shaderPack", "source/shader.zip"]]);
  assert.deepEqual(job.invalidated, [
    ["packs", "destination", "shaderPack"], ["pack-files", "destination/shaderPack"],
    ["packs", "source", "shaderPack"], ["pack-files", "source/shaderPack"],
  ]);
});

test("bulk delete keeps completed removals when a later pack fails", async () => {
  const deleted = [];
  const job = createJob({ packs: { delete: async (_id, _type, path) => {
    if (path === "second.zip") throw new Error("File is locked");
    deleted.push(path);
  } } });
  const items = [{ path: "first.zip", name: "first.zip" }, { path: "second.zip", name: "second.zip" }];
  assert.equal(job.startPackDeleteBatchJob(source, "resourcePack", items, job.queryClient), true);
  await waitForCompletion(job.usePackWorkerJob);
  assert.equal(job.usePackWorkerJob.getState().status, "error");
  assert.equal(job.usePackWorkerJob.getState().completed, 1);
  assert.equal(job.usePackWorkerJob.getState().currentTask, "second.zip");
  assert.deepEqual(deleted, ["first.zip"]);
  assert.equal(job.invalidated.length, 2);
});

test("bulk copy processes every selected pack into one destination", async () => {
  const copied = [];
  const job = createJob({ packs: { copy: async (...args) => copied.push(args) } });
  const items = [{ path: "first.zip", name: "first.zip" }, { path: "second.zip", name: "second.zip" }];
  assert.equal(job.startPackCopyBatchJob(source, destination, "resourcePack", items, job.queryClient), true);
  await waitForCompletion(job.usePackWorkerJob);
  assert.equal(job.usePackWorkerJob.getState().status, "success");
  assert.equal(job.usePackWorkerJob.getState().completed, 2);
  assert.deepEqual(copied, [
    ["source", "resourcePack", "first.zip", "destination"],
    ["source", "resourcePack", "second.zip", "destination"],
  ]);
  assert.equal(job.invalidated.length, 4);
});

test("bulk toggle stops between packs and retains completed progress", async () => {
  let finishFirst;
  const toggled = [];
  const job = createJob({ packs: { setEnabled: (_id, _type, path, enabled) => {
    toggled.push([path, enabled]);
    return new Promise((resolve) => { finishFirst = resolve; });
  } } });
  const items = [{ path: "first.zip", name: "first.zip" }, { path: "second.zip", name: "second.zip" }];
  assert.equal(job.startPackToggleBatchJob(source, "shaderPack", items, false, job.queryClient), true);
  job.usePackWorkerJob.getState().cancel();
  finishFirst();
  await waitForCompletion(job.usePackWorkerJob);
  assert.equal(job.usePackWorkerJob.getState().status, "cancelled");
  assert.equal(job.usePackWorkerJob.getState().completed, 1);
  assert.deepEqual(toggled, [["first.zip", false]]);
});
