import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const source = readFileSync(new URL("../src/lib/table-column-widths.ts", import.meta.url), "utf8");
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;

function createStorage() {
  const values = new Map();
  const localStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
  const exports = {};
  runInNewContext(code, { exports, localStorage });
  return { ...exports, values };
}

test("table widths survive a new read and are isolated by table", () => {
  const { readTableColumnWidths, saveTableColumnWidths } = createStorage();
  saveTableColumnWidths("mods", [40, 60]);
  assert.deepEqual([...readTableColumnWidths("mods", 2)], [40, 60]);
  assert.equal(readTableColumnWidths("updates", 2), null);
});

test("invalid or obsolete saved widths fall back to defaults", () => {
  const { readTableColumnWidths, values } = createStorage();
  values.set("mods", "not json");
  assert.equal(readTableColumnWidths("mods", 2), null);
  values.set("mods", "[40,60]");
  assert.equal(readTableColumnWidths("mods", 3), null);
  values.set("mods", "[0,100]");
  assert.equal(readTableColumnWidths("mods", 2), null);
});
