import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { createWorkerPauseGate } from "../src/store/worker-pause.ts";
import * as scheduler from "../src/store/worker-scheduler.ts";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const { create } = require("zustand");

function loadJob(file, modules) {
  const source = readFileSync(new URL(`../src/store/${file}`, import.meta.url), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  runInNewContext(code, { exports, require: (id) => ({ "@tauri-apps/api/event": { listen: async () => () => {} }, ...modules })[id], crypto });
  return exports;
}

test("pack scan releases its instance so a queued export starts", async () => {
  const instance = { id: "routing-instance", name: "Routing Pack" };
  let finishFirstScan;
  const scanTypes = [];
  const packJob = loadJob("pack-worker-job.ts", {
    zustand: { create },
    "@/lib/api": { api: { packs: { scan: (_id, type) => {
      scanTypes.push(type);
      return scanTypes.length === 1 ? new Promise((resolve) => { finishFirstScan = resolve; }) : Promise.resolve();
    } } } },
    "@/lib/instance-paths": { getResolvedPackPath: () => "packs" },
    "@/store/worker-pause": { createWorkerPauseGate },
    "@/store/worker-scheduler": scheduler,
  });
  let exportsStarted = 0;
  const exportJob = loadJob("export-zip-job.ts", {
    zustand: { create },
    "@/lib/api": { api: { instances: { exportZip: async () => { exportsStarted++; } } } },
    "@/store/worker-scheduler": scheduler,
  });
  const queryClient = { invalidateQueries: async () => {} };

  assert.equal(packJob.startPackScanJob(instance, queryClient), true);
  assert.equal(exportJob.startInstanceExportZipJob(instance, { instanceId: instance.id, outputPath: "routing.zip" }, queryClient), true);
  assert.equal(exportsStarted, 0);
  assert.equal(scheduler.useWorkerSchedule.getState().waiting[0].label, "Export ZIP · Routing Pack");

  finishFirstScan();
  for (let attempt = 0; attempt < 20 && exportsStarted === 0; attempt++) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(packJob.usePackWorkerJob.getState().status, "success");
  assert.equal(exportsStarted, 1);
  assert.equal(scheduler.useWorkerSchedule.getState().waiting.length, 0);
});
