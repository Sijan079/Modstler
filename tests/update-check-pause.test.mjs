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
    latest: async () => null,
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

test("a mod whose check keeps failing keeps its previous result instead of turning unknown", async () => {
  const attempts = { flaky: 0, down: 0 };
  const previous = { itemId: "down", fileName: "down.jar", status: "updateAvailable", latestVersion: "2.0", source: "Modrinth", message: null };
  const api = { updates: {
    listTargets: async () => [{ itemId: "flaky", fileName: "flaky.jar" }, { itemId: "down", fileName: "down.jar" }, { itemId: "new", fileName: "new.jar" }],
    checkTarget: async ({ itemId }) => {
      if (itemId === "flaky") return ++attempts.flaky < 2 ? { itemId, status: "error", message: "HTTP 503" } : { itemId, status: "upToDate" };
      if (itemId === "down") { attempts.down++; return { itemId, status: "error", message: "error sending request" }; }
      throw new Error("offline");
    },
    saveCheck: async (_id, rows) => ({ rows }),
    latest: async () => ({ rows: [previous] }),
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
  runInNewContext(code, { exports, require: (id) => modules[id], setTimeout: (fn) => setImmediate(fn) });
  exports.startUpdateCheckJob("pack", "Pack", { invalidateQueries: () => {} });
  for (let attempt = 0; attempt < 200 && exports.useUpdateCheckJob.getState().status === "running"; attempt++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  const job = exports.useUpdateCheckJob.getState();
  const rows = new Map(job.saved.rows.map((row) => [row.itemId, row]));
  assert.equal(rows.get("flaky").status, "upToDate");
  assert.equal(attempts.down, 3);
  assert.equal(rows.get("down").status, "updateAvailable");
  assert.equal(rows.get("down").latestVersion, "2.0");
  assert.match(rows.get("down").message, /previous result/);
  assert.equal(rows.get("new").status, "error");
  assert.equal(job.status, "error");
  assert.match(job.error, /2 mod checks failed/);
});
