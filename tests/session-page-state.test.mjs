import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const source = readFileSync(new URL("../src/hooks/useSessionPageState.ts", import.meta.url), "utf8");
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;

function newAppSession() {
  const exports = {};
  const react = {
    useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}],
    useRef: (value) => ({ current: value }),
    useCallback: (callback) => callback,
  };
  runInNewContext(code, { exports, require: (id) => id === "react" ? react : require(id) });
  return exports.useSessionPageState;
}

test("each page restores its own filter choices until the app session ends", () => {
  const useSessionPageState = newAppSession();
  const [, setModsSort] = useSessionPageState("mods.sort", "nameAsc");
  const [, setPacksSort] = useSessionPageState("packs.sort", "nameAsc");
  setModsSort("nameDesc");
  setPacksSort("installedNewest");
  assert.equal(useSessionPageState("mods.sort", "nameAsc")[0], "nameDesc");
  assert.equal(useSessionPageState("packs.sort", "nameAsc")[0], "installedNewest");
  assert.equal(newAppSession()("mods.sort", "nameAsc")[0], "nameAsc");
});
