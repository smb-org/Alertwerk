/**
 * Geänderter Inhalt eines Widgets im Entwurf der Szene: Name, Einstellungen und die getippte Adresse einer fremden Seite.
 * Reine Funktionen wie in `scene-draft.ts`; wann Inhalt gilt oder ruht, entscheidet der Entwurf dort.
 *
 * Ein Feld ist der Name, die Adresse oder eine Einstellung als Ganzes, auch wenn sie mehrere Eingaben hat (Zeitplan) oder
 * eine Liste ist. Die getippte Adresse ist geheim: Sie steht nur in `inputs.address` und im Auftrag, nach außen geht ihr Host.
 */
import type { WidgetContentChange } from "../../shared/overlays";
import type { WidgetView } from "../../shared/widgets";
import { changesOf, checkTypedAddress, hasTypedWords, noTypedWords, problemsOf, widgetFieldsOf, withoutProblemsAt, type Named, type Problems,
  type TypedWords } from "../widgets/widget-values";

/** Die Eingaben einer Art samt Namen, wie die Felder sie halten. */
export type ContentInputs = Named<Record<string, unknown>>;

/** Der gespeicherte Stand, an dem sich „geändert“ misst: der, mit dem die Eingabe begann, oder der zuletzt abgeglichene. */
interface ContentBase { print: string; name: string; settings: Record<string, unknown>; address_revision: number | null }

export interface ContentDraft {
  kind: string;
  base: ContentBase;
  /** Auch gerade Ungültiges. */
  inputs: ContentInputs;
  /** Getippt, aber noch nicht hinzugefügt. */
  typed: TypedWords;
  /** Felder, die hier und nebenan geändert sind, bis jemand entscheidet. Es zählen die, die sich noch unterscheiden. */
  contested: readonly string[];
  /** Was der Server abgelehnt hat, bis sich das Feld ändert. */
  refused: Problems;
}

/** Was eine Eingabe ändert. */
export interface ContentPatch { inputs?: Partial<ContentInputs>; typed?: Partial<TypedWords> }

const ADDRESS = "address";
const isSame = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

const baseOf = ({ content_print, name, settings, address_revision }: WidgetView): ContentBase =>
  ({ print: content_print, name, settings, address_revision });

function readInputs(kind: string, { name, settings }: Pick<ContentBase, "name" | "settings">): ContentInputs {
  return { name, ...widgetFieldsOf(kind)!.read(settings) };
}

/** Zu welchem Feld eine Eingabe gehört. */
const fieldOf = (kind: string, input: string): string =>
  (widgetFieldsOf(kind)!.partOf as Partial<Record<string, string>> | undefined)?.[input] ?? input;

const fieldsOf = (kind: string, inputs: ContentInputs): string[] => [...new Set(Object.keys(inputs).map((input) => fieldOf(kind, input)))];

/** Die Eingaben eines Felds. */
const inputsAt = (kind: string, inputs: ContentInputs, field: string): Partial<ContentInputs> =>
  Object.fromEntries(Object.entries(inputs).filter(([input]) => fieldOf(kind, input) === field));

/** Nur diese eine Einstellung, geprüft; was sonst gerade ungültig ist, zählt dabei nicht. */
const checkSetting = (kind: string, inputs: ContentInputs, field: string) => {
  const fields = widgetFieldsOf(kind)!;
  return fields.check({ ...fields.read({}), ...inputsAt(kind, inputs, field) });
};

/** Ein Feld, wie es gespeichert würde, zum Vergleichen; Ungültiges, wie es dasteht. */
function comparable(kind: string, inputs: ContentInputs, field: string): string {
  if (field === "name") return inputs.name.trim();
  if (field === ADDRESS) return String(inputs[ADDRESS]).trim();
  const checked = checkSetting(kind, inputs, field);
  return checked.ok ? JSON.stringify(checked.settings[field]) : `ungültig ${JSON.stringify(inputsAt(kind, inputs, field))}`;
}

const differs = (kind: string, a: ContentInputs, b: ContentInputs) => (field: string): boolean =>
  comparable(kind, a, field) !== comparable(kind, b, field);

/** `null`, wenn diese Fassung die Art nicht kennt. */
export const beginContent = (widget: WidgetView): ContentDraft | null => widgetFieldsOf(widget.kind) && {
  kind: widget.kind, base: baseOf(widget), inputs: readInputs(widget.kind, widget), typed: noTypedWords, contested: [], refused: {}
};

/** Die Prüfung nutzt den gespeicherten Inhaltsstand, auf dem die aktuellen Eingaben beruhen. */
export function copyExpectations(widget: WidgetView, content: ContentDraft | null): {
  expected_content_print: string;
  expected_address_revision: number | null;
} {
  return content ? { expected_content_print: content.base.print, expected_address_revision: content.base.address_revision }
    : { expected_content_print: widget.content_print, expected_address_revision: widget.address_revision };
}

