/** The media tokens of the further scenes. They are only in memory; the one of the first scene is in `kv`. */
import { isLinkId, signSceneLink } from "../../crypto";
import type { ChangeContext } from "../changes/context";
import { readOverlayLinks } from "./read";

/** Key of a scene to the token and the link id it was signed for. */
export type OverlayTokens = Map<string, { linkId: string; token: string }>;

type Sql = Pick<ChangeContext, "sql">;

function linkIdOf(ctx: Sql, key: string): string | undefined {
  return readOverlayLinks(ctx).find((link) => link.key === key)?.linkId;
}

/** Brings `tokens` in line with the stored scenes. Without a key, and for a link id that cannot be signed, there is none. */
export async function refreshOverlayTokens(ctx: Sql, tokens: OverlayTokens, linkKey: string | null, channelId: string | null): Promise<void> {
  const links = linkKey && channelId ? readOverlayLinks(ctx).filter(({ linkId }) => isLinkId(linkId)) : [];
  const known = new Set(links.map(({ key }) => key));
  for (const key of tokens.keys()) if (!known.has(key)) tokens.delete(key);
  await Promise.all(links.map(async ({ key, linkId }) => {
    if (tokens.get(key)?.linkId === linkId) return;
    const token = await signSceneLink(linkKey!, channelId!, linkId);
    // The scene may have got a new link meanwhile, and its token may already be here.
    if (linkIdOf(ctx, key) === linkId) tokens.set(key, { linkId, token });
  }));
}

/** The token of a scene, null as soon as it does not belong to its stored link id any more. */
export function overlayTokenOf(ctx: Sql, tokens: OverlayTokens, key: string): string | null {
  const entry = tokens.get(key);
  return entry !== undefined && linkIdOf(ctx, key) === entry.linkId ? entry.token : null;
}
