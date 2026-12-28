import { useEffect } from "react";
import { isMac } from "../platform";

/** Strg/Cmd+K öffnet die Suche, außer ein anderes Dialogfenster ist offen. */
export function useSearchShortcut(open: () => void): void {
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "k") return;
      // Am Mac löscht Strg+K in Textfeldern bis zum Zeilenende, das bleibt so.
      if (!event.metaKey && isMac() && event.target instanceof Element &&
          event.target.closest("input,textarea,[contenteditable]")) return;
      if (document.querySelector("dialog[open]")) return;
      event.preventDefault();
      open();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open]);
}
