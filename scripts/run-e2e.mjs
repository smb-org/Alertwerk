import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

if (!process.env.PLAYWRIGHT_BROWSERS_PATH) {
  const temporaryBrowserPaths = [join(tmpdir(), "alertwerk-playwright-browsers")];
  const installedPath = temporaryBrowserPaths.find((path) => existsSync(path));
  if (installedPath) process.env.PLAYWRIGHT_BROWSERS_PATH = installedPath;
}

const runner = spawn("pnpm", ["exec", "playwright", "test"], { stdio: "inherit", env: process.env });
runner.once("exit", (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0); });
