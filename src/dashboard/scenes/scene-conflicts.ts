/**
 * Konflikte um Platz, Größe und den Inhalt von Widgets: Hier und nebenan ist dasselbe Feld geändert. Der Entwurf behält seinen Vergleichswert, bis
 * jemand entscheidet; so lange ist „Speichern“ gesperrt. Reine Funktionen wie in `scene-draft.ts`.
 */
import type { CanvasSize } from "../../shared/types";
import type { WidgetPlace, WidgetView } from "../../shared/widgets";
import { contestedFields as contestedContent, keepInputs, takeInputs } from "./scene-content";
import { comparedPlace, drafted, dropRemoved, FIELDS, fitTopfi, near, otherSceneOfTopfi, pruneDraft, sameSize, savedItem, savedSize,
  takenOutElements, withPlace, type ElementRef, type NamedItem, type PlaceDraft, type SceneData, type SceneDraft, type TopfiDraft } from "./scene-draft";

type SomePlace = Partial<WidgetPlace>;
/** `theirs`: nur die strittigen Felder, wie sie jetzt gespeichert sind. */
export type Conflict =
  | { kind: "size"; theirs: CanvasSize }
  | NamedItem & { theirs: SomePlace }
  /** Inhalt eines Widgets. `theirs` ist es, wie es jetzt gespeichert ist; von seiner Adresse nennt es nur den Host. */
  | { kind: "content"; record_id: string; name: string; fields: readonly string[]; theirs: WidgetView }
  /** `scene`: Topfi liegt inzwischen dort. `misfit`: Nur zusammen mit den eigenen Werten passt `theirs` nicht ins Bild. */
  | { kind: "topfi"; theirs: SomePlace; scene?: string; misfit?: true };

export interface Reconciled { draft: SceneDraft; removed: NamedItem[]; conflicts: Conflict[]; takenOut: NamedItem[] }

/** Felder, die weder den gesehenen noch den gewünschten Wert haben. */
function contestedFields(entry: PlaceDraft, base: WidgetPlace): SomePlace {
  return Object.fromEntries(FIELDS.flatMap((field) => {
    const change = entry[field];
    return change && base[field] !== change.from && !near(base[field], change.to) ? [[field, base[field]]] : [];
  }));
}

const isNone = (fields: SomePlace): boolean => Object.keys(fields).length === 0;

/** Ob Topfi mit eigenen und fremden Werten zusammen über den Rand käme. */
function isMisfit(entry: PlaceDraft, base: WidgetPlace): boolean {
  const wanted = drafted(base, entry);
  const fitting = fitTopfi(wanted);
  return FIELDS.some((field) => !near(wanted[field], fitting[field]));
}

function topfiConflict({ scene, topfi, contested }: SceneDraft, saved: SceneData): Conflict | null {
  if (!topfi || !saved.topfi) return null;
  const theirs = contestedFields(topfi, saved.topfi);
  const now = otherSceneOfTopfi(scene, saved);
  if (now !== null && now !== topfi.from) return { kind: "topfi", theirs, scene: now };
  if (!contested) return null;
  if (!isNone(theirs)) return { kind: "topfi", theirs };
  if (!isMisfit(topfi, saved.topfi)) return null;
  const { y, sw } = saved.topfi;
  return { kind: "topfi", theirs: { ...(topfi.y ? {} : { y }), ...(topfi.sw ? {} : { sw }) }, misfit: true };
}

/**
 * Worüber zu entscheiden ist. Abweichende Plätze und Größen zählen erst, wenn der Server einmal abgelehnt hat; Inhalt, den
 * `pruneDraft` als strittig erkannt hat, sofort, ebenso, dass Topfi verlegt wurde: Hier ist er dann nicht mehr zu sehen.
 */
export function conflictsOf(draft: SceneDraft, saved: SceneData): Conflict[] {
  const result: Conflict[] = [];
  if (draft.contested) {
    const size = savedSize(draft.scene, saved);
    if (draft.size && size && !sameSize(size, draft.size.from) && !sameSize(size, draft.size.to)) result.push({ kind: "size", theirs: size });
    for (const [kind, entries] of [["alert", draft.alerts], ["widget", draft.widgets]] as const) {
      for (const [record_id, entry] of Object.entries(entries)) {
        const item = savedItem(draft.scene, saved, { kind, record_id });
        // Nebenan entfernt ist kein Streit um den Platz; das sagt die Zeile.
        if (!item || entry.isResting || !(entry.placed ?? item.isHere)) continue;
        const base = comparedPlace(draft.scene, item);
        const theirs = base ? contestedFields(entry, base) : {};
        if (!isNone(theirs)) result.push({ kind, record_id, name: item.name, theirs });
      }
    }
  }
  for (const { record_id, content, placed, isResting } of Object.values(draft.widgets)) {
    const theirs = content && saved.widgets?.find((widget) => widget.record_id === record_id);
    if (!theirs || isResting || !(placed ?? theirs.places.some(({ overlay }) => overlay === draft.scene))) continue;
    const fields = contestedContent(content);
    if (fields.length > 0) result.push({ kind: "content", record_id, name: theirs.name, fields, theirs });
  }
  const topfi = topfiConflict(draft, saved);
  return topfi ? [...result, topfi] : result;
}

