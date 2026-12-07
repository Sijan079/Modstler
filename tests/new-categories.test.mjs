import assert from "node:assert/strict";
import { test } from "node:test";
import { selectNewCategories } from "../src/lib/new-categories.ts";

const proposal = (modId, name, key, source = null) => ({ modId, modName: modId, name, key, source });

test("a new category needs two mods and at most five are offered", () => {
  const pair = (name) => [proposal(`${name}-1`, name, `g:${name}`), proposal(`${name}-2`, name, `g:${name}`)];
  const picked = selectNewCategories([
    proposal("a", "QoL", "g:qol"), proposal("b", "QoL", "g:qol"), proposal("c", "QoL", "g:qol"),
    ...pair("Magic"), ...pair("Mobs"), ...pair("Storage"), ...pair("Technology"), ...pair("Transportation"),
    proposal("j", "Audio", "g:audio"),
  ]);
  assert.deepEqual(picked.map((group) => [group.name, group.mods.length]), [["QoL", 3], ["Magic", 2], ["Mobs", 2], ["Storage", 2], ["Technology", 2]]);
});

test("counts across batches and prefers the player's own name", () => {
  const picked = selectNewCategories([
    proposal("a", "Libraries", "g:lib"),
    proposal("b", "Dependencies", "g:lib", "Kuronan"),
    proposal("a", "Magic", "g:magic"),
  ]);
  assert.deepEqual(picked.map((group) => [group.name, group.mods.map((item) => item.modId)]), [["Dependencies", ["a", "b"]]]);
});

test("a mod whose first choice is dropped falls back to its next proposal", () => {
  const picked = selectNewCategories([
    proposal("a", "Magic", "g:magic", "Kuronan"),
    proposal("a", "Adventure", "g:adventure"),
    proposal("b", "Adventure", "g:adventure"),
  ]);
  assert.deepEqual(picked.map((group) => [group.name, group.mods.map((item) => item.modId)]), [["Adventure", ["a", "b"]]]);
});
