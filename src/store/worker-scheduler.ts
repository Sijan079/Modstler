import { create } from "zustand";

type WorkerStatus = "idle" | "running" | "success" | "error" | "cancelled";

interface WorkerRequest {
  key: string;
  label: string;
  resources: string[];
  canStart?: () => boolean;
  start: () => boolean;
  store: { getState: () => { status: WorkerStatus }; subscribe: (listener: () => void) => () => void };
}

interface QueuedWorker {
  id: number;
  label: string;
}

interface WorkerEntry extends WorkerRequest {
  id: number;
}

export const useWorkerSchedule = create<{ waiting: QueuedWorker[] }>(() => ({ waiting: [] }));

let nextId = 1;
const waiting: WorkerEntry[] = [];
const active = new Map<number, WorkerEntry>();
const direct = new Map<string, string[]>();
let dispatching = false;
let dispatchAgain = false;

function overlaps(left: string[], right: string[]): boolean {
  return left.some((resource) => right.includes(resource));
}

function publish() {
  useWorkerSchedule.setState({ waiting: waiting.map(({ id, label }) => ({ id, label })) });
}

function dispatch() {
  if (dispatching) {
    dispatchAgain = true;
    return;
  }
  dispatching = true;
  try {
    const earlier: string[] = [];
    for (const entry of [...waiting]) {
      const blocked = overlaps(entry.resources, earlier)
        || [...active.values()].some((running) => overlaps(entry.resources, running.resources))
        || [...direct.values()].some((resources) => overlaps(entry.resources, resources))
        || (entry.canStart && !entry.canStart());
      if (blocked) {
        earlier.push(...entry.resources);
        continue;
      }
      waiting.splice(waiting.indexOf(entry), 1);
      active.set(entry.id, entry);
      const started = entry.start();
      if (!started) {
        active.delete(entry.id);
        continue;
      }
      let unsubscribe: (() => void) | undefined;
      const finish = () => {
        if (entry.store.getState().status === "running") return;
        unsubscribe?.();
        active.delete(entry.id);
        dispatch();
      };
      unsubscribe = entry.store.subscribe(finish);
      finish();
    }
    publish();
  } finally {
    dispatching = false;
    if (dispatchAgain) {
      dispatchAgain = false;
      dispatch();
    }
  }
}

export function routeWorker(request: WorkerRequest): boolean {
  if ([...waiting, ...active.values()].some((entry) => entry.key === request.key)) return false;
  waiting.push({ ...request, id: nextId++ });
  dispatch();
  return true;
}

export function cancelQueuedWorker(id: number) {
  const index = waiting.findIndex((entry) => entry.id === id);
  if (index < 0) return;
  waiting.splice(index, 1);
  dispatch();
}

export function notifyWorkerSchedule() {
  dispatch();
}

export function acquireDirectWorker(key: string, resources: string[]): boolean {
  if (direct.has(key) || [...active.values(), ...waiting].some((entry) => overlaps(entry.resources, resources)) || [...direct.values()].some((claimed) => overlaps(claimed, resources))) return false;
  direct.set(key, resources);
  return true;
}

export function releaseDirectWorker(key: string) {
  direct.delete(key);
  dispatch();
}

export function workerResources(lane: string, ...instanceIds: string[]): string[] {
  return [`lane:${lane}`, ...new Set(instanceIds.map((id) => `instance:${id}`))];
}
