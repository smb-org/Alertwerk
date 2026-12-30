import { env, runInDurableObject } from "cloudflare:test";
import { expect, vi } from "vitest";
import { createLinkId, signSceneLink } from "../../src/crypto";
import type { WorkerEnvironment } from "../../src/index";
import { call, send, type Channel, type Json, type Person } from "./restore-fixtures";

// Scenes, alerts in them and their pages, laid out directly in the tables, past the routes and the history.

export interface TestOverlay { key: string; name: string; w: number; h: number; linkId: string; token: string }
export interface AlertPlace { on?: boolean; x?: number | null; y?: number | null; sw?: number | null }
interface OverlayObject { refreshOverlayTokens(): Promise<void> }

const linkKey = (): string => (env as unknown as WorkerEnvironment).LINK_KEY!;
const inChannel = <T>(channelId: string, run: (object: OverlayObject, sql: SqlStorage) => T | Promise<T>): Promise<T> =>
  runInDurableObject(env.CHANNEL.getByName(channelId), (object, state) => run(object as unknown as OverlayObject, state.storage.sql));

/** A further scene, with its token known to the object. */
export async function addOverlay(channelId: string,
  options: Partial<Pick<TestOverlay, "name" | "w" | "h" | "linkId">> = {}): Promise<TestOverlay> {
  const { name = "IRL", w = 1280, h = 720, linkId = createLinkId() } = options;
  const key = crypto.randomUUID();
  await inChannel(channelId, async (object, sql) => {
    sql.exec("INSERT INTO overlay (record_id, name, w, h, link_id, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      key, name, w, h, linkId, Date.now());
    await object.refreshOverlayTokens();
  });
  return { key, name, w, h, linkId, token: await signSceneLink(linkKey(), channelId, linkId) };
}

/** Deletes a scene and leaves its rows for alerts and widgets behind. */
export const removeOverlay = (channelId: string, key: string): Promise<void> => inChannel(channelId, async (object, sql) => {
  sql.exec("DELETE FROM overlay WHERE record_id = ?", key);
  await object.refreshOverlayTokens();
});

/** The row of an alert in a scene, also in `main`; without a place it has none of its own. */
export const placeAlert = (channelId: string, overlay: string, alertId: number, place: AlertPlace = {}): Promise<void> =>
  inChannel(channelId, (_object, sql) => {
    const { on = true, x = null, y = null, sw = null } = place;
    sql.exec(`INSERT OR REPLACE INTO overlay_alert (overlay, alert_record_id, x, y, sw, "on")
      SELECT ?, record_id, ?, ?, ?, ? FROM alert WHERE id = ?`, overlay, x, y, sw, on ? 1 : 0, alertId);
  });

/** Where an alert of `GET /alerts` is in a scene now: what a request to move it has to name as `from`. */
function alertPlaceNow({ doc, places }: Json, overlay: unknown): Record<"x" | "y" | "sw", number> {
  const own = (places as Json[]).find((place) => place.overlay === overlay)?.place as Json | null | undefined;
  const { x = 0, y = 0, sw = 100 } = (own ?? (doc as Json | null)?.frame ?? {}) as Partial<Record<"x" | "y" | "sw", number>>;
  return { x, y, sw };
}

/**
 * Switches and moves alerts in a scene through `PUT /overlays/:key/content`. An item has the `id` and `record_id` of the
 * alert, `on` if the switch is meant, and the fields `x`, `y` and `sw` as they are to be; `from` is what is stored now.
 */
export async function putAlertsInScene(channel: Channel, overlay: unknown, items: readonly Json[], by: Person = channel):
Promise<{ status: number; body: Json | null }> {
  const alerts = (await call(channel, "GET", "/alerts")).alerts as Json[];
  const content = items.map((item) => {
    const { x, y, sw, ...rest } = item;
    const row = alerts.find(({ id }) => id === item.id);
    const now = row ? alertPlaceNow(row, overlay) : { x: 0, y: 0, sw: 100 };
    const moved = Object.entries({ x, y, sw }).filter(([, to]) => to !== undefined)
      .map(([field, to]) => [field, { from: now[field as "x" | "y" | "sw"], to }]);
    return { ...rest, ...Object.fromEntries(moved) as Json };
  });
  const response = await send(channel, "PUT", `/overlays/${String(overlay)}/content`, { alerts: content }, by);
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) as Json : null };
}

/** The request with which a page opens its socket. */
export const socketRequest = (token: string, role = "overlay", headers: Record<string, string> = {}): Request =>
  new Request(`https://alertwerk.test/ws?r=${role}`, {
    headers: { ...headers, upgrade: "websocket", "sec-websocket-protocol": `alertwerk.v1, tok.${token}` }
  });

export interface OverlayPage {
  socket: WebSocket;
  messages: Array<Record<string, unknown>>;
  closed: Array<{ code: number; reason: string }>;
  /** Everything sent to the page so far has arrived: the pong travels behind it on the same socket. */
  settle(): Promise<void>;
}

/** Opens the page of a scene through `fetch` of the Worker or of the object. Without `hello`: only the connection. */
export async function openPage(fetch: (request: Request) => Promise<Response>, token: string,
  options: { hello?: boolean; caps?: string[] } = {}): Promise<OverlayPage> {
  const response = await fetch(socketRequest(token));
  expect(response.status).toBe(101);
  const { webSocket: socket } = response as Response & { webSocket: WebSocket };
  let pongs = 0;
  const page: OverlayPage = { socket, messages: [], closed: [], settle: async () => {
    const before = pongs;
    socket.send("ping");
    await vi.waitFor(() => expect(pongs).toBe(before + 1));
  } };
  socket.addEventListener("message", ({ data }) => {
    if (data === "pong") pongs += 1;
    else page.messages.push(JSON.parse(String(data)) as Record<string, unknown>);
  });
  socket.addEventListener("close", ({ code, reason }) => { page.closed.push({ code, reason }); });
  socket.accept();
  if (options.hello ?? true) {
    socket.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080, ...(options.caps ? { caps: options.caps } : {}) }));
  }
  return page;
}
