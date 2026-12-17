import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const requested = Number(process.env.E2E_PORT);
const port = Number.isInteger(requested) && requested >= 1024 && requested <= 65535 ? requested : 22175;
const probe = createServer();
await new Promise((resolve, reject) => {
  probe.once("error", (error) => reject(new Error(`E2E port ${port} is unavailable: ${error.message}`)));
  probe.listen(port, "127.0.0.1", () => probe.close((error) => error ? reject(error) : resolve()));
});

const persistDirectory = await mkdtemp(join(tmpdir(), "alertwerk-e2e-state-"));
const args = ["exec", "wrangler", "--cwd", "dist/alertwerk", "--config", "wrangler.json", "dev",
  "--port", String(port), "--ip", "127.0.0.1",
  "--persist-to", persistDirectory,
  "--var", `TEST_MODE:${process.env.TEST_MODE}`,
  "--var", `SESSION_KEY:${process.env.SESSION_KEY}`,
  "--var", `LINK_KEY:${process.env.LINK_KEY}`,
  "--var", `TOKEN_ENC_KEYS:${process.env.TOKEN_ENC_KEYS}`,
  "--var", `PUBLIC_BASE_URL:${process.env.PUBLIC_BASE_URL}`,
  "--var", `TOPFI_ALLOWED_ORIGINS:${process.env.TOPFI_ALLOWED_ORIGINS}`];
const worker = spawn("pnpm", args, { stdio: "inherit", env: process.env });
const stop = () => worker.kill("SIGTERM");
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
worker.once("exit", (code, signal) => {
  void rm(persistDirectory, { recursive: true, force: true }).finally(() => {
    process.exitCode = code ?? (signal ? 1 : 0);
  });
});
