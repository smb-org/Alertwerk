import { execFile } from "node:child_process";
import { lstat, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

export const STATE_PREFIX = "alertwerk-e2e-state-";
const STALE_AFTER_MS = 6 * 60 * 60 * 1000;

export const removeStateDirectory = (path) => rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });

/** Signal 0 prüft nur, ob es in der Gruppe noch einen Prozess gibt. */
const signalGroup = (pid, signal) => {
  try {
    process.kill(-pid, signal);
    return true;
  } catch (error) {
    return error.code !== "ESRCH";
  }
};

const groupEnds = async (pid, timeoutMs) => {
  const deadline = Date.now() + timeoutMs;
  while (signalGroup(pid, 0)) {
    if (Date.now() >= deadline) return false;
    await sleep(100);
  }
  return true;
};

/** Beendet eine ganze Prozessgruppe (nicht Windows): erst SIGTERM, nach Ablauf der Frist SIGKILL. */
export const stopProcessGroup = async (pid, graceMs = 5000) => {
  signalGroup(pid, "SIGTERM");
  if (await groupEnds(pid, graceMs)) return;
  signalGroup(pid, "SIGKILL");
  await groupEnds(pid, graceMs);
};

const processList = async () =>
  (await promisify(execFile)("ps", ["-A", "-ww", "-o", "args="], { maxBuffer: 64 * 1024 * 1024 })).stdout;

/**
 * Entfernt Testordner, die hart abgebrochene Läufe hinterlassen haben. Gelöscht wird nur, was dem
 * aktuellen Benutzer gehört, ein echtes Verzeichnis und alt ist und in keiner Kommandozeile eines
 * laufenden Prozesses steht (`wrangler --persist-to`, auch bei Läufen aus anderen Checkouts).
 * Ohne Prozessliste wird nichts gelöscht.
 */
export const removeStaleStateDirectories = async (root, listProcesses = processList) => {
  if (process.platform === "win32") return;
  const old = [];
  for (const name of await readdir(root)) {
    if (!name.startsWith(STATE_PREFIX)) continue;
    const path = join(root, name);
    const info = await lstat(path).catch(() => undefined);
    if (info?.isDirectory() && info.uid === process.getuid() && Date.now() - info.mtimeMs > STALE_AFTER_MS) {
      old.push({ name, path });
    }
  }
  if (old.length === 0) return;
  const commandLines = await listProcesses();
  for (const { name, path } of old) {
    if (commandLines.includes(name)) continue;
    await removeStateDirectory(path).catch((error) => console.warn(`E2E: ${path} bleibt liegen: ${error.message}`));
  }
};
