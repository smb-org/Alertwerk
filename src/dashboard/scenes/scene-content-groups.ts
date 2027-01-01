/** Inhalt eines Widgets rechts in der Szene: eingeklappte Gruppen, ihr Stand in einer Zeile und der fremde Wert eines Felds. Ohne React. */
import type { HotWordsSettings } from "../../shared/hot-words";
import type { TextImageSettings } from "../../shared/text-image";
import type { WidgetKind, WidgetView } from "../../shared/widgets";
import type { EditorMedia } from "../editor/preview";
import { contentFieldLabel, formatLabels, hideLimitText, isAddressBlocked, itemLabel, operatorLabels, scheduleText, sizeLabels } from "../widgets/widget-texts";
import { pickedItem, type HotWordsValues, type TextImageValues } from "../widgets/widget-values";
import type { ContentInputs } from "./scene-content";

export type ContentGroup = "style" | "setup" | "chat" | "lists" | "hint";

export const groupTitles: Record<ContentGroup, string> = {
  style: "Schrift und Farben", setup: "Name, Format, Zeitplan", chat: "Im Chat bedienen", lists: "Füllwörter und Bots", hint: "Vor dem Stream prüfen"
};

const groupsOfKind: Record<WidgetKind, readonly ContentGroup[]> = { text_image: ["style", "setup"], hot_words: ["chat", "lists"], web_page: ["hint"] };

/** Was unter dem oft Gebrauchten steht, zu Beginn eingeklappt. */
export const contentGroups = (kind: string): readonly ContentGroup[] =>
  Object.hasOwn(groupsOfKind, kind) ? groupsOfKind[kind as WidgetKind] : [];

/** In welcher Gruppe ein Feld steht; `null`, wenn es immer zu sehen ist. */
export function groupOfProblem(kind: string, field: string): ContentGroup | null {
  const [part = ""] = field.split(/[.[]/u);
  if (kind === "hot_words") return part === "operators" ? "chat" : part === "extra_fillers" || part === "ignored_logins" ? "lists" : null;
  if (kind !== "text_image") return null;
  if (part === "items") return /\.(?:font|size|color|background)$/u.test(field) ? "style" : null;
  return "setup";
}

const counted = (count: number, one: string, many: string): string => count === 0 ? `keine ${many}` : `${String(count)} ${count === 1 ? one : many}`;

/** Der Stand in der Zeile einer Gruppe, aus den Eingaben. `picked` ist der gewählte Eintrag von „Text und Bild“. */
export function groupSummary(group: ContentGroup, inputs: ContentInputs, picked: number): string {
  if (group === "hint") return "Einmal einblenden, in OBS nachsehen";
  if (group === "chat" || group === "lists") {
    const { operators, extra_fillers, ignored_logins } = inputs as unknown as HotWordsValues;
    return group === "chat" ? `${operatorLabels[operators]} · !hotwords`
      : `${counted(extra_fillers.length, "Füllwort", "Füllwörter")} · ${counted(ignored_logins.length, "Bot", "Bots")}`;
  }
  const { items, format, schedule, every_min, rotate_s } = inputs as unknown as TextImageValues;
  if (group === "style") {
    const { index, item } = pickedItem(items, picked);
    return item ? `Eintrag ${String(index + 1)} · ${item.font} · ${sizeLabels[item.size]}` : "Noch kein Eintrag";
  }
  return [formatLabels[format], schedule ? `alle ${every_min} min` : "dauernd", ...(items.length > 1 ? [`Wechsel ${rotate_s} s`] : [])].join(" · ");
}

/** Mehr Einträge einer Liste nennt der Hinweis nicht einzeln. */
const LIST_SHOWN = 5;

function listText(entries: readonly string[]): string {
  if (entries.length === 0) return "keine";
  const rest = entries.length - LIST_SHOWN;
  return entries.slice(0, LIST_SHOWN).join(", ") + (rest > 0 ? ` und ${rest === 1 ? "ein weiterer" : `${String(rest)} weitere`}` : "");
}

/** Der gespeicherte Wert; `theirs` ist das Widget von nebenan. Von einer Adresse kennt das Dashboard nur den Host. */
function valueText(field: string, { name, settings, ...page }: WidgetView, media: readonly EditorMedia[]): string {
  if (field === "name") return name;
  if (field === "address") return page.address_host ?? (isAddressBlocked(page) ? "gesperrt" : "keine");
  const words = settings as unknown as HotWordsSettings;
  const images = settings as unknown as TextImageSettings;
  switch (field) {
    case "w": case "h": return `${String(settings[field])} Pixel`;
    case "min_persons": return `${String(words.min_persons)} ${words.min_persons === 1 ? "Person" : "Personen"}`;
    case "auto_hide_min": return words.auto_hide_min === null ? hideLimitText : `${String(words.auto_hide_min)} ${words.auto_hide_min === 1 ? "Minute" : "Minuten"}`;
    case "operators": return operatorLabels[words.operators];
    case "extra_fillers": case "ignored_logins": return listText(words[field]);
    case "items": return listText(images.items.map((item) => itemLabel(item, media)));
    case "format": return formatLabels[images.format];
    case "schedule": return images.schedule ? scheduleText(images.schedule) : "dauernd";
    case "rotate_s": return `alle ${String(images.rotate_s)} Sekunden`;
    default: return String(settings[field]);
  }
}

/** „Einträge: 9“, für den Hinweis „nebenan geändert“. */
export const othersText = (field: string, theirs: WidgetView, media: readonly EditorMedia[]): string =>
  `${contentFieldLabel(field)}: ${valueText(field, theirs, media)}`;
