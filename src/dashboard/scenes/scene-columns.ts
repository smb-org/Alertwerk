/** Die Seitenspalten des Szenen-Editors: wie viele Spalten passen und welche offen ist. */

/** 3: Liste, Bühne, Einstellungen. 2: höchstens eine Seitenspalte. 1: alles untereinander, ohne Einklappen. */
export type ColumnCount = 1 | 2 | 3;
export type SideColumn = "list" | "settings";
export type OpenColumns = Readonly<Record<SideColumn, boolean>>;

const STORAGE_KEY = "alertwerk-scene-columns";
const ALL_OPEN: OpenColumns = { list: true, settings: true };

export function columnCount(width: number, height: number): ColumnCount {
  return width < 900 || height < 560 ? 1 : width < 1100 ? 2 : 3;
}

/** Nach einem Druck auf den Knopf der Spalte. Passt nur eine Seitenspalte, klappt die andere ein. */
export function toggledColumns(open: OpenColumns, column: SideColumn, count: ColumnCount): OpenColumns {
  return { ...(count === 2 ? { list: false, settings: false } : open), [column]: !open[column] };
}

/** Was dieser Browser sich gemerkt hat; ohne Brauchbares sind beide offen. */
export function readKeptColumns(): OpenColumns {
  try {
    const kept = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "null") as Partial<Record<SideColumn, unknown>> | null;
    return { list: kept?.list !== false, settings: kept?.settings !== false };
  } catch { return ALL_OPEN; }
}

export function keepColumns(open: OpenColumns): void {
  try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(open)); } catch { /* Dann gilt es nur, bis die Szene zu ist. */ }
}
