/* Die Eingaben jeder Widget-Art: lesen, prüfen, Adresse. Ohne React. */
import { defaultHotWordsSettings, type HotWordsSettings } from "../../shared/hot-words";
import {
  defaultTextImageItem, defaultTextImageSettings, type TextImageFormat, type TextImageItem, type TextImageSettings
} from "../../shared/text-image";
import { checkWebPageAddress, defaultWebPageSettings, type WebPageSettings } from "../../shared/web-page";
import { WIDGET_NAME_MAX, widgetKindInfo, type WidgetKind, type WidgetKindInfo } from "../../shared/widgets";

/** Feld und Code eines Fehlers, von der eigenen Prüfung oder vom Server. */
export type Problems = Partial<Record<string, string>>;

/** Womit sich die Arten unterscheiden. */
export interface WidgetFields<Fields> {
  /** Die Eingaben zu gespeicherten Einstellungen. Kann der Server sie nicht lesen, liefert er `{}`. */
  read(settings: Record<string, unknown>): Fields;
  /** Die Einstellungen zu den Eingaben, geprüft wie auf dem Server. */
  check(fields: Fields): ReturnType<WidgetKindInfo["validate"]>;
  /** Die eingegebene Adresse einer Art, die eine hat, ohne Leerraum am Rand; leer heißt unverändert. */
  address?(fields: Fields): string;
  /** Eingaben, die nur zusammen eine Einstellung ergeben, und wie diese heißt. Jede andere heißt wie ihre Einstellung. */
  partOf?: Partial<Record<keyof Fields, string>>;
}

/** Die Eingaben samt Namen. */
export type Named<Fields> = Fields & { name: string };

/** `Number` läse auch „0x5“ und „1e1“. */
export function wholeNumber(text: string): number {
  return /^[0-9]{1,4}$/u.test(text.trim()) ? Number(text) : Number.NaN;
}

const hotWords = widgetKindInfo("hot_words")!;
const textImage = widgetKindInfo("text_image")!;
const webPage = widgetKindInfo("web_page")!;

export type HotWordsListField = "extra_fillers" | "ignored_logins";
export type HotWordsNumberField = "entries" | "min_persons" | "auto_hide_min";
export type HotWordsValues = Pick<HotWordsSettings, "operators" | HotWordsListField> & Record<HotWordsNumberField, string>;

/** Je Liste getippt, aber noch nicht hinzugefügt. */
export type TypedWords = Record<HotWordsListField, string>;
export const noTypedWords: TypedWords = { extra_fillers: "", ignored_logins: "" };
export const hasTypedWords = (typed: TypedWords): boolean => Object.values(typed).some((text) => text.trim() !== "");

export const hotWordsFields: WidgetFields<HotWordsValues> = {
  read(settings) {
    const { entries, min_persons, operators, auto_hide_min, extra_fillers, ignored_logins } =
      { ...defaultHotWordsSettings(), ...settings } as HotWordsSettings;
    return { entries: String(entries), min_persons: String(min_persons), operators,
      auto_hide_min: auto_hide_min === null ? "" : String(auto_hide_min), extra_fillers, ignored_logins };
  },
  check: ({ entries, min_persons, operators, auto_hide_min, extra_fillers, ignored_logins }) =>
    hotWords.validate({ entries: wholeNumber(entries), min_persons: wholeNumber(min_persons), operators,
      auto_hide_min: auto_hide_min.trim() === "" ? null : wholeNumber(auto_hide_min), extra_fillers, ignored_logins })
};

/** `background` bleibt stehen, solange `isClear` gilt: Wer „ohne“ nur ausprobiert, bekommt seine Farbe zurück. */
export interface ItemValues extends Omit<TextImageItem, "background"> { background: string; isClear: boolean }

/** `schedule` sagt, ob nach Zeitplan; dessen Zahlen bleiben auch ohne ihn stehen. */
export interface TextImageValues {
  items: ItemValues[];
  rotate_s: string;
  schedule: boolean;
  every_min: string;
  for_s: string;
  format: TextImageFormat;
}

export const itemValues = ({ background, ...item }: TextImageItem): ItemValues =>
  ({ ...item, background: background ?? defaultTextImageItem().background!, isClear: background === null });
export const itemOf = ({ isClear, background, ...item }: ItemValues): TextImageItem => ({ ...item, background: isClear ? null : background });

