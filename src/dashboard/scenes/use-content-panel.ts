/** Was in der rechten Spalte zum Inhalt eines Widgets aufgeklappt und gewählt ist. Gilt, solange die Szene offen ist. */
import { useCallback, useMemo, useState } from "react";
import type { WidgetView } from "../../shared/widgets";
import { usePickedItem, type PickedItem } from "../widgets/TextImageInputs";
import { isWidgetEmpty } from "../widgets/widget-texts";
import { itemOf, pickedItem, type TextImageValues } from "../widgets/widget-values";
import type { ContentInputs } from "./scene-content";
import type { ContentGroup } from "./scene-content-groups";

export interface ContentPanel {
  /** Je Gruppe, nicht je Widget. */
  open: ReadonlySet<ContentGroup>;
  setOpen: (group: ContentGroup, isOpen: boolean) => void;
  /** Der gewählte Eintrag von „Text und Bild“; die Bühne zeichnet denselben. */
  picked: PickedItem;
}

/** `chosen`: die `record_id` des gewählten Widgets. Jedes beginnt mit seinem ersten Eintrag. */
export function useContentPanel(chosen: string | null): ContentPanel {
  const [open, setOpenGroups] = useState<ReadonlySet<ContentGroup>>(new Set());
  const picked = usePickedItem();
  const [seen, setSeen] = useState(chosen);
  if (seen !== chosen) {
    setSeen(chosen);
    picked.pick(0);
  }
  const setOpen = useCallback((group: ContentGroup, isOpen: boolean): void => setOpenGroups((now) => {
    if (now.has(group) === isOpen) return now;
    const next = new Set(now);
    if (isOpen) next.add(group); else next.delete(group);
    return next;
  }), []);
  return { open, setOpen, picked };
}

/** Die Widgets für die Bühne: Von „Text und Bild“ zeichnet sie den Eintrag, der rechts gewählt ist, sonst den ersten. */
export function useDrawnWidgets(widgets: readonly WidgetView[], chosen: WidgetView | undefined, inputs: ContentInputs | undefined,
  index: number): readonly WidgetView[] {
  const entry = chosen?.kind === "text_image" && inputs && !isWidgetEmpty(chosen)
    ? pickedItem((inputs as unknown as TextImageValues).items, index).item : undefined;
  // Als Text, damit die Bühne nur neu zeichnet, was sich geändert hat.
  const print = entry && JSON.stringify(itemOf(entry));
  const recordId = chosen?.record_id;
  return useMemo(() => print === undefined ? widgets : widgets.map((widget) => widget.record_id === recordId
    ? { ...widget, settings: { ...widget.settings, items: [JSON.parse(print) as unknown] } } : widget), [print, recordId, widgets]);
}