/** Beginnt am gespeicherten Stand der Kopie und übernimmt nur die hier geänderten Felder des Originals. */
export function contentForCopy(source: ContentDraft | undefined, copy: WidgetView): ContentDraft | null {
  const result = beginContent(copy);
  if (!result || !source || source.kind !== copy.kind) return result;
  const fields = changedFields(source);
  if (fields.length === 0) return result;
  const inputs = Object.assign({}, ...fields.map((field) => inputsAt(source.kind, source.inputs, field)));
  return editContent(result, { inputs });
}

export const editContent = (content: ContentDraft, { inputs = {}, typed = {} }: ContentPatch): ContentDraft => ({ ...content,
  inputs: { ...content.inputs, ...inputs }, typed: { ...content.typed, ...typed }, refused: withoutProblemsAt(content.refused, inputs) });

/** Felder, die sich beim Speichern ändern würden. Ein Leerzeichen am Ende des Namens etwa zählt nicht. */
export const changedFields = ({ kind, base, inputs }: ContentDraft): string[] =>
  fieldsOf(kind, inputs).filter(differs(kind, inputs, readInputs(kind, base)));

/** Ob etwas verloren ginge. */
export const isContentChanged = (content: ContentDraft): boolean => hasTypedWords(content.typed) || changedFields(content).length > 0;

/** Ob alles dasteht wie an der Grundlage, Zeichen für Zeichen. */
export function isContentBlank({ kind, base, inputs, typed }: ContentDraft): boolean {
  const before = readInputs(kind, base);
  return !hasTypedWords(typed) && Object.keys(inputs).every((input) => isSame(inputs[input], before[input]));
}

/** Worüber zu entscheiden ist. */
export function contestedFields(content: ContentDraft): string[] {
  if (content.contested.length === 0) return [];
  const changed = changedFields(content);
  return content.contested.filter((field) => changed.includes(field));
}

const isSameBase = (a: ContentBase, b: ContentBase): boolean => a.print === b.print && a.address_revision === b.address_revision;

/** Felder, die sich zwischen zwei gespeicherten Ständen unterscheiden. */
function movedFields(kind: string, before: ContentBase, now: ContentBase): string[] {
  const theirs = readInputs(kind, now);
  return [...fieldsOf(kind, theirs).filter(differs(kind, readInputs(kind, before), theirs)),
    // Ob die gespeicherte Adresse die getippte ist, weiß hier niemand.
    ...(now.address_revision === before.address_revision ? [] : [ADDRESS])];
}

/** Was `syncContent` zwischen `before` und `after` still von nebenan übernommen hat; dazu der Name, wie er jetzt gespeichert ist. */
export function takenFields(before: ContentDraft, after: ContentDraft): { name: string; fields: string[] } {
  const isMine = new Set(changedFields(before));
  return { name: after.base.name, fields: isSameBase(before.base, after.base) ? []
    : movedFields(before.kind, before.base, after.base).filter((field) => !isMine.has(field)) };
}

/**
 * Unter zwei Einträgen zeigt „Text und Bild“ den Wechsel nicht. Hat der Abgleich die übrigen genommen, hielte ein ungültiger das
 * Speichern auf, ohne dass ihn jemand sieht: Dann gilt wieder der Wert der Grundlage.
 */
function withoutHiddenProblem(content: ContentDraft): ContentDraft {
  const { kind, base, inputs } = content;
  const isHidden = Array.isArray(inputs.items) && inputs.items.length < 2;
  return isHidden && contentProblems(content).rotate_s !== undefined
    ? editContent(content, { inputs: inputsAt(kind, readInputs(kind, base), "rotate_s") }) : content;
}

/**
 * Gleicht mit dem gespeicherten Stand ab, der danach die Grundlage ist. Nur nebenan geänderte Felder übernehmen den fremden
 * Wert, nur hier geänderte bleiben. Sind beide verschieden geändert, bleibt die eigene Eingabe, und das Feld ist strittig.
 */
export function syncContent(content: ContentDraft, widget: WidgetView): ContentDraft {
  const { kind, base, inputs } = content;
  const now = baseOf(widget);
  if (isSameBase(now, base)) return content;
  const theirs = readInputs(kind, now);
  const isMine = new Set(changedFields(content));
  const contested = new Set(content.contested);
  const result = { ...content, base: now };
  for (const field of movedFields(kind, base, now)) {
    contested.delete(field);
    if (!isMine.has(field)) {
      const taken = inputsAt(kind, theirs, field);
      result.inputs = { ...result.inputs, ...taken };
      result.refused = withoutProblemsAt(result.refused, taken);
    } else if (field === ADDRESS || differs(kind, inputs, theirs)(field)) contested.add(field);
  }
  return withoutHiddenProblem({ ...result, contested: [...contested] });
}

/** „Meine Eingaben behalten“: Sie gelten gegen die Grundlage, und die ist der gezeigte Stand. */
export const keepInputs = (content: ContentDraft): ContentDraft => ({ ...content, contested: [] });

