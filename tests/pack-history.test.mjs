import assert from "node:assert/strict";
import { test } from "node:test";
import { canUndo, diffPackStates, undoableBackups } from "../src/lib/pack-history.ts";

const state = (filePath, modId, version, hash, enabled = true) => ({ filePath, fileName: filePath.split("/").pop(), modId, name: modId, version, hash, enabled });

test("lists added, removed, updated, enabled and disabled mods since the healthy state", () => {
  const before = [state("mods/sodium-13.jar", "sodium", "0.8.13", "a"), state("mods/iris.jar", "iris", "1.0", "b"), state("mods/old.jar", "old", "1", "c"), state("mods/jei.jar", "jei", "2", "d", false)];
  const now = [state("mods/sodium-14.jar", "sodium", "0.8.14", "e"), state("mods/iris.jar", "iris", "1.0", "b", false), state("mods/konfig.jar", "konfig", "1.0", "f"), state("mods/jei.jar", "jei", "2", "d", true)];

  assert.deepEqual(diffPackStates(before, now).map((change) => [change.kind, change.name, change.from, change.to]), [
    ["disabled", "iris", null, null],
    ["enabled", "jei", null, null],
    ["added", "konfig", null, "1.0"],
    ["removed", "old", "1", null],
    ["updated", "sodium", "0.8.13", "0.8.14"],
  ]);
  assert.deepEqual(diffPackStates(before, before), []);
});

test("only Modstler changes applied after the healthy state are undone, newest first", () => {
  const backup = (id, createdAt, status = "applied", oldFilePath = null, newFilePath = null) => ({ id, createdAt, status, oldFilePath, newFilePath });
  const backups = [
    backup("before", "2026-12-01T00:00:00Z"),
    backup("first", "2026-12-02T10:00:00Z", "applied", "mods/sodium-13.jar", "mods/sodium-14.jar"),
    backup("undone", "2026-12-02T11:00:00Z", "restored"),
    backup("second", "2026-12-02T12:00:00Z", "applied", null, "mods/konfig.jar"),
  ];
  const undo = undoableBackups(backups, "2026-12-02T00:00:00Z");
  assert.deepEqual(undo.map((item) => item.id), ["second", "first"]);

  const [added, updated, manual] = [
    { kind: "added", nowPath: "mods/konfig.jar", beforePath: null },
    { kind: "updated", nowPath: "mods/sodium-14.jar", beforePath: "mods/sodium-13.jar" },
    { kind: "added", nowPath: "mods/dropped-in.jar", beforePath: null },
  ];
  assert.equal(canUndo(added, undo), true);
  assert.equal(canUndo(updated, undo), true);
  assert.equal(canUndo(manual, undo), false);
});

test("disabling a mod renames its file but is listed as disabled, not updated", () => {
  const before = [state("mods/iris.jar", "iris", "1.0", "b")];
  const now = [state("mods/iris.jar.disabled", "iris", "1.0", "b", false)];
  assert.deepEqual(diffPackStates(before, now).map((change) => [change.kind, change.nowPath]), [["disabled", "mods/iris.jar.disabled"]]);
});
