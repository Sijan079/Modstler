import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { createWorkerPauseGate } from "../src/store/worker-pause.ts";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const { create } = require("zustand");

test("update check pauses between mods and resumes without repeating a completed check", async () => {
  let finishFirst;
  const checked = [];
  const api = { updates: {
    listTargets: async () => [{ itemId: "first", fileName: "first.jar" }, { itemId: "second", fileName: "second.jar" }],
    checkTarget: ({ itemId }) => {
      checked.push(itemId);
      return itemId === "first" ? new Promise((resolve) => { finishFirst = resolve; }) : Promise.resolve({ itemId, status: "upToDate" });
    },
    saveCheck: async (_id, rows) => ({ rows }),
  } };
  const source = readFileSync(new URL("../src/store/update-check-job.ts", import.meta.url), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  const modules = {
    zustand: { create }, "@/lib/api": { api },
    "@/store/mod-change-job-lock": { acquireModChangeJob: () => true, releaseModChangeJob: () => {} },
    "@/store/mod-update-job": { useModUpdateJob: { setState: () => {} } },
    "@/store/worker-pause": { createWorkerPauseGate },
    "@/store/worker-scheduler": { routeWorker: ({ start }) => start(), workerResources: () => [] },
  };
  runInNewContext(code, { exports, require: (id) => modules[id] });
  const queryClient = { invalidateQueries: () => {} };
  exports.startUpdateCheckJob("pack", "Pack", queryClient);
  await new Promise((resolve) => setImmediate(resolve));
  exports.useUpdateCheckJob.getState().pause();
  finishFirst({ itemId: "first", status: "upToDate" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(exports.useUpdateCheckJob.getState().paused, true);
  assert.deepEqual(checked, ["first"]);
  exports.useUpdateCheckJob.getState().resume();
  for (let attempt = 0; attempt < 20 && exports.useUpdateCheckJob.getState().status === "running"; attempt++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(exports.useUpdateCheckJob.getState().status, "success");
  assert.deepEqual(checked, ["first", "second"]);
});
