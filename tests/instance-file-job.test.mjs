import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const { create } = require("zustand");
const instance = { id: "instance-1", name: "Test Pack", gameDir: "C:\\TestPack" };

function createJob(api) {
  const app = create((set) => ({ selectedInstanceId: instance.id, setSelectedInstance: (id) => set({ selectedInstanceId: id }) }));
  const source = readFileSync(new URL("../src/store/instance-file-job.ts", import.meta.url), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  const modules = { zustand: { create }, "@tauri-apps/api/event": { listen: async () => () => {} }, "@/lib/api": { api }, "@/store/app": { useAppStore: app }, "@/store/worker-scheduler": { routeWorker: ({ store, start }) => store.getState().status === "running" ? false : start(), workerResources: () => [] } };
  runInNewContext(code, { exports, require: (id) => modules[id], crypto: { randomUUID: () => "test-job" } });
  const invalidated = [];
  const queryClient = { invalidateQueries: async ({ queryKey }) => { invalidated.push(queryKey[0]); } };
  return { ...exports, app, queryClient, invalidated };
}

async function waitForCompletion(store) {
  for (let attempt = 0; attempt < 30; attempt++) {
    if (store.getState().status !== "running") return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error("Instance file job did not finish");
}

test("duplicate retries an occupied destination and refreshes instances", async () => {
  const calls = [];
  const job = createJob({ instances: {
    duplicate: async (_id, name, directory) => {
      calls.push([name, directory]);
      if (calls.length === 1) throw "Target instance directory already exists";
    },
  } });

  assert.equal(job.startDuplicateInstanceJob(instance, job.queryClient), true);
  await waitForCompletion(job.useInstanceFileJob);
  assert.equal(job.useInstanceFileJob.getState().status, "success", job.useInstanceFileJob.getState().error);
  assert.deepEqual(calls, [
    ["Test Pack (Copy)", "C:\\TestPack_copy"],
    ["Test Pack (Copy 2)", "C:\\TestPack_copy_2"],
  ]);
  assert.deepEqual(job.invalidated, ["instances", "logs"]);
});

test("delete clears selection only after the command succeeds", async () => {
  let finishDelete;
  const job = createJob({ instances: { delete: () => new Promise((resolve) => { finishDelete = resolve; }) } });
  assert.equal(job.startDeleteInstanceJob(instance, true, job.queryClient), true);
  assert.equal(job.app.getState().selectedInstanceId, instance.id);
  assert.equal(job.startDeleteInstanceJob(instance, true, job.queryClient), false);
  await new Promise((resolve) => setImmediate(resolve));
  finishDelete();
  await waitForCompletion(job.useInstanceFileJob);
  assert.equal(job.useInstanceFileJob.getState().status, "success");
  assert.equal(job.app.getState().selectedInstanceId, null);
  assert.deepEqual(job.invalidated, ["instances", "logs"]);
});
