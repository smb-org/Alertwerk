import { HOT_WORDS_LIMITS, isEmoteId, type SevenTvEmote } from "../../shared/hot-words";
import { storedSchemaVersion } from "../changes/context";
import { isRecord, parseJson, readLimitedResponseText } from "../helpers";
import type { WidgetContext } from "./context";
import { WIDGET_SCHEMA_VERSION } from "./live";

/*
 * The emotes of 7TV for Hot Words: those of the channel and the global ones, each list with its own row in `kv`. Only a task
 * after the alarm tick fetches them, and only `sevenTvEmote` is for the chat, which must not wait for the network.
 */

/** From the beginning of one attempt to the next, whether it worked or not. */
export const SEVENTV_PAUSE_MS = 10 * 60_000;
/** How long one of the two requests may take, with its body. */
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const MAX_EMOTES = 3_000;
/**
 * A name is what somebody types: without a space, since that ends a word, and no longer than a word may be. Of a longer one
 * the label would show only the beginning, and nobody would see a blocked term behind it.
 */
const NAME = new RegExp(`^\\S{1,${String(HOT_WORDS_LIMITS.wordLength)}}$`, "u");

export const SEVENTV_CHANNEL_KEY = "seventv_channel";
const GLOBAL_KEY = "seventv_global";
const TRIED_KEY = "seventv_tried_at";
/** In test mode nothing is fetched without it: many tests have widgets, and none may reach the network. */
export const SEVENTV_TEST_KEY = "test_seventv";

/** As it is stored: a large channel has about a thousand, and a value has to fit into a row. */
type StoredEmote = [name: string, id: string, animated: 0 | 1];

type SevenTvContext = Pick<WidgetContext, "sql" | "readKv" | "writeKv" | "isActivated" | "isSuspended" | "runtime" | "testMode">;

/** The emote with exactly this name, one of the channel before a global one. Reads the database once, then the memory. */
export function sevenTvEmote(ctx: Pick<WidgetContext, "readKv" | "runtime">, name: string): SevenTvEmote | undefined {
  ctx.runtime.sevenTv ??= new Map([GLOBAL_KEY, SEVENTV_CHANNEL_KEY].flatMap((key) =>
    ((parseJson(ctx.readKv(key)) ?? []) as StoredEmote[]).filter(([known]) => NAME.test(known))
      .map(([known, id, animated]) => [known, { id, animated: animated === 1 }])));
  return ctx.runtime.sevenTv.get(name);
}

/**
 * When to fetch the lists, null for never: as long as one is missing, and while Hot Words is shown. Asked for every plan of an
 * alarm, so it does not read the lists.
 */
export function nextSevenTvAt(ctx: SevenTvContext, now: number): number | null {
  if (!mayFetch(ctx)) return null;
  const { shown } = ctx.sql.exec<{ shown: number }>(`SELECT COUNT(*) AS shown
    FROM widget_live JOIN widget ON widget.id = widget_live.widget_id
    WHERE widget.kind = 'hot_words' AND widget_live.hide_at > ?`, now).one();
  const { lists } = ctx.sql.exec<{ lists: number }>("SELECT COUNT(*) AS lists FROM kv WHERE key IN (?, ?)",
    SEVENTV_CHANNEL_KEY, GLOBAL_KEY).one();
  if (shown === 0 && lists === 2) return null;
  return Math.max(ctx.runtime.sevenTvTriedAt, Number(ctx.readKv(TRIED_KEY)) || 0) + SEVENTV_PAUSE_MS;
}

/** Forgets the lists once there is no Hot Words any more, however it was removed. */
export function dropUnusedSevenTv(ctx: SevenTvContext): void {
  if (hasHotWords(ctx)) return;
  ctx.sql.exec("DELETE FROM kv WHERE key IN (?, ?, ?)", SEVENTV_CHANNEL_KEY, GLOBAL_KEY, TRIED_KEY);
  ctx.runtime.sevenTv = null;
  ctx.runtime.sevenTvTriedAt = 0;
}

