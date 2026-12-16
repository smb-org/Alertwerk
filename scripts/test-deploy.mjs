import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { forbiddenDeployArgs, TEST_BUCKET, TEST_WORKER, testInstanceProblems } from "./test-instance.mjs";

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

const builtConfig = (path) => JSON.parse(readFileSync(path, "utf8"));
const production = builtConfig("dist/alertwerk/wrangler.json");
assert.equal(production.name, "alertwerk", "production keeps its Worker name");
assert.equal(production.workers_dev, false, "production stays off workers.dev");
assert.deepEqual(production.routes, [{ pattern: "alertwerk.esembe.app", custom_domain: true }], "production keeps its route");
assert.deepEqual(production.r2_buckets, [{ binding: "MEDIA", bucket_name: "alertwerk-media" }], "production keeps its bucket");

const testOutdir = mkdtempSync(join(tmpdir(), "alertwerk-deploy-test-dry-run-"));
const deployTest = (args, env = {}) => {
  const result = spawnSync("pnpm", ["run", "deploy:test", "--", "--dry-run", ...args], {
    env: { ...process.env, ...env },
    encoding: "utf8"
  });
  return { status: result.status, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
};
try {
  // Ein liegen gebliebener Produktions-Build und störende Umgebungsvariablen dürfen das Ziel nicht ändern.
  mkdirSync("dist/test/alertwerk", { recursive: true });
  writeFileSync("dist/test/alertwerk/wrangler.json", JSON.stringify(production));
  const { status, output } = deployTest(["--outdir", testOutdir],
    { CLOUDFLARE_ENV: "production", WRANGLER_CI_OVERRIDE_NAME: "alertwerk" });
  assert.equal(status, 0, output);
  assert.ok(output.includes(TEST_BUCKET), "test dry-run binds the test bucket");
  assert.doesNotMatch(output, /alertwerk-media|alertwerk\.esembe\.app|alertwerk-test-test|Failed to match Worker name/u,
    "test dry-run never mentions a production target or a doubled name");
  assert.ok(readFileSync(join(testOutdir, "index.js"), "utf8").length > 0, "test dry-run bundles the Worker");
} finally {
  rmSync(testOutdir, { recursive: true, force: true });
}
assert.deepEqual(builtConfig("dist/alertwerk/wrangler.json"), production, "test deploy leaves the production build alone");

const test = builtConfig("dist/test/alertwerk/wrangler.json");
assert.deepEqual(testInstanceProblems(test), []);
// Bindings werden nicht vererbt: Alles außer Name, Adresse und Bucket muss der Produktion gleichen.
const { targetEnvironment, ...testShared } = test;
assert.equal(targetEnvironment, "test");
assert.deepEqual({
  ...testShared,
  name: production.name,
  workers_dev: production.workers_dev,
  routes: production.routes,
  r2_buckets: test.r2_buckets.map((bucket) => ({ ...bucket, bucket_name: "alertwerk-media" }))
}, production, "env.test in wrangler.jsonc matches production apart from its targets");

for (const [label, change] of Object.entries({
  "the whole production config": production,
  "the production name": { name: production.name },
  "the production route": { routes: production.routes },
  "a single route": { route: "alertwerk.esembe.app/*" },
  "the production bucket": { r2_buckets: production.r2_buckets },
  "a Durable Object of another Worker": {
    durable_objects: { bindings: [{ name: "CHANNEL", class_name: "ChannelObject", script_name: "alertwerk" }] }
  }
})) {
  assert.notDeepEqual(testInstanceProblems({ ...test, ...change }), [], `guard rejects ${label}`);
}
assert.deepEqual(forbiddenDeployArgs(["--dry-run", "--outdir", "out", "--outdir=out"]), []);
for (const args of [["--name", "alertwerk"], ["--name=alertwerk"], ["--domain", "alertwerk.esembe.app"],
  ["--config", "dist/alertwerk/wrangler.json"], ["--outdir", "--name=alertwerk"]]) {
  assert.notDeepEqual(forbiddenDeployArgs(args), [], `guard rejects ${args.join(" ")}`);
}
const renamed = deployTest(["--name", "alertwerk"]);
assert.notEqual(renamed.status, 0, "test deploy rejects a different Worker name");
assert.match(renamed.output, /Abbruch, nichts deployt/u);
assert.doesNotMatch(renamed.output, /vite/u, "test deploy rejects forbidden arguments before the build");
console.log(`Test instance dry-run targets only ${TEST_WORKER} and ${TEST_BUCKET}`);
