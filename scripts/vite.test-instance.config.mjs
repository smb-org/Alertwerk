import { defineConfig } from "vite";
import baseConfig from "../vite.config.ts";

const OUTPUT_PLUGIN = "vite-plugin-cloudflare:output-config";

/**
 * Wie vite.config.ts, aber ohne .wrangler/deploy/config.json: Diese Datei leitet jedes `wrangler deploy` im Checkout um
 * und würde nach dem Aufräumen ins Leere zeigen. Das Plugin hat dafür keine Option, deshalb entfällt sein writeBundle.
 */
export default defineConfig(async (env) => {
  const config = await baseConfig(env);
  const plugins = (await Promise.all(config.plugins.flat(Infinity))).flat(Infinity);
  const output = plugins.find((plugin) => plugin && plugin.name === OUTPUT_PLUGIN);
  if (!output?.writeBundle) throw new Error(`${OUTPUT_PLUGIN} hat kein writeBundle mehr; Umleitung neu prüfen`);
  delete output.writeBundle;
  return { ...config, plugins };
});
