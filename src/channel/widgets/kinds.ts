import type { HotWordsSettings } from "../../shared/hot-words";
import type { TextImageData, TextImageSettings } from "../../shared/text-image";
import type { WidgetContext } from "./context";
import { parseRound, roundView, startRound, type HotWordsRound } from "./hot-words-round";

/** What a kind does on the server with `widget_live.data`, which only the kind itself understands. */
export interface ServerWidgetKind {
  /** Whether there is nothing to show with these settings. */
  isEmpty(settings: Record<string, unknown>): boolean;
  /** The data at the moment the widget is shown. */
  start(settings: Record<string, unknown>): unknown;
  /** The data out of what is stored, checked. The others get this, or what the kind has in memory, and trust both. */
  read(stored: unknown): unknown;
  /** What the overlay gets of the data. */
  view(data: unknown, settings: Record<string, unknown>, blockTerms: readonly string[], mediaUrl: WidgetContext["mediaUrl"]): unknown;
  /** Code of a notice for the dashboard, or null. */
  notice(data: unknown): string | null;
}

const WITHOUT_DATA: ServerWidgetKind = {
  isEmpty: () => false, start: () => null, read: () => null, view: () => null, notice: () => null
};

const HOT_WORDS: ServerWidgetKind = {
  isEmpty: () => false,
  start: () => startRound(),
  read: (stored) => parseRound(stored) ?? startRound(),
  view: (data, settings, blockTerms) => roundView(data as HotWordsRound, settings as unknown as HotWordsSettings, blockTerms),
  notice: (data) => (data as HotWordsRound).capped ? "capped" : null
};

/** Nothing is stored: what it shows at a time follows from the settings and `shown_at`. */
const TEXT_IMAGE: ServerWidgetKind = {
  ...WITHOUT_DATA,
  isEmpty: (settings) => itemsOf(settings).length === 0,
  view(_data, settings, _blockTerms, mediaUrl): TextImageData {
    const ids = new Set(itemsOf(settings).flatMap(({ media_id }) => media_id ?? []));
    return { media: Object.fromEntries([...ids].flatMap((id) => {
      const url = mediaUrl(id);
      return url === null ? [] : [[String(id), url]];
    })) };
  }
};

const KINDS = new Map<string, ServerWidgetKind>([["hot_words", HOT_WORDS], ["text_image", TEXT_IMAGE]]);

function itemsOf(settings: Record<string, unknown>): TextImageSettings["items"] {
  return (settings as unknown as TextImageSettings).items;
}

/** An unknown kind has no data. */
export function serverKind(kind: string): ServerWidgetKind {
  return KINDS.get(kind) ?? WITHOUT_DATA;
}