/** Der gewählte Eintrag, ohne Einträge keiner. */
export function pickedItem(items: readonly ItemValues[], picked: number): { index: number; item: ItemValues | undefined } {
  // Nach dem Löschen des letzten Eintrags kann „Verwerfen“ ihn zurückbringen: Dann ist er gewählt.
  const index = Math.max(0, Math.min(picked, items.length - 1));
  return { index, item: items[index] };
}

export const textImageFields: WidgetFields<TextImageValues> = {
  read(settings) {
    const { items, rotate_s, schedule, format } = { ...defaultTextImageSettings(), ...settings } as TextImageSettings;
    const { every_min, for_s } = schedule ?? { every_min: 20, for_s: 30 };
    return { items: items.map(itemValues), rotate_s: String(rotate_s), schedule: schedule !== null,
      every_min: String(every_min), for_s: String(for_s), format };
  },
  check: ({ items, rotate_s, schedule, every_min, for_s, format }) => textImage.validate({ items: items.map(itemOf),
    rotate_s: wholeNumber(rotate_s), schedule: schedule ? { every_min: wholeNumber(every_min), for_s: wholeNumber(for_s) } : null, format }),
  partOf: { every_min: "schedule", for_s: "schedule" }
};

/** `address` ist nur, was gerade eingegeben wird: Die gespeicherte kennt das Dashboard nicht. */
export interface WebPageValues { address: string; w: string; h: string }

export const webPageFields: WidgetFields<WebPageValues> = {
  read(settings) {
    const { w, h } = { ...defaultWebPageSettings(), ...settings } as WebPageSettings;
    return { address: "", w: String(w), h: String(h) };
  },
  check: ({ w, h }) => webPage.validate({ w: wholeNumber(w), h: wholeNumber(h) }),
  address: ({ address }) => address.trim()
};

/** Die Eingaben einer Art; `null`, wenn diese Fassung sie nicht kennt. */
export function widgetFieldsOf(kind: string): WidgetFields<object> | null {
  const fields: Record<WidgetKind, WidgetFields<object>> = { hot_words: hotWordsFields, text_image: textImageFields, web_page: webPageFields };
  return Object.hasOwn(fields, kind) ? fields[kind as WidgetKind] : null;
}

/** Eine eingetippte Adresse, geprüft wie auf dem Server, soweit das Dashboard es kann. Kein Fehler nennt sie. */
export const checkTypedAddress = (address: string) => checkWebPageAddress(address, globalThis.location?.hostname ?? null);

/** Was an Name, Einstellungen und Adresse nicht gilt. */
export function problemsOf<Fields>(draft: Named<Fields>, fields: WidgetFields<Fields>): Problems {
  const name = draft.name.trim();
  const checked = fields.check(draft);
  const address = fields.address?.(draft);
  const page = address ? checkTypedAddress(address) : null;
  return {
    ...(page && !page.ok ? { address: page.code } : {}),
    ...(name.length === 0 || name.length > WIDGET_NAME_MAX ? { name: "text" } : {}),
    ...(checked.ok ? {} : Object.fromEntries(checked.fields.map(({ field, code }) => [field, code])))
  };
}

/** Nur Geändertes; die Einstellungen ersetzt der Server als Ganzes, sie gehen deshalb vollständig mit. */
export function changesOf<Fields>(draft: Named<Fields>, began: Named<Fields> | undefined, fields: WidgetFields<Fields>):
  { name?: string; settings?: Record<string, unknown>; address?: string } {
  const address = fields.address?.(draft);
  const name = draft.name.trim();
  const now = fields.check(draft);
  const before = began && fields.check(began);
  return {
    ...(address ? { address } : {}),
    ...(name === began?.name ? {} : { name }),
    ...(!now.ok || (before?.ok && JSON.stringify(now.settings) === JSON.stringify(before.settings)) ? {} : { settings: now.settings })
  };
}

/** Ohne die Fehler, die eine Änderung an `inputs` erledigt: ein abgelehntes `items[2].text` mit jeder an `items`. */
export const withoutProblemsAt = (problems: Problems, inputs: object): Problems => Object.fromEntries(Object.entries(problems)
  .filter(([field]) => !field.split(/[.[]/u).some((part) => Object.hasOwn(inputs, part))));
