import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { removeStaleStateDirectories, STATE_PREFIX, stopProcessGroup } from "./e2e-state.mjs";

if (process.platform === "win32") process.exit(0);

const idle = "setInterval(() => {}, 1000)";
const root = mkdtempSync(join(tmpdir(), "alertwerk-e2e-state-test-"));
const children = [];
try {
  const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const folder = (name, { old = true } = {}) => {
    const path = join(root, name);
    mkdirSync(join(path, "v3"), { recursive: true });
    if (old) utimesSync(path, dayAgo, dayAgo);
    return path;
  };
  const unused = folder(`${STATE_PREFIX}unused`);
  const used = folder(`${STATE_PREFIX}used`);
  const young = folder(`${STATE_PREFIX}young`, { old: false });
  const foreign = folder("other-folder");
  const link = join(root, `${STATE_PREFIX}link`);
  symlinkSync(foreign, link);

  const server = spawn(process.execPath, ["-e", idle, "--", "--persist-to", used]);
  children.push(server);
  await once(server, "spawn");

  await removeStaleStateDirectories(root);
  assert.ok(!existsSync(unused), "an old unused state folder is removed");
  assert.ok(existsSync(used), "a folder named on a running command line is kept");
  assert.ok(existsSync(young), "a young folder is kept");
  assert.ok(existsSync(link) && existsSync(join(foreign, "v3")), "symlinks and other folders are kept");

  // Elternprozess mit einem Kind, das SIGTERM ignoriert: Beide müssen weg sein.
  const stubborn = `process.on("SIGTERM", () => {}); process.stdout.write("ready"); ${idle}`;
  const parent = spawn(process.execPath, ["-e",
    `require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(stubborn)}], { stdio: "inherit" }); ${idle}`
  ], { detached: true, stdio: ["ignore", "pipe", "inherit"] });
  children.push(parent);
  await once(parent.stdout, "data");
  const closed = once(parent.stdout, "close");
  await stopProcessGroup(parent.pid, 500);
  await closed;
  console.log("E2E state cleanup removes only old unused folders and ends the whole server group");
} finally {
  for (const child of children) child.kill("SIGKILL");
  rmSync(root, { recursive: true, force: true });
}
