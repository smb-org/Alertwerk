import { spawnSync } from "node:child_process";

const deployArgs = process.argv.slice(2);
while (deployArgs[0] === "--") deployArgs.shift();
const build = spawnSync("pnpm", ["run", "build"], { stdio: "inherit", env: process.env });
if (build.status !== 0) {
  process.exitCode = build.status ?? 1;
} else {
  const deploy = spawnSync("pnpm", ["exec", "wrangler", "deploy", "--config", "dist/alertwerk/wrangler.json", ...deployArgs], {
    stdio: "inherit",
    env: process.env,
  });
  process.exitCode = deploy.status ?? 1;
}
