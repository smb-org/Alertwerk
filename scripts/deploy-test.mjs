import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { forbiddenDeployArgs, TEST_WORKER, testBuild, testInstanceProblems } from "./test-instance.mjs";

const deployArgs = process.argv.slice(2);
while (deployArgs[0] === "--") deployArgs.shift();

let child;
let interrupted = false;
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    interrupted = true;
    child?.kill(signal);
  });
}

// Direkt mit Node statt über pnpm: Sonst überlebt Vite ein SIGTERM und schreibt nach dem Aufräumen weiter.
async function run(args, env) {
  child = spawn(process.execPath, args, { stdio: "inherit", env });
  const status = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", resolve);
  });
  return interrupted ? 130 : status ?? 1;
}

async function deployTestInstance(outDir) {
  const build = testBuild(outDir);
  const status = await run(build.args, build.env);
  if (status !== 0) return status;
  const problems = testInstanceProblems(JSON.parse(readFileSync(build.configPath, "utf8")));
  if (problems.length > 0) throw new Error(problems.join("; "));
  // Die gebaute Konfiguration ist schon aufgelöst: Ein gesetztes CLOUDFLARE_ENV hinge "-test" ein zweites Mal an,
  // und WRANGLER_CI_OVERRIDE_NAME hätte Vorrang vor dem geprüften Namen.
  return run(["node_modules/wrangler/bin/wrangler.js", "deploy", "--config", build.configPath, ...deployArgs],
    { ...process.env, CLOUDFLARE_ENV: "", WRANGLER_CI_OVERRIDE_NAME: TEST_WORKER });
}

let outDir;
try {
  const forbidden = forbiddenDeployArgs(deployArgs);
  if (forbidden.length > 0) throw new Error(`nur --dry-run und --outdir sind erlaubt, nicht ${forbidden.join(" ")}`);
  mkdirSync("dist", { recursive: true });
  outDir = mkdtempSync("dist/test-");
  console.log(`Testinstanz: Build in ${outDir}`);
  process.exitCode = await deployTestInstance(outDir);
} catch (error) {
  console.error(`Abbruch, nichts deployt: ${error.message}`);
  process.exitCode = 1;
} finally {
  if (outDir) rmSync(outDir, { recursive: true, force: true });
}
