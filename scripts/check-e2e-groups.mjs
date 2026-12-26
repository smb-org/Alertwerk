// Jede Spec gehört zu genau einer CI-Gruppe, und die Gruppen zusammen führen genau die Tests des Gesamtlaufs aus.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";

const groups = JSON.parse(readFileSync("scripts/e2e-groups.json", "utf8"));
const assigned = Object.values(groups).flat().map((spec) => `${spec}.spec.ts`).sort();
const present = readdirSync("tests/e2e", { recursive: true }).filter((file) => /\.(spec|test)\.[cm]?[jt]sx?$/u.test(file)).sort();
assert.deepEqual(assigned, present, "Jede Spec steht genau einmal in scripts/e2e-groups.json");

const matrix = `group: [${Object.keys(groups).join(", ")}]`;
assert.ok(readFileSync(".github/workflows/ci.yml", "utf8").includes(matrix), `ci.yml braucht „${matrix}“`);

/** Alle Tests eines Aufrufs als „Projekt › Datei › voller Titel“. */
function list(args) {
  const result = spawnSync(process.execPath, ["scripts/run-e2e.mjs", "--list", "--reporter=json", ...args],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  assert.equal(result.status, 0, `playwright test --list ${args.join(" ")}\n${result.stdout}${result.stderr}`);
  const report = JSON.parse(result.stdout);
  const tests = [];
  const walk = (suite, titles) => {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests) tests.push([test.projectName, spec.file, ...titles, spec.title].join(" › "));
    }
    for (const child of suite.suites ?? []) walk(child, [...titles, child.title]);
  };
  for (const suite of report.suites) walk(suite, []);
  return tests;
}

const all = list([]).sort();
const grouped = Object.keys(groups).map((name) => [name, list([`--group=${name}`])]);
assert.ok(all.length > 0, "Die Gesamtliste ist leer");
assert.deepEqual(grouped.flatMap(([, tests]) => tests).sort(), all, "Die Gruppen ergeben nicht genau die Gesamtliste");
console.log(`E2E-Gruppen vollständig: ${grouped.map(([name, tests]) => `${name} ${tests.length}`).join(", ")}, zusammen ${all.length}`);
