import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";

mkdirSync(".wrangler/logs", { recursive: true });
const env = {
  ...process.env,
  WRANGLER_LOG_PATH: resolve(".wrangler/logs/wrangler.log"),
  WRANGLER_REGISTRY_PATH: resolve(".wrangler/registry"),
  MINIFLARE_REGISTRY_PATH: resolve(".wrangler/registry")
};

const vitest = (config, ...args) => ["node_modules/vitest/vitest.mjs", "run", "--config", config, ...args];
// `--shard=1/2` gilt nur für `worker`: Die CI teilt diese Gruppe auf zwei Jobs auf.
const shard = process.argv.slice(2).filter((argument) => argument.startsWith("--shard="));
// Die CI führt jede Gruppe als eigenen Job aus; ohne Argument läuft alles in dieser Reihenfolge.
const groups = {
  worker: [vitest("vitest.worker.config.ts", ...shard)],
  ui: [vitest("vitest.settings.config.ts"), vitest("vitest.dashboard.config.ts", "--passWithNoTests")],
  checks: [["scripts/test-overlay-bundle.mjs"], ["scripts/test-overlay-after-voice.mjs"],
    ["scripts/test-overlay-voice-parts.mjs"], ["scripts/test-overlay-widgets.mjs"], ["scripts/test-e2e-state.mjs"],
    ["scripts/test-deploy.mjs"]]
};

const selected = process.argv.slice(2).filter((argument) => !shard.includes(argument));
if (shard.length > 0 && selected.join() !== "worker") {
  console.error("--shard geht nur mit der Auswahl worker.");
  process.exit(1);
}
const unknown = selected.filter((name) => !Object.hasOwn(groups, name));
if (unknown.length > 0) {
  console.error(`Unbekannte Auswahl: ${unknown.join(", ")}. Möglich: ${Object.keys(groups).join(", ")}`);
  process.exit(1);
}
for (const name of selected.length > 0 ? selected : Object.keys(groups)) {
  for (const [script, ...args] of groups[name]) {
    const result = spawnSync(process.execPath, [resolve(script), ...args], { env, stdio: "inherit" });
    if (result.status !== 0) process.exit(result.status ?? 1);
  }
}
