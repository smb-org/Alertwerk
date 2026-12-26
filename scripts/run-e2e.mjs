import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

if (!process.env.PLAYWRIGHT_BROWSERS_PATH) {
  const temporaryBrowserPaths = [join(tmpdir(), "alertwerk-playwright-browsers")];
  const installedPath = temporaryBrowserPaths.find((path) => existsSync(path));
  if (installedPath) process.env.PLAYWRIGHT_BROWSERS_PATH = installedPath;
}

// Dateien und Schalter gehen an Playwright weiter; ein von pnpm durchgereichtes „--“ fällt weg.
// „--group=a“ steht für die Spec-Dateien dieser CI-Gruppe aus e2e-groups.json.
const groups = JSON.parse(readFileSync(new URL("./e2e-groups.json", import.meta.url), "utf8"));
const args = process.argv.slice(2).filter((arg, index) => index > 0 || arg !== "--").flatMap((arg) => {
  if (!arg.startsWith("--group=")) return arg;
  const name = arg.slice("--group=".length);
  if (!Object.hasOwn(groups, name)) throw new Error(`Unbekannte E2E-Gruppe: ${name}`);
  return groups[name].map((spec) => `/${spec}\\.spec\\.ts`);
});
const runner = spawn("pnpm", ["exec", "playwright", "test", ...args], { stdio: "inherit", env: process.env });
runner.once("exit", (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0); });
