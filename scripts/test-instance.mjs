export const TEST_WORKER = "alertwerk-test";
export const TEST_BUCKET = "alertwerk-test-media";

/** Abweichungen der gebauten Konfiguration von der Testinstanz; nur eine leere Liste darf deployt werden. */
export function testInstanceProblems(config) {
  const problems = [];
  if (config.name !== TEST_WORKER) problems.push(`Worker-Name ist "${config.name}" statt "${TEST_WORKER}"`);
  if (config.workers_dev !== true) problems.push("workers_dev ist nicht aktiv");
  if (config.route || config.routes?.length) {
    problems.push(`Route gesetzt: ${JSON.stringify(config.route ?? config.routes)}`);
  }
  for (const bucket of config.r2_buckets ?? []) {
    if (bucket.bucket_name !== TEST_BUCKET) {
      problems.push(`R2-Bucket ist "${bucket.bucket_name}" statt "${TEST_BUCKET}"`);
    }
  }
  for (const binding of config.durable_objects?.bindings ?? []) {
    if (binding.script_name) problems.push(`Durable Object ${binding.name} gehört zum Worker "${binding.script_name}"`);
  }
  return problems;
}

/** Nur Trockenlauf-Optionen: --name, --domain, --route, --env oder --config könnten das Ziel ändern. */
export function forbiddenDeployArgs(args) {
  return args.filter((arg, index) =>
    arg !== "--dry-run" && arg !== "--outdir" && !arg.startsWith("--outdir=") &&
    !(args[index - 1] === "--outdir" && !arg.startsWith("-")));
}

/** Build der Testinstanz; `outDir` muss je Aufruf neu sein, damit kein anderer Lauf die geprüften Dateien ändert. */
export function testBuild(outDir) {
  return {
    args: ["node_modules/vite/bin/vite.js", "build", "--config", "scripts/vite.test-instance.config.mjs", "--outDir", outDir],
    env: { ...process.env, CLOUDFLARE_ENV: "test" },
    configPath: `${outDir}/alertwerk/wrangler.json`
  };
}
