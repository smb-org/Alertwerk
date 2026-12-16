import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { forbiddenDeployArgs, TEST_WORKER, testInstanceProblems } from "./test-instance.mjs";

// Eigenes Verzeichnis, damit ein paralleler Produktions-Build die geprüfte Konfiguration nicht überschreibt.
const outDir = "dist/test";
const configPath = `${outDir}/alertwerk/wrangler.json`;

function abort(message) {
  console.error(`Abbruch, nichts deployt: ${message}`);
  process.exit(1);
}

const deployArgs = process.argv.slice(2);
while (deployArgs[0] === "--") deployArgs.shift();
const forbidden = forbiddenDeployArgs(deployArgs);
if (forbidden.length > 0) abort(`nur --dry-run und --outdir sind erlaubt, nicht ${forbidden.join(" ")}`);

rmSync(outDir, { recursive: true, force: true });
const build = spawnSync("pnpm", ["run", "build", "--outDir", outDir], {
  stdio: "inherit",
  env: { ...process.env, CLOUDFLARE_ENV: "test" },
});
if (build.status !== 0) process.exit(build.status ?? 1);
if (!existsSync(configPath)) abort(`der Build hat ${configPath} nicht erzeugt`);
const problems = testInstanceProblems(JSON.parse(readFileSync(configPath, "utf8")));
if (problems.length > 0) abort(problems.join("; "));

const deploy = spawnSync("pnpm", ["exec", "wrangler", "deploy", "--config", configPath, ...deployArgs], {
  stdio: "inherit",
  // Die gebaute Konfiguration ist schon aufgelöst: Ein gesetztes CLOUDFLARE_ENV hinge "-test" ein zweites Mal an,
  // und WRANGLER_CI_OVERRIDE_NAME hätte Vorrang vor dem geprüften Namen.
  env: { ...process.env, CLOUDFLARE_ENV: "", WRANGLER_CI_OVERRIDE_NAME: TEST_WORKER },
});
process.exitCode = deploy.status ?? 1;
