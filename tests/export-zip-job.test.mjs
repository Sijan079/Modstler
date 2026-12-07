import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const { create } = require("zustand");
const instance = { id: "instance-1", name: "Test Pack" };

function createJob(api) {
  const source = readFileSync(new URL("../src/store/export-zip-job.ts", import.meta.url), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  const modules = { zustand: { create }, "@tauri-apps/api/event": { listen: async () => () => {} }, "@/lib/api": { api }, "@/store/worker-scheduler": { routeWorker: ({ start }) => start(), workerResources: () => [] } };
  runInNewContext(code, { exports, require: (id) => modules[id], crypto });
  const invalidated = [];
  const queryClient = { invalidateQueries: async ({ queryKey }) => { invalidated.push(queryKey[0]); } };
  return { ...exports, queryClient, invalidated };
}

async function waitForCompletion(store) {
  for (let attempt = 0; attempt < 30; attempt++) {
    if (store.getState().status !== "running") return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error("Export ZIP job did not finish");
}

test("instance ZIP stays running until archive creation finishes", async () => {
  let finishExport;
  const job = createJob({ instances: { exportZip: () => new Promise((resolve) => { finishExport = resolve; }) } });
  const input = { instanceId: instance.id, outputPath: "C:\\Exports\\Test Pack.zip" };

  assert.equal(job.startInstanceExportZipJob(instance, input, job.queryClient), true);
  assert.equal(job.useExportZipJob.getState().status, "running");
  assert.equal(job.useExportZipJob.getState().fileName, "Test Pack.zip");
  job.useExportZipJob.getState().dismiss();
  assert.equal(job.useExportZipJob.getState().visible, true);
  assert.equal(job.startInstanceExportZipJob(instance, input, job.queryClient), false);

  // The job subscribes to progress events before it starts the export.
  while (!finishExport) await new Promise((resolve) => setImmediate(resolve));
  finishExport();
  await waitForCompletion(job.useExportZipJob);
  assert.equal(job.useExportZipJob.getState().status, "success");
  assert.deepEqual(job.invalidated, ["logs"]);
});

test("mods ZIP reports failures until dismissed", async () => {
  const job = createJob({ instances: { exportModsZip: async () => { throw new Error("Disk full"); } } });
  job.startModsExportZipJob(instance, { instanceId: instance.id, outputPath: "mods.zip" }, job.queryClient);
  await waitForCompletion(job.useExportZipJob);
  assert.equal(job.useExportZipJob.getState().status, "error");
  assert.match(job.useExportZipJob.getState().error, /Disk full/);
  assert.equal(job.useExportZipJob.getState().visible, true);
  job.useExportZipJob.getState().dismiss();
  assert.equal(job.useExportZipJob.getState().visible, false);
});
