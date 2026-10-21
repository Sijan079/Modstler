import assert from "node:assert/strict";
import { test } from "node:test";
import { create } from "zustand";
import { acquireDirectWorker, cancelQueuedWorker, releaseDirectWorker, routeWorker, useWorkerSchedule, workerResources } from "../src/store/worker-scheduler.ts";

function job(key, resources) {
  const store = create(() => ({ status: "idle" }));
  let starts = 0;
  return {
    store,
    get starts() { return starts; },
    request: { key, label: key, resources, store, start: () => { starts++; store.setState({ status: "running" }); return true; } },
    finish: () => store.setState({ status: "success" }),
  };
}

test("conflicting jobs wait while independent instances run", () => {
  const mod = job("scheduler-mod", workerResources("mod", "instance-a"));
  const sameInstance = job("scheduler-pack", workerResources("pack", "instance-a"));
  const otherInstance = job("scheduler-health", workerResources("health", "instance-b"));

  assert.equal(routeWorker(mod.request), true);
  assert.equal(routeWorker(sameInstance.request), true);
  assert.equal(routeWorker(otherInstance.request), true);
  assert.equal(mod.starts, 1);
  assert.equal(sameInstance.starts, 0);
  assert.equal(otherInstance.starts, 1);
  assert.equal(useWorkerSchedule.getState().waiting[0].label, "scheduler-pack");

  mod.finish();
  assert.equal(sameInstance.starts, 1);
  assert.equal(useWorkerSchedule.getState().waiting.length, 0);
  sameInstance.finish();
  otherInstance.finish();
});

test("the mod lane spans instances and a waiting job can be canceled", () => {
  const first = job("scheduler-first-mod", workerResources("mod", "instance-a"));
  const second = job("scheduler-second-mod", workerResources("mod", "instance-b"));
  routeWorker(first.request);
  routeWorker(second.request);
  assert.equal(second.starts, 0);
  const queued = useWorkerSchedule.getState().waiting.find((entry) => entry.label === "scheduler-second-mod");
  assert.ok(queued);
  cancelQueuedWorker(queued.id);
  first.finish();
  assert.equal(second.starts, 0);
  assert.equal(useWorkerSchedule.getState().waiting.length, 0);
});

test("a direct mod change holds its instance until it releases the slot", () => {
  const resources = workerResources("mod", "instance-direct");
  const queued = job("scheduler-after-direct", workerResources("pack", "instance-direct"));
  assert.equal(acquireDirectWorker("test-direct", resources), true);
  routeWorker(queued.request);
  assert.equal(queued.starts, 0);
  releaseDirectWorker("test-direct");
  assert.equal(queued.starts, 1);
  queued.finish();
});
