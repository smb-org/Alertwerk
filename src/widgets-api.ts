import type { ChangesCaller } from "./changes-api";
import { channelRequest } from "./channel-request";

/** What these routes need of the `ChannelObject`. */
export interface WidgetsChannel { fetch(request: Request): Promise<Response> }

/**
 * The routes of a channel for widgets, or null for any other path. Every role of a channel may use them. Call it behind the
 * checks of origin and content type that every write passes.
 */
export async function handleWidgetsApi(request: Request, _env: Env, channel: WidgetsChannel, _channelId: string, path: string,
  caller: ChangesCaller): Promise<Response | null> {
  const widget = path.match(/^\/widgets\/[1-9][0-9]*$/u);
  const live = path.match(/^\/widgets\/[1-9][0-9]*\/(?:show|hide)$/u);
  if (path === "/widgets" && (request.method === "GET" || request.method === "POST") ||
      widget && (request.method === "PUT" || request.method === "DELETE") ||
      live && request.method === "POST") {
    return channel.fetch(channelRequest(path, request, { actor: caller.actor }));
  }
  return null;
}
