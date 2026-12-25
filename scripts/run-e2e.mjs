import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

if (!process.env.PLAYWRIGHT_BROWSERS_PATH) {
  const temporaryBrowserPaths = [join(tmpdir(), "alertwerk-playwright-browsers")];
  const installedPath = temporaryBrowserPaths.find((path) => existsSync(path));
  if (installedPath) process.env.PLAYWRIGHT_BROWSERS_PATH = installedPath;
}

// Dateien und Schalter gehen an Playwright weiter; ein von pnpm durchgereichtes „--“ fällt weg.
const args = process.argv.slice(2).filter((arg, index) => index > 0 || arg !== "--");
const runner = spawn("pnpm", ["exec", "playwright", "test", ...args], { stdio: "inherit", env: process.env });
runner.once("exit", (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0); });
