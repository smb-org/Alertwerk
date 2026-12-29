import { useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { FONT_FAMILIES } from "../../shared/compose";
import {
  defaultTextImageItem, defaultTextImageSettings, TEXT_IMAGE_ITEMS_MAX, TEXT_IMAGE_TEXT_MAX, textImageSize,
  type TextImageFormat, type TextImageItem, type TextImageSettings
} from "../../shared/text-image";
import { WIDGET_NAME_MAX, widgetKindInfo } from "../../shared/widgets";
import { uniqueColors } from "../color/color";
import { ColorField } from "../color/ColorField";
import { request } from "../data/api";
import { keys } from "../data/keys";
import type { EditorMedia } from "../editor/preview";
import { WidgetScenePreview } from "../editor/WidgetScenePreview";
import { Icon } from "../shell/icons";
import { hashOf } from "../shell/views";
import { useWidgetDraft, wholeNumber, type WidgetFields, type WidgetFormProps } from "./widget-draft";
import { formatLabels, textImageLabels, widgetFieldText } from "./widget-texts";
import { Field, FieldHelp } from "./WidgetField";

const textImage = widgetKindInfo("text_image")!;
const noMedia: EditorMedia[] = [];
const sizeLabels: Record<TextImageItem["size"], string> = { s: "Klein", m: "Mittel", l: "Groß" };

/** `background` bleibt stehen, solange `isClear` gilt: Wer „ohne“ nur ausprobiert, bekommt seine Farbe zurück. */
interface ItemFields extends Omit<TextImageItem, "background"> { background: string; isClear: boolean }

/** `schedule` sagt, ob nach Zeitplan; dessen Zahlen bleiben auch ohne ihn stehen. */
interface TextImageFields {
  items: ItemFields[];
  rotate_s: string;
  schedule: boolean;
  every_min: string;
  for_s: string;
  format: TextImageFormat;
}

const itemFields = ({ background, ...item }: TextImageItem): ItemFields =>
  ({ ...item, background: background ?? defaultTextImageItem().background!, isClear: background === null });
const itemOf = ({ isClear, background, ...item }: ItemFields): TextImageItem => ({ ...item, background: isClear ? null : background });

const fields: WidgetFields<TextImageFields> = {
  read(settings) {
    const { items, rotate_s, schedule, format } = { ...defaultTextImageSettings(), ...settings } as TextImageSettings;
    const { every_min, for_s } = schedule ?? { every_min: 20, for_s: 30 };
    return { items: items.map(itemFields), rotate_s: String(rotate_s), schedule: schedule !== null,
      every_min: String(every_min), for_s: String(for_s), format };
  },
  check: ({ items, rotate_s, schedule, every_min, for_s, format }) => textImage.validate({ items: items.map(itemOf),
    rotate_s: wholeNumber(rotate_s), schedule: schedule ? { every_min: wholeNumber(every_min), for_s: wholeNumber(for_s) } : null, format })
};

export function TextImageForm(props: WidgetFormProps) {
  const { draft, edit, problems } = useWidgetDraft(props, fields);
  /** `turn` zählt jede Wahl: Das Farbfeld gehört zu genau einem Eintrag, auch wenn ein anderer an dessen Stelle rückt. */
  const [picked, setPicked] = useState({ index: 0, turn: 0 });
  const chips = useRef<HTMLDivElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const mediaQuery = useQuery({
    queryKey: keys.media(props.channelId),
    queryFn: ({ signal }) => request<{ media?: EditorMedia[] }>(`/api/c/${encodeURIComponent(props.channelId)}/media`, { signal })
  });
  const media = mediaQuery.data?.media ?? noMedia;
  if (!draft) return null;

  const { items, format } = draft;
  // Nach dem Löschen des letzten Eintrags kann „Verwerfen“ ihn zurückbringen: Dann ist er gewählt.
  const index = Math.max(0, Math.min(picked.index, items.length - 1));
  const item = items[index];
  const errorOf = (field: string): string => problems[field] === undefined ? "" : widgetFieldText(field, problems[field]);
  const pick = (next: number) => setPicked(({ turn }) => ({ index: next, turn: turn + 1 }));
  const focusLater = (element: () => HTMLElement | null | undefined) => { window.requestAnimationFrame(() => element()?.focus()); };
  const chipAt = (at: number) => chips.current?.querySelectorAll("button")[at];
  const editItem = (patch: Partial<ItemFields>) =>
    edit({ items: items.map((other, at) => at === index ? { ...other, ...patch } : other) });

  function add(): void {
    const { font, size, color, background, isClear } = items.at(-1) ?? itemFields(defaultTextImageItem());
    edit({ items: [...items, { ...itemFields(defaultTextImageItem()), font, size, color, background, isClear }] });
    pick(items.length);
    focusLater(() => document.getElementById("wg-text"));
  }

  function move(by: -1 | 1): void {
    const next = [...items];
    next.splice(index + by, 0, ...next.splice(index, 1));
    edit({ items: next });
    pick(index + by);
    // Am Ende der Reihe ist der Knopf gesperrt und verlöre den Fokus.
    if (index + by === 0 || index + by === items.length - 1) focusLater(() => chipAt(index + by));
  }

  function remove(): void {
    const rest = items.filter((_, at) => at !== index);
    // Unter zwei Einträgen ist der Wechsel nicht zu sehen und darf das Speichern nicht aufhalten.
    edit({ items: rest, ...(rest.length < 2 && problems.rotate_s ? { rotate_s: String(defaultTextImageSettings().rotate_s) } : {}) });
    pick(Math.min(index, rest.length - 1));
    focusLater(() => rest.length > 0 ? chipAt(Math.min(index, rest.length - 1)) : addButton.current);
  }

  const number = (field: "rotate_s" | "every_min" | "for_s", label: string, error: string, help: string) =>
    <input className="wg-number" inputMode="numeric" autoComplete="off" aria-label={label} aria-describedby={help} aria-invalid={error !== ""}
      value={draft[field]}
      onChange={(event) => edit({ [field]: event.currentTarget.value, ...(field === "rotate_s" ? {} : { schedule: true }) })} />;
  const [everyError, forError] = [errorOf("schedule.every_min"), errorOf("schedule.for_s")];
  const rotateError = errorOf("rotate_s");

  return <div className="wg-text-image">
    <div className="wg-form">
      <Field id="wg-name" label="Name" error={errorOf("name")}>
        {(aria) => <input {...aria} className="wg-name" data-widget-name maxLength={WIDGET_NAME_MAX} autoComplete="off"
          value={draft.name} onChange={(event) => edit({ name: event.currentTarget.value })} />}
      </Field>
      <Field id="wg-format" label={textImageLabels.format} error={errorOf("format")}>
        {(aria) => <select {...aria} value={format} onChange={(event) => edit({ format: event.currentTarget.value as TextImageFormat })}>
          {Object.entries(formatLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>}
      </Field>
      <fieldset className="wg-operators wg-schedule">
        <legend>{textImageLabels.schedule}</legend>
        <label><input type="radio" name="wg-schedule" checked={!draft.schedule} onChange={() => edit({ schedule: false })} />dauernd</label>
        <div className="wg-sentence">
          <label><input type="radio" name="wg-schedule" aria-label="nach Zeitplan" checked={draft.schedule}
            onChange={() => edit({ schedule: true })} />alle</label>
          {number("every_min", "Abstand in Minuten", everyError, "wg-schedule-help")}<span>Minuten für</span>
          {number("for_s", "Dauer in Sekunden", forError, "wg-schedule-help")}<span>Sekunden</span>
        </div>
        <FieldHelp id="wg-schedule" error={everyError || forError} />
      </fieldset>
      {items.length > 1 && <fieldset className="wg-operators wg-schedule">
        <legend>{textImageLabels.rotate_s}</legend>
        <div className="wg-sentence">
          <span>alle</span>{number("rotate_s", "Wechsel in Sekunden", rotateError, "wg-rotate-help")}<span>Sekunden</span>
        </div>
        <FieldHelp id="wg-rotate" error={rotateError} />
      </fieldset>}
    </div>

    {item && <ItemPreview item={item} format={format} media={media} />}

    <div className="wg-items">
      <h3 id="wg-items-title">{textImageLabels.items}</h3>
      {items.length > 0
        ? <div ref={chips} className="mt-segments wg-picks" role="group" aria-labelledby="wg-items-title">
          {items.map((other, at) => {
            const label = `${String(at + 1)} ${labelOf(other, media)}`;
            const isWrong = Object.keys(problems).some((field) => field.startsWith(`items[${String(at)}]`));
            return <button type="button" key={at} aria-pressed={at === index} title={label}
              aria-label={isWrong ? `${label}, unvollständig` : undefined} onClick={() => pick(at)}>
              {isWrong && <Icon name="warning" size={16} />}<span>{label}</span></button>;
          })}
        </div>
        : <span className="mt-muted">Noch kein Eintrag.</span>}
      <button type="button" ref={addButton} className="mt-link" disabled={items.length >= TEXT_IMAGE_ITEMS_MAX} onClick={add}>
        Eintrag hinzufügen</button>
      {items.length >= TEXT_IMAGE_ITEMS_MAX && <span className="mt-muted">{widgetFieldText("items", "limit_reached")}</span>}
    </div>

    {item && <div className="wg-item">
      <div className="wg-form">
        <Field id="wg-image" label="Bild" error={errorOf(`items[${String(index)}].media_id`)}
          help={mediaQuery.isError ? "Die Bilder konnten nicht geladen werden."
            : <>Neue Bilder lädst du unter „<a href={hashOf("media")}>Material</a>“ hoch.</>}>
          {(aria) => <ImageSelect aria={aria} value={item.media_id} media={media} isLoaded={mediaQuery.data !== undefined}
            onChange={(media_id) => editItem({ media_id })} />}
        </Field>
        <Field id="wg-text" label="Text" error={errorOf(`items[${String(index)}].text`)}>
          {(aria) => <textarea {...aria} rows={2} maxLength={TEXT_IMAGE_TEXT_MAX} value={item.text}
            onChange={(event) => editItem({ text: event.currentTarget.value })} />}
        </Field>
      </div>
      <div className="wg-style">
        <div className="wg-field">
          <label htmlFor="wg-font">Schrift</label>
          <select id="wg-font" value={item.font} onChange={(event) => editItem({ font: event.currentTarget.value })}>
            {[...FONT_FAMILIES].map((font) => <option key={font} value={font}>{font}</option>)}
          </select>
        </div>
        <div className="wg-field">
          <span className="wg-label" id="wg-size-label">Größe</span>
          <div className="mt-segments" role="group" aria-labelledby="wg-size-label">
            {(["s", "m", "l"] as const).map((size) => <button type="button" key={size} aria-pressed={item.size === size}
              onClick={() => editItem({ size })}>{sizeLabels[size]}</button>)}
          </div>
        </div>
        <ItemColor key={`color ${String(picked.turn)}`} label="Farbe" name="widget-color" value={item.color} items={items}
          onChange={(color) => editItem({ color })} />
        <div className="wg-background">
          {item.isClear
            ? <div className="wg-field"><span className="wg-label">Hintergrund</span><p className="mt-muted">durchsichtig</p></div>
            : <ItemColor key={`background ${String(picked.turn)}`} label="Hintergrund" name="widget-background" value={item.background}
              items={items} onChange={(background) => editItem({ background })} />}
          <label className="wg-clear"><input type="checkbox" aria-label="Ohne Hintergrund" checked={item.isClear}
            onChange={(event) => editItem({ isClear: event.currentTarget.checked })} />ohne</label>
        </div>
      </div>
      <div className="mt-actions">
        <button type="button" className="mt-link" disabled={index === 0} onClick={() => move(-1)}>Nach vorn</button>
        <button type="button" className="mt-link" disabled={index === items.length - 1} onClick={() => move(1)}>Nach hinten</button>
        <button type="button" className="mt-link mt-danger" onClick={remove}>Eintrag löschen</button>
      </div>
    </div>}
  </div>;
}

/** Der gewählte Eintrag, gezeichnet wie im Overlay; die Zahlen des Wechsels dürfen dabei gerade ungültig sein. */
function ItemPreview({ item, format, media }: { item: ItemFields; format: TextImageFormat; media: readonly EditorMedia[] }) {
  const settings = useMemo(() => ({ ...defaultTextImageSettings(), format, items: [itemOf(item)] }), [item, format]);
  const { w, h } = textImageSize(format);
  // Höchstens so groß wie im Overlay, und die hohen Formate nicht höher als 240 px.
  return <div className="wg-preview" style={{ aspectRatio: `${String(w)} / ${String(h)}`, maxWidth: `${String(Math.min(w, 240 * w / h))}px` }}
    role="img" aria-label="Vorschau des Eintrags">
    <WidgetScenePreview id={0} kind="text_image" name="" settings={settings} media={media} />
  </div>;
}

function ImageSelect({ aria, value, media, isLoaded, onChange }: { aria: object; value: number | null; media: readonly EditorMedia[];
  isLoaded: boolean; onChange: (id: number | null) => void }) {
  const images = media.filter(({ kind }) => kind === "image").sort((a, b) => a.name.localeCompare(b.name, "de"));
  return <select {...aria} value={value ?? ""} onChange={(event) =>
    onChange(event.currentTarget.value === "" ? null : Number(event.currentTarget.value))}>
    <option value="">Kein Bild</option>
    {value !== null && !images.some(({ id }) => id === value) && <option value={value}>{isLoaded ? "Bild fehlt" : "Gewähltes Bild"}</option>}
    {images.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
  </select>;
}

/** Zeigt die Farbe schon während des Ziehens in der Vorschau; ein verworfener Zug stellt die von davor wieder her. */
function ItemColor({ label, name, value, items, onChange }: { label: string; name: string; value: string; items: readonly ItemFields[];
  onChange: (color: string) => void }) {
  const before = useRef<string | null>(null);
  return <ColorField label={label} name={name} value={value} usedTitle="Im Widget benutzt"
    used={uniqueColors(items.flatMap(({ color, background, isClear }) => isClear ? [color] : [color, background]))}
    onPreview={(color) => { before.current ??= value; onChange(color); }}
    onCommit={(color) => { before.current = null; onChange(color); }}
    onCancel={() => {
      if (before.current !== null) onChange(before.current);
      before.current = null;
    }} />;
}

/** Woran ein Eintrag in der Reihe zu erkennen ist. */
function labelOf({ text, media_id }: ItemFields, media: readonly EditorMedia[]): string {
  const [line] = text.trim().split("\n");
  return line || (media_id === null ? "leer" : media.find(({ id }) => id === media_id)?.name ?? "Bild");
}
