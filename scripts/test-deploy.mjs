import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const wranglerConfig = readFileSync("wrangler.jsonc", "utf8");
assert.match(wranglerConfig, /"build"\s*:\s*\{\s*"command"\s*:\s*"pnpm run build"/u,
  "source Wrangler config builds the Worker and Dashboard");

const outdir = mkdtempSync(join(tmpdir(), "alertwerk-deploy-dry-run-"));
try {
  const deploy = spawnSync("pnpm", ["run", "deploy", "--", "--dry-run", "--outdir", outdir], {
    env: process.env,
    encoding: "utf8"
  });
  const output = `${deploy.stdout ?? ""}${deploy.stderr ?? ""}`;
  assert.equal(deploy.status, 0, output);
  assert.match(output, /dist\/alertwerk\/index\.js/u, "dry-run builds the Worker");
  assert.match(output, /dist\/client\/index\.html/u, "dry-run builds the Dashboard");
  const artifact = readFileSync(join(outdir, "index.js"), "utf8");
  assert.match(artifact, /url\.pathname === "\/channels"/u, "deployed artifact contains the channels shell route");
  assert.ok(artifact.includes(String.raw`^\/settings\/[0-9]{1,25}$`), "deployed artifact contains the settings shell route");
  assert.doesNotMatch(artifact, /import\.meta\.env\.MODE/u, "deployed artifact has no unresolved Vite environment expression");
  console.log("Deployment dry-run checks the Vite Worker artifact and shell routes");
} finally {
  rmSync(outdir, { recursive: true, force: true });
}
