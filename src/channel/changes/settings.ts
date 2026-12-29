import { MAIN_OVERLAY } from "../constants";
import { isRecord } from "../helpers";
import type { ChangeContext } from "./context";

/** The parts of `config` that are named, stored and restored on their own. A key without a group cannot be saved. */
export const CONFIG_GROUPS = {
  scene: ["alert_box"],
  background: ["scene_bg"],
  timezone: ["timezone"],
  follow_wave: ["follow_wave"],
  gift_filter: ["platform_gift_user_id", "suppress_anonymous_gifts"],
  limits: ["queue_max", "chat_global_cap_per_min"]
} as const;

/** Settings with their own row in `kv`. */
export const OWN_ROW = { block_terms: "block_terms", voice: "voice_default", topfi: "topfi" } as const;

export type SettingsGroup = keyof typeof CONFIG_GROUPS | keyof typeof OWN_ROW;

/** All that `PUT /config` can change. */
export const CONFIG_ROUTE_GROUPS: readonly SettingsGroup[] =
  [...Object.keys(CONFIG_GROUPS) as Array<keyof typeof CONFIG_GROUPS>, "block_terms"];

/**
 * What is stored for a group, null for an unknown one. A setting that was never saved is missing; if the stored text is
 * broken, it is kept as `unreadable`. The settings of Topfi always name its scene, also the first one and if they were never
 * saved, so that a first move can be taken back.
 */
export function readSettings(ctx: Pick<ChangeContext, "readKv">, group: string): Record<string, unknown> | null {
  const keys: readonly string[] | null = Object.hasOwn(CONFIG_GROUPS, group)
    ? CONFIG_GROUPS[group as keyof typeof CONFIG_GROUPS] : null;
  if (!keys && !Object.hasOwn(OWN_ROW, group)) return null;
  const stored = ctx.readKv(keys ? "config" : OWN_ROW[group as keyof typeof OWN_ROW]);
  if (stored === null || stored === "null") return group === "topfi" ? { overlay: MAIN_OVERLAY } : {};
  let value: unknown;
  try { value = JSON.parse(stored); } catch { return { unreadable: stored }; }
  if (group === "block_terms") return { block_terms: value };
  if (!isRecord(value)) return { unreadable: stored };
  if (group === "topfi") return { ...value, overlay: typeof value.overlay === "string" && value.overlay ? value.overlay : MAIN_OVERLAY };
  return keys ? Object.fromEntries(Object.entries(value).filter(([key]) => keys.includes(key))) : value;
}
