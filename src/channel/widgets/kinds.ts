import type { HotWordsData, HotWordsSettings } from "../../shared/hot-words";
import { parseRound, roundView, startRound, type HotWordsRound } from "./hot-words-round";

/** What a kind does on the server with `widget_live.data`, which only the kind itself understands. */
export interface ServerWidgetKind {
  /** The data at the moment the widget is shown. */
  start(settings: Record<string, unknown>): unknown;
  /** The data out of what is stored, checked. The others get this, or what the kind has in memory, and trust both. */
  read(stored: unknown): unknown;
  /** What the overlay gets of the data. */
  view(data: unknown, settings: Record<string, unknown>, blockTerms: readonly string[]): unknown;
  /** The part of a view, as a text, for which it is sent again if it differs. */
  visible(view: unknown): string;
  /** Code of a notice for the dashboard, or null. */
  notice(data: unknown): string | null;
}

const WITHOUT_DATA: ServerWidgetKind = {
  start: () => null, read: () => null, view: () => null, visible: () => "", notice: () => null
};

const HOT_WORDS: ServerWidgetKind = {
  start: () => startRound(),
  read: (stored) => parseRound(stored) ?? startRound(),
  view: (data, settings, blockTerms) => roundView(data as HotWordsRound, settings as unknown as HotWordsSettings, blockTerms),
  // Only the ranking: how many persons take part changes with almost every message, also with those below the ranking.
  visible: (view) => JSON.stringify((view as HotWordsData).rows),
  notice: (data) => (data as HotWordsRound).capped ? "capped" : null
};

const KINDS = new Map<string, ServerWidgetKind>([["hot_words", HOT_WORDS]]);

/** An unknown kind has no data. */
export function serverKind(kind: string): ServerWidgetKind {
  return KINDS.get(kind) ?? WITHOUT_DATA;
}