/** „Stand von nebenan übernehmen“: In den strittigen Feldern fällt alles Eigene weg, auch Getipptes. */
export function takeInputs(content: ContentDraft): ContentDraft {
  const { kind, base } = content;
  const theirs = readInputs(kind, base);
  const fields = contestedFields(content);
  const taken: Partial<ContentInputs> = Object.assign({}, ...fields.map((field) => inputsAt(kind, theirs, field)));
  const typed = Object.fromEntries(Object.keys(content.typed).filter((field) => fields.includes(field)).map((field) => [field, ""]));
  return withoutHiddenProblem({ ...editContent(content, { inputs: taken, typed }), contested: [] });
}

/** Alle Fehler für die Felder, die eigenen und die vom Server. */
export const contentProblems = ({ kind, inputs, refused }: ContentDraft): Problems =>
  ({ ...refused, ...problemsOf<object>(inputs, widgetFieldsOf(kind)!) });

/** Was das Speichern aufhält: Feld und Fehler, ohne `code` Getipptes, das noch nicht hinzugefügt ist. */
export function contentObstacle(content: ContentDraft): { field: string; code?: string } | null {
  const changed = changedFields(content);
  const sendsSettings = changed.some((field) => field !== "name" && field !== ADDRESS);
  const problems = Object.entries(problemsOf<object>(content.inputs, widgetFieldsOf(content.kind)!));
  // Die Einstellungen gehen als Ganzes mit: Dann zählt auch ein Fehler an einer, die niemand geändert hat.
  const found = problems.find(([field]) => field === "name" || field === ADDRESS ? changed.includes(field) : sendsSettings);
  if (found) return { field: found[0], code: found[1]! };
  const waiting = Object.entries(content.typed).find(([, text]) => text.trim() !== "");
  return waiting ? { field: waiting[0] } : null;
}

/** Der Teil des Auftrags. Gilt nur, wenn weder `contestedFields` noch `contentObstacle` etwas nennen. */
export function contentRequest({ kind, base, inputs }: ContentDraft): Pick<WidgetContentChange, "content" | "address"> {
  const { address, ...parts } = changesOf<object>(inputs, readInputs(kind, base), widgetFieldsOf(kind)!);
  return { ...(Object.keys(parts).length > 0 ? { content: { from: base.print, ...parts } } : {}),
    ...(address ? { address: { to: address, from_revision: base.address_revision } } : {}) };
}

/** Der Host der getippten Adresse, `null` ohne eine gültige. */
function typedHost({ inputs }: ContentDraft): string | null {
  const checked = typeof inputs[ADDRESS] === "string" ? checkTypedAddress(inputs[ADDRESS].trim()) : null;
  return checked?.ok ? checked.host : null;
}

/** Eine geänderte Einstellung für die Anzeige, ohne die ungültigen Einträge einer Liste; `undefined`, wenn sie nicht gilt. */
function soundSetting({ kind, inputs }: ContentDraft, field: string): unknown {
  const checked = checkSetting(kind, inputs, field);
  if (checked.ok) return checked.settings[field];
  const list = inputs[field];
  if (!Array.isArray(list)) return undefined;
  const wrong = new Set(checked.fields.map(({ field: path }) => Number(/\[(\d+)\]/u.exec(path)?.[1] ?? Number.NaN)));
  const again = checkSetting(kind, { ...inputs, [field]: list.filter((_, index) => !wrong.has(index)) }, field);
  return again.ok ? again.settings[field] : undefined;
}

/** Das gespeicherte Widget mit dem Inhalt darüber. Ungültiges zeigt den gespeicherten Wert, von einer Adresse nur den Host. */
export function withContent(widget: WidgetView, content: ContentDraft): WidgetView {
  const changed = changedFields(content);
  const settings = Object.fromEntries(changed.filter((field) => field !== "name" && field !== ADDRESS)
    .map((field) => [field, soundSetting(content, field)] as const).filter(([, value]) => value !== undefined));
  const isNamed = changed.includes("name") && problemsOf<object>(content.inputs, widgetFieldsOf(content.kind)!).name === undefined;
  return { ...widget, ...(isNamed ? { name: content.inputs.name.trim() } : {}),
    settings: { ...widget.settings, ...settings }, address_host: typedHost(content) ?? widget.address_host };
}

/** Trägt ein, was der Server am Inhalt abgelehnt hat. Seine Felder heißen `widgets[i].name`, `….settings.<Feld>`, `….address`. */
export const withRefused = (content: ContentDraft, fields: ReadonlyArray<{ field?: string; code?: string }>): ContentDraft =>
  ({ ...content, refused: Object.fromEntries(fields.map(({ field = "", code = "" }) => [contentFieldOf(field), code]).filter(([field]) => field !== "")) });

/** Das Feld am Widget zu einem aus der Antwort des Servers. */
export const contentFieldOf = (field: string): string => field.replace(/^widgets\[\d+\]\.?(?:settings\.)?/u, "");
