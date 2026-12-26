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
const workerResult = spawnSync(process.execPath, [resolve("node_modules/vitest/vitest.mjs"), "run", "--config", "vitest.worker.config.ts"], {
  env,
  stdio: "inherit"
});
if (workerResult.status !== 0) process.exit(workerResult.status ?? 1);
const settingsResult = spawnSync(process.execPath, [resolve("node_modules/vitest/vitest.mjs"), "run", "--config", "vitest.settings.config.ts"], {
  env,
  stdio: "inherit"
});
if (settingsResult.status !== 0) process.exit(settingsResult.status ?? 1);
const dashboardResult = spawnSync(process.execPath, [resolve("node_modules/vitest/vitest.mjs"), "run", "--config", "vitest.dashboard.config.ts", "--passWithNoTests"], {
  env,
  stdio: "inherit"
});
if (dashboardResult.status !== 0) process.exit(dashboardResult.status ?? 1);
const overlayBundleResult = spawnSync(process.execPath, [resolve("scripts/test-overlay-bundle.mjs")], {
  env,
  stdio: "inherit"
});
if (overlayBundleResult.status !== 0) process.exit(overlayBundleResult.status ?? 1);
const overlayOrderResult = spawnSync(process.execPath, [resolve("scripts/test-overlay-after-voice.mjs")], {
  env,
  stdio: "inherit"
});
if (overlayOrderResult.status !== 0) process.exit(overlayOrderResult.status ?? 1);
const overlayPartsResult = spawnSync(process.execPath, [resolve("scripts/test-overlay-voice-parts.mjs")], {
  env,
  stdio: "inherit"
});
if (overlayPartsResult.status !== 0) process.exit(overlayPartsResult.status ?? 1);
const e2eStateResult = spawnSync(process.execPath, [resolve("scripts/test-e2e-state.mjs")], {
  env,
  stdio: "inherit"
});
if (e2eStateResult.status !== 0) process.exit(e2eStateResult.status ?? 1);
const deployResult = spawnSync(process.execPath, [resolve("scripts/test-deploy.mjs")], {
  env,
  stdio: "inherit"
});
process.exit(deployResult.status ?? 1);
