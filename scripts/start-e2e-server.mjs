import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { removeStaleStateDirectories, removeStateDirectory, STATE_PREFIX, stopProcessGroup } from "./e2e-state.mjs";

const requested = Number(process.env.E2E_PORT);
const port = Number.isInteger(requested) && requested >= 1024 && requested <= 65535 ? requested : 22175;
const probe = createServer();
await new Promise((resolve, reject) => {
  probe.once("error", (error) => reject(new Error(`E2E port ${port} is unavailable: ${error.message}`)));
  probe.listen(port, "127.0.0.1", () => probe.close((error) => error ? reject(error) : resolve()));
});

// Vor dem ersten Ordner angemeldet, damit auch ein früher oder wiederholtes Signal aufräumt.
let worker;
let stopRequested = false;
let stopping;
const ownGroup = process.platform !== "win32";
const stopWorker = () => stopping ??= ownGroup ? stopProcessGroup(worker.pid) : Promise.resolve(worker.kill("SIGTERM"));
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    stopRequested = true;
    if (worker?.pid) void stopWorker();
  });
}

await removeStaleStateDirectories(tmpdir()).catch((error) => console.warn(`E2E: alte Testordner nicht entfernt: ${error.message}`));
const persistDirectory = await mkdtemp(join(tmpdir(), STATE_PREFIX));
const args = ["exec", "wrangler", "--cwd", "dist/alertwerk", "--config", "wrangler.json", "dev",
  "--port", String(port), "--ip", "127.0.0.1",
  "--persist-to", persistDirectory,
  "--var", `TEST_MODE:${process.env.TEST_MODE}`,
  "--var", `SESSION_KEY:${process.env.SESSION_KEY}`,
  "--var", `LINK_KEY:${process.env.LINK_KEY}`,
  "--var", `TOKEN_ENC_KEYS:${process.env.TOKEN_ENC_KEYS}`,
  "--var", `PUBLIC_BASE_URL:${process.env.PUBLIC_BASE_URL}`,
  "--var", `TOPFI_ALLOWED_ORIGINS:${process.env.TOPFI_ALLOWED_ORIGINS}`];
if (stopRequested) {
  await removeStateDirectory(persistDirectory);
  process.exit(1);
}
// Eigene Prozessgruppe, damit sich auch `wrangler` und `workerd` unterhalb von `pnpm` beenden lassen.
// Ohne stdin, weil ein Lesen vom Terminal eine Hintergrundgruppe anhalten würde.
worker = spawn("pnpm", args, { stdio: ["ignore", "inherit", "inherit"], detached: ownGroup, env: process.env });
worker.once("exit", (code, signal) => {
  // Auch wenn `pnpm` schon weg ist, kann der Rest der Gruppe noch laufen und in den Ordner schreiben.
  void (ownGroup ? stopWorker() : Promise.resolve())
    .then(() => removeStateDirectory(persistDirectory))
    .finally(() => {
      process.exitCode = code ?? (signal ? 1 : 0);
    });
});
