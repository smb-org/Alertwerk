import type { HotWordsSettings } from "../../shared/hot-words";
import type { TextImageData, TextImageSettings } from "../../shared/text-image";
import { widgetMedia } from "../changes/references";
import { parseRound, roundView, startRound, type HotWordsRound } from "./hot-words-round";

/** What a kind makes the data for the pages of one scene from. */
export interface WidgetViewSource {
  data: unknown;
  settings: Record<string, unknown>;
  blockTerms: readonly string[];
  /** The addresses of images for that scene. */
  mediaUrl(id: number): string | null;
  /** The address of a web page as the pages may get it (`shownAddress`), else null. */
  address: string | null;
  /** Since when the widget is shown in that scene. */
  since: number;
}

/** What a kind does on the server with `widget_live.data`, which only the kind itself understands. */
export interface ServerWidgetKind {
  /** Whether there is nothing to show with these settings. `hasAddress`: whether an address is stored for the widget. */
  isEmpty(settings: Record<string, unknown>, hasAddress: boolean): boolean;
  /** The data at the moment the widget is shown. */
  start(settings: Record<string, unknown>): unknown;
  /** The data out of what is stored, checked. The others get this, or what the kind has in memory, and trust both. */
  read(stored: unknown): unknown;
  /** What the pages of a scene get of the data. */
  view(source: WidgetViewSource): unknown;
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
  view: ({ data, settings, blockTerms }) => roundView(data as HotWordsRound, settings as unknown as HotWordsSettings, blockTerms),
  notice: (data) => (data as HotWordsRound).capped ? "capped" : null
};

/** Nothing is stored: what it shows at a time follows from the settings and `shown_at`. */
const TEXT_IMAGE: ServerWidgetKind = {
  ...WITHOUT_DATA,
  isEmpty: (settings) => (settings as unknown as TextImageSettings).items.length === 0,
  view({ settings, mediaUrl }): TextImageData {
    return { media: Object.fromEntries(widgetMedia("text_image", settings).flatMap((id) => {
      const url = mediaUrl(id);
      return url === null ? [] : [[String(id), url]];
    })) };
  }
};

/** Nothing is stored either. `since` tells a page that the widget was shown anew, so that it loads again. */
const WEB_PAGE: ServerWidgetKind = {
  ...WITHOUT_DATA,
  isEmpty: (_settings, hasAddress) => !hasAddress,
  view: ({ address, since }) => address === null ? null : { address, since }
};

const KINDS = new Map<string, ServerWidgetKind>([["hot_words", HOT_WORDS], ["text_image", TEXT_IMAGE], ["web_page", WEB_PAGE]]);

/** An unknown kind has no data. */
export function serverKind(kind: string): ServerWidgetKind {
  return KINDS.get(kind) ?? WITHOUT_DATA;
}
