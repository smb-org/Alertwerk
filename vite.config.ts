import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig(({ command }) => ({
  plugins: [
    tailwindcss(),
    react(),
    cloudflare({
      inspectorPort: false,
      // The pinned plugin's local Miniflare runtime supports dates through 2026-09-04.
      ...(command === "serve" ? { config: { compatibility_date: "2026-09-04" } } : {}),
    }),
  ],
  publicDir: "assets",
  server: {
    port: 22173,
    strictPort: true,
    // Under `vite dev` the ASSETS binding goes through Vite's host check. The worker reads starter assets
    // from this synthetic host; `.invalid` never resolves (RFC 2606), so no real site can use it.
    allowedHosts: ["alertwerk-assets.invalid"]
  },
  build: { assetsDir: "_app", sourcemap: true },
}));