/** Ob über das Element dieser Zeile zu entscheiden ist, mit `part` nur über seinen Platz oder nur über seinen Inhalt. */
export const isContested = (conflicts: readonly Conflict[], ref: ElementRef, part?: "place" | "content"): boolean => conflicts.some((conflict) => {
  if (conflict.kind === "size") return false;
  if (conflict.kind === "topfi" || ref.kind === "topfi") return conflict.kind === ref.kind && part !== "content";
  const isContent = conflict.kind === "content";
  return (isContent ? "widget" : conflict.kind) === ref.kind && conflict.record_id === ref.record_id &&
    (part === undefined || isContent === (part === "content"));
});

/** Der Abgleich nach einem abgelehnten Speichern, mit frisch geladenem Stand. */
export function reconcileDraft(before: SceneDraft, saved: SceneData): Reconciled {
  const { draft: left, removed } = dropRemoved(before, saved);
  const draft: SceneDraft = { ...left, contested: true };
  return { draft, removed, conflicts: conflictsOf(draft, saved), takenOut: takenOutElements(draft, saved) };
}

/** Ändert die genannten Elemente und Felder; `change` bekommt je Element, was der Entwurf hält. */
function decide(draft: SceneDraft, conflicts: readonly Conflict[],
  change: <T extends PlaceDraft>(entry: T, theirs: SomePlace) => T): SceneDraft {
  const result = { ...draft, alerts: { ...draft.alerts }, widgets: { ...draft.widgets } };
  // Ändert sich der Stand nach dem gezeigten noch einmal, lehnt der Server wieder ab.
  if (conflicts.some(({ kind }) => kind !== "content")) delete result.contested;
  for (const conflict of conflicts) {
    if (conflict.kind === "size" || conflict.kind === "content") continue;
    const { theirs } = conflict;
    if (conflict.kind === "topfi") { if (result.topfi) result.topfi = change(result.topfi, theirs); continue; }
    const list = conflict.kind === "alert" ? result.alerts : result.widgets;
    const entry = list[conflict.record_id];
    if (entry) list[conflict.record_id] = change(entry, theirs);
  }
  return result;
}

/** Entscheidet über den Inhalt, aber nur gegen den gezeigten Stand: Ist inzwischen ein neuerer da, steht die Frage weiter. */
function decideContent(draft: SceneDraft, conflicts: readonly Conflict[], change: typeof keepInputs): SceneDraft {
  const widgets = { ...draft.widgets };
  for (const conflict of conflicts) {
    if (conflict.kind !== "content") continue;
    const { record_id, theirs } = conflict;
    const entry = widgets[record_id];
    const base = entry?.content?.base;
    if (base?.print !== theirs.content_print || base.address_revision !== theirs.address_revision) continue;
    widgets[record_id] = { ...entry!, content: change(entry!.content!) };
  }
  return { ...draft, widgets };
}

/** „Meine Werte behalten“: Sie gelten gegen genau den Stand, den `conflicts` nennt. */
export function keepMine(draft: SceneDraft, saved: SceneData, conflicts: readonly Conflict[]): SceneDraft {
  const result = decide(decideContent(draft, conflicts, keepInputs), conflicts, (entry, theirs) => {
    const next = { ...entry };
    for (const field of FIELDS) {
      const change = next[field];
      const from = theirs[field];
      if (change && from !== undefined) next[field] = { from, to: change.to };
    }
    return next;
  });
  for (const conflict of conflicts) {
    if (conflict.kind === "size" && result.size) result.size = { from: conflict.theirs, to: result.size.to };
    if (conflict.kind !== "topfi" || !result.topfi) continue;
    const entry: TopfiDraft = conflict.scene === undefined ? result.topfi : { ...result.topfi, placed: true, from: conflict.scene };
    const base = saved.topfi && { ...saved.topfi, ...conflict.theirs };
    // Eigene Breite und fremde Höhe ergeben zusammen vielleicht keinen gültigen Platz.
    result.topfi = base ? withPlace(entry, base, fitTopfi(drafted(base, entry))) : entry;
  }
  return pruneDraft(result, saved);
}

/** „Stand von nebenan übernehmen“: Die eigenen Werte der strittigen Felder fallen weg, alles andere bleibt. */
export function takeTheirs(draft: SceneDraft, saved: SceneData, conflicts: readonly Conflict[]): SceneDraft {
  const without = <T extends PlaceDraft>(entry: T, fields: readonly (keyof WidgetPlace)[]): T => {
    const next = { ...entry };
    for (const field of fields) delete next[field];
    return next;
  };
  const result = decide(decideContent(draft, conflicts, takeInputs), conflicts, (entry, theirs) => without(entry, FIELDS.filter((field) => theirs[field] !== undefined)));
  for (const conflict of conflicts) {
    if (conflict.kind === "size") delete result.size;
    if (conflict.kind !== "topfi" || !result.topfi) continue;
    if (conflict.scene !== undefined) delete result.topfi;
    // Breite und Höhe begrenzen einander: Was davon bliebe, passte nicht zum fremden Platz. X hängt an keinem von beiden.
    else if (saved.topfi && isMisfit(result.topfi, saved.topfi)) result.topfi = without(result.topfi, ["y", "sw"]);
  }
  return pruneDraft(result, saved);
}
