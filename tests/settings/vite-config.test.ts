import { readFileSync } from "node:fs";
import type { UserConfig } from "vite";
import { describe, expect, it } from "vitest";
import viteConfig from "../../vite.config";

describe("vite dev server", () => {
  it("allows exactly the synthetic hosts the worker uses to read starter assets", () => {
    const sources = ["src/channel.ts", "src/media.ts"].map((path) => readFileSync(path, "utf8"));
    const hosts = sources.map((source) => source.match(/https:\/\/([a-z0-9.-]+\.invalid)\//u)?.[1]);
    const config = (viteConfig as (env: { command: "serve"; mode: string }) => UserConfig)({
      command: "serve", mode: "development"
    });

    expect(hosts.every(Boolean)).toBe(true);
    expect(config.server?.allowedHosts).toEqual([...new Set(hosts)]);
  });
});