/**
 * Fetches both lists, one after the other. Neither needs the other, and one that fails stays as it was. The attempt is noted
 * before anything can fail, in memory as well: whatever happens, the next one is not due at once.
 */
export async function refreshSevenTv(ctx: SevenTvContext & { fetcher: typeof fetch }, now: number): Promise<void> {
  ctx.runtime.sevenTvTriedAt = now;
  ctx.writeKv(TRIED_KEY, String(now));
  await refreshList(ctx, SEVENTV_CHANNEL_KEY, `users/twitch/${ctx.readKv("channel_id") ?? ""}`);
  await refreshList(ctx, GLOBAL_KEY, "emote-sets/global");
}

async function refreshList(ctx: SevenTvContext & { fetcher: typeof fetch }, key: string, path: string): Promise<void> {
  if (!mayFetch(ctx)) return;
  try {
    const response = await ctx.fetcher(`https://7tv.io/v3/${path}`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    const emotes = await readEmotes(response, key === SEVENTV_CHANNEL_KEY);
    // Meanwhile the widget may be gone, and its lists with it.
    if (mayFetch(ctx)) storeSevenTv(ctx, key, emotes);
  } catch (error) {
    console.error(`${key}_failed: ${error instanceof Error ? error.name : "unknown"}`);
  }
}

async function readEmotes(response: Response, isChannel: boolean): Promise<StoredEmote[]> {
  if (!response.ok) {
    await response.body?.cancel();
    // 7TV does not know the channel.
    if (isChannel && response.status === 404) return [];
    throw new Error("seventv_status");
  }
  const body = parseJson(await readLimitedResponseText(response, MAX_RESPONSE_BYTES));
  if (!isRecord(body)) throw new Error("seventv_body");
  // A channel can be without a set, and a set without emotes has no list.
  if (isChannel && body.emote_set === null) return [];
  const set = isChannel ? body.emote_set : body;
  if (!isRecord(set) || typeof set.id !== "string") throw new Error("seventv_body");
  return parseSevenTvEmotes(set.emotes ?? []);
}

/** `emotes` of a set, without what is broken. The name is that of the entry: a channel can rename an emote. */
export function parseSevenTvEmotes(raw: unknown): StoredEmote[] {
  if (!Array.isArray(raw)) throw new TypeError("seventv_emotes");
  const emotes: StoredEmote[] = [];
  for (const entry of raw as unknown[]) {
    if (emotes.length >= MAX_EMOTES) break;
    if (!isRecord(entry) || !isRecord(entry.data)) continue;
    const { name, id, data: { animated } } = entry;
    if (typeof name !== "string" || !NAME.test(name) || !isEmoteId(id) || typeof animated !== "boolean") continue;
    emotes.push([name, id, animated ? 1 : 0]);
  }
  return emotes;
}

export function storeSevenTv(ctx: Pick<WidgetContext, "writeKv" | "runtime">, key: string, emotes: StoredEmote[]): void {
  ctx.writeKv(key, JSON.stringify(emotes));
  ctx.runtime.sevenTv = null;
}

function mayFetch(ctx: SevenTvContext): boolean {
  if (ctx.testMode && ctx.readKv(SEVENTV_TEST_KEY) !== "true") return false;
  return ctx.isActivated() && !ctx.isSuspended() && hasHotWords(ctx);
}

/** The alarm can be planned in the middle of the migrations, when there is no table yet. */
function hasHotWords(ctx: Pick<WidgetContext, "sql" | "readKv">): boolean {
  return storedSchemaVersion(ctx) >= WIDGET_SCHEMA_VERSION &&
    ctx.sql.exec("SELECT 1 FROM widget WHERE kind = 'hot_words' LIMIT 1").toArray().length > 0;
}
