import type { ChangesCaller } from "./changes-api";
import { channelRequest } from "./channel-request";
import { apiError, apiJson } from "./channel/helpers";
import { MAIN_OVERLAY } from "./channel/constants";
import type { StoredOverlayInfo } from "./channel/overlays/routes";
import { isLinkId, signLink, signSceneLink } from "./crypto";
import type { ChangeActor } from "./shared/changes";
import type { OverlayInfo } from "./shared/overlays";

/** What these routes need of the `ChannelObject`. */
export interface OverlaysChannel {
  fetch(request: Request): Promise<Response>;
  getLinkGenerations(): Promise<{ overlay: number }>;
  getOverlayLinks(): Promise<Array<{ key: string; linkId: string }>>;
  rotateLink(role: "overlay", actor: ChangeActor): Promise<number | string | null>;
}

export interface OverlaysCaller extends ChangesCaller {
  /** Where the pages are and what signs their addresses; null if the Worker cannot sign any. */
  linkConfig: { key: string; base: string } | null;
  /** Of the channel, from the directory. */
  channelStatus: string | null;
}

/**
 * The routes of a channel for its scenes, for the alerts in them and for the scene of Topfi, or null for any other path.
 * Call it behind the checks of origin and content type that every write passes. The answers of the `ChannelObject` have no
 * address. Only here, where the key for the signature is at hand, does each scene get its `url`; its link id comes by a call
 * of its own, so that it cannot get into an answer.
 */
export async function handleOverlaysApi(request: Request, channel: OverlaysChannel, channelId: string, path: string,
  caller: OverlaysCaller): Promise<Response | null> {
  const { role, actor, epoch, linkConfig, channelStatus } = caller;
  const isOwner = role === "owner" || role === "admin";
  const overlay = path.match(/^\/overlays\/[A-Za-z0-9_-]{1,40}$/u);
  const content = path.match(/^\/overlays\/[A-Za-z0-9_-]{1,40}\/content$/u);
  const rotate = path.match(/^\/overlays\/([A-Za-z0-9_-]{1,40})\/rotate$/u);
  const forward = (): Promise<Response> => channel.fetch(channelRequest(path, request, { actor, sessionEpoch: epoch }));

  if ((path === "/alerts/places" || path === "/topfi/overlay") && request.method === "PUT") return forward();
  if (content && request.method === "PUT") return forward();
  if (overlay && request.method === "DELETE") return isOwner ? forward() : apiError("forbidden", 403);

  if (rotate && request.method === "POST") {
    if (!isOwner) return apiError("forbidden", 403);
    if (!linkConfig) return apiError("link_signing_unavailable", 503);
    if (channelStatus !== "active" && channelStatus !== "invited") return apiError("channel_not_active", 409);
    const key = rotate[1]!;
    if (key === MAIN_OVERLAY) {
      const generation = await channel.rotateLink("overlay", actor);
      if (typeof generation === "string") return apiError(generation, generation === "change_history_full" ? 409 : 500);
      if (generation === null) return apiError("channel_not_active", 409);
    } else {
      const response = await forward();
      if (!response.ok) return response;
    }
    const url = (await readUrls(channel, channelId, linkConfig)).get(key);
    return url === undefined ? apiError("overlay_not_found", 404) : apiJson({ url });
  }

  if (path === "/overlays" && (request.method === "GET" || request.method === "POST") || overlay && request.method === "PUT") {
    // Before anything is stored: a scene without an address would be of no use.
    if (!linkConfig) return apiError("link_signing_unavailable", 503);
    const response = await forward();
    if (!response.ok) return response;
    const body = await response.json<StoredOverlayInfo | { overlays: StoredOverlayInfo[] }>();
    const urls = await readUrls(channel, channelId, linkConfig);
    const withUrl = (info: StoredOverlayInfo): OverlayInfo => ({ ...info, url: urls.get(info.key) ?? null });
    return apiJson("overlays" in body ? { overlays: body.overlays.map(withUrl) } : withUrl(body), response.status);
  }
  return null;
}

/** The address of every scene by its key. A link id that cannot be signed has none. */
async function readUrls(channel: OverlaysChannel, channelId: string, { key: secret, base }: { key: string; base: string }):
Promise<Map<string, string>> {
  const [generations, links] = await Promise.all([channel.getLinkGenerations(), channel.getOverlayLinks()]);
  const further = links.filter(({ linkId }) => isLinkId(linkId)).map(async ({ key, linkId }) =>
    [key, `${base}/s/${await signSceneLink(secret, channelId, linkId)}`] as const);
  return new Map([[MAIN_OVERLAY, `${base}/o/${await signLink(secret, channelId, "o", generations.overlay)}`], ...await Promise.all(further)]);
}
