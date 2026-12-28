/** What a kind does on the server with `widget_live.data`, which only the kind itself understands. */
export interface ServerWidgetKind {
  /** The data at the moment the widget is shown. */
  start(settings: Record<string, unknown>): unknown;
  /** What the overlay gets of the data. */
  view(data: unknown, settings: Record<string, unknown>): unknown;
  /** Code of a notice for the dashboard, or null. */
  notice(data: unknown): string | null;
}

const WITHOUT_DATA: ServerWidgetKind = { start: () => null, view: () => null, notice: () => null };

const KINDS = new Map<string, ServerWidgetKind>([["hot_words", { ...WITHOUT_DATA }]]);

/** An unknown kind has no data. */
export function serverKind(kind: string): ServerWidgetKind {
  return KINDS.get(kind) ?? WITHOUT_DATA;
}
