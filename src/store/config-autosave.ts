import { create } from "zustand";
import { api } from "@/lib/api";

export type ConfigSaveStatus = "loading" | "ready" | "pending" | "saving" | "saved" | "error";

export interface ConfigDraft {
  content: string;
  savedContent: string;
  status: ConfigSaveStatus;
  error: string | null;
  errorKind: "read" | "write" | null;
}

interface ConfigAutosaveState {
  drafts: Record<string, ConfigDraft>;
  load: (path: string) => void;
  edit: (path: string, content: string) => void;
  flush: (path: string) => void;
}

const saveTimers = new Map<string, ReturnType<typeof setTimeout>>();
const activeWrites = new Map<string, { content: string; promise: Promise<void> }>();
const activeReads = new Set<string>();

export const useConfigAutosave = create<ConfigAutosaveState>((set, get) => ({
  drafts: {},
  load: (path) => {
    const existing = get().drafts[path];
    if ((existing && existing.errorKind !== "read") || activeReads.has(path)) return;
    activeReads.add(path);
    set((state) => ({ drafts: { ...state.drafts, [path]: { content: "", savedContent: "", status: "loading", error: null, errorKind: null } } }));
    void api.configs.readFile(path).then((content) => {
      set((state) => ({ drafts: { ...state.drafts, [path]: { content, savedContent: content, status: "ready", error: null, errorKind: null } } }));
    }).catch((error: unknown) => {
      set((state) => ({ drafts: { ...state.drafts, [path]: { content: "", savedContent: "", status: "error", error: String(error), errorKind: "read" } } }));
    }).finally(() => { activeReads.delete(path); });
  },
  edit: (path, content) => {
    const draft = get().drafts[path];
    if (!draft || draft.status === "loading" || draft.errorKind === "read") return;
    const needsSave = content !== draft.savedContent || activeWrites.has(path);
    set((state) => ({ drafts: { ...state.drafts, [path]: { ...state.drafts[path], content, status: needsSave ? "pending" : "saved", error: null, errorKind: null } } }));
    clearSaveTimer(path);
    if (needsSave) saveTimers.set(path, setTimeout(() => get().flush(path), 3000));
  },
  flush: (path) => {
    clearSaveTimer(path);
    const draft = get().drafts[path];
    if (!draft || draft.status === "loading" || draft.errorKind === "read") return;
    const content = draft.content;
    const previous = activeWrites.get(path);
    if (previous?.content === content) return;
    if (content === draft.savedContent && !previous) return;

    const promise = (previous?.promise ?? Promise.resolve())
      .catch(() => undefined)
      .then(() => api.configs.writeFile(path, content));
    const task = { content, promise };
    activeWrites.set(path, task);
    set((state) => ({ drafts: { ...state.drafts, [path]: { ...state.drafts[path], status: "saving", error: null, errorKind: null } } }));

    void promise.then(() => {
      set((state) => {
        const current = state.drafts[path];
        const status = current.content === content && activeWrites.get(path) === task
          ? "saved" : activeWrites.get(path)?.content === current.content ? "saving" : "pending";
        return { drafts: { ...state.drafts, [path]: { ...current, savedContent: content, status, error: null, errorKind: null } } };
      });
    }, (error: unknown) => {
      if (activeWrites.get(path) !== task) return;
      set((state) => ({ drafts: { ...state.drafts, [path]: { ...state.drafts[path], status: "error", error: String(error), errorKind: "write" } } }));
    }).then(() => {
      if (activeWrites.get(path) === task) activeWrites.delete(path);
    });
  },
}));

function clearSaveTimer(path: string) {
  const timer = saveTimers.get(path);
  if (timer) clearTimeout(timer);
  saveTimers.delete(path);
}
