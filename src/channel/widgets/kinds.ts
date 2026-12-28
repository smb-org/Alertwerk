import type { HotWordsSettings } from "../../shared/hot-words";
import { parseRound, roundView, startRound } from "./hot-words-round";

/** What a kind does on the server with `widget_live.data`, which only the kind itself understands. */
export interface ServerWidgetKind {
  /** The data at the moment the widget is shown. */
  start(settings: Record<string, unknown>): unknown;
  /** What the overlay gets of the data. */
  view(data: unknown, settings: Record<string, unknown>, blockTerms: readonly string[]): unknown;
  /** Code of a notice for the dashboard, or null. */
  notice(data: unknown): string | null;
}

const WITHOUT_DATA: ServerWidgetKind = { start: () => null, view: () => null, notice: () => null };

const HOT_WORDS: ServerWidgetKind = {
  start: () => startRound(),
  view: (data, settings, blockTerms) =>
    roundView(parseRound(data) ?? startRound(), settings as unknown as HotWordsSettings, blockTerms),
  notice: (data) => parseRound(data)?.capped ? "capped" : null
};

const KINDS = new Map<string, ServerWidgetKind>([["hot_words", HOT_WORDS]]);

/** An unknown kind has no data. */
export function serverKind(kind: string): ServerWidgetKind {
  return KINDS.get(kind) ?? WITHOUT_DATA;
}
