import { useCallback, useState, useSyncExternalStore } from "react";
import { columnCount, keepColumns, readKeptColumns, toggledColumns, type ColumnCount, type OpenColumns,
  type SideColumn } from "./scene-columns";

export interface SceneColumns {
  count: ColumnCount;
  open: OpenColumns;
  toggle: (column: SideColumn) => void;
  /** Klappt eine Spalte auf, weil ein Sprung in sie führt. Gemerkt wird das nicht. */
  reveal: (column: SideColumn) => void;
}

function onResize(notify: () => void): () => void {
  window.addEventListener("resize", notify);
  return () => { window.removeEventListener("resize", notify); };
}

/** Welche Spalten offen sind. Bei zwei Spalten gilt das Gemerkte nicht: Dort beginnt es mit der Liste. */
export function useSceneColumns(): SceneColumns {
  const count = useSyncExternalStore(onResize, () => columnCount(window.innerWidth, window.innerHeight));
  const [kept, setKept] = useState(readKeptColumns);
  const [single, setSingle] = useState<OpenColumns>({ list: true, settings: false });
  const open = count === 1 ? { list: true, settings: true } : count === 2 ? single : kept;

  function toggle(column: SideColumn): void {
    const next = toggledColumns(open, column, count);
    if (count === 2) setSingle(next);
    else { setKept(next); keepColumns(next); }
  }

  const reveal = useCallback((column: SideColumn): void => {
    setKept((now) => ({ ...now, [column]: true }));
    setSingle({ list: column === "list", settings: column === "settings" });
  }, []);

  return { count, open, toggle, reveal };
}
