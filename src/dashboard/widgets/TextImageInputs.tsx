import { useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { FONT_FAMILIES } from "../../shared/compose";
import {
  defaultTextImageItem, defaultTextImageSettings, TEXT_IMAGE_ITEMS_MAX, TEXT_IMAGE_TEXT_MAX, textImageSize,
  type TextImageFormat
} from "../../shared/text-image";
import { WIDGET_NAME_MAX } from "../../shared/widgets";
import { uniqueColors } from "../color/color";
import { ColorField } from "../color/ColorField";
import { request } from "../data/api";
import { keys } from "../data/keys";
import type { EditorMedia } from "../editor/preview";
import { WidgetScenePreview } from "../editor/WidgetScenePreview";
import { Icon } from "../shell/icons";
import { ImagePicker } from "./ImagePicker";
import { formatLabels, imagePickerText, itemLabel, sizeLabels, textImageLabels, widgetFieldText } from "./widget-texts";
import { itemOf, itemValues, pickedItem, type ItemValues, type TextImageValues } from "./widget-values";
import { Field, FieldHelp, problemText, type InputsProps } from "./WidgetField";

const noMedia: EditorMedia[] = [];

type Props = InputsProps<TextImageValues>;

/** Welcher Eintrag gewählt ist. `turn` zählt jede Wahl: Das Farbfeld gehört zu genau einem Eintrag, auch wenn ein
 * anderer an dessen Stelle rückt. */
export interface PickedItem { index: number; turn: number; pick: (index: number) => void }

export function usePickedItem(): PickedItem {
  const [picked, setPicked] = useState({ index: 0, turn: 0 });
  return { ...picked, pick: (index) => setPicked(({ turn }) => ({ index, turn: turn + 1 })) };
}

const editedItems = (items: readonly ItemValues[], index: number, patch: Partial<ItemValues>): ItemValues[] =>
  items.map((other, at) => at === index ? { ...other, ...patch } : other);

function useImages(channelId: string) {
  const query = useQuery({
    queryKey: keys.media(channelId),
    queryFn: ({ signal }) => request<{ media?: EditorMedia[] }>(`/api/c/${encodeURIComponent(channelId)}/media`, { signal })
  });
  return { media: query.data?.media ?? noMedia, isLoaded: query.data !== undefined, isError: query.isError };
}

type EntriesProps = Props & { channelId: string; picked: PickedItem };

/** Alle Gruppen offen, mit der Vorschau des gewählten Eintrags. */
export function TextImageInputs({ channelId, picked, ...props }: EntriesProps) {
  const { media } = useImages(channelId);
  const { item } = pickedItem(props.values.items, picked.index);
  return <div className="wg-text-image">
    <TextImageSetup {...props} />
    {item && <ItemPreview item={item} format={props.values.format} media={media} />}
    <TextImageEntries {...props} channelId={channelId} picked={picked}>
      <TextImageStyle {...props} picked={picked} />
    </TextImageEntries>
  </div>;
}

/** Gruppe: Name, Format, Zeitplan. */
export function TextImageSetup({ values, edit, problems, idPrefix = "wg", isCompact = false }: Props) {
  const { format } = values;
  const number = (field: "rotate_s" | "every_min" | "for_s", label: string, error: string, help: string) =>
    <input className="wg-number" inputMode="numeric" autoComplete="off" aria-label={label} aria-describedby={help} aria-invalid={error !== ""}
      value={values[field]}
      onChange={(event) => edit({ [field]: event.currentTarget.value, ...(field === "rotate_s" ? {} : { schedule: true }) })} />;
  const [everyError, forError] = [problemText(problems, "schedule.every_min"), problemText(problems, "schedule.for_s")];
  const rotateError = problemText(problems, "rotate_s");

  return <div className="wg-form">
    <Field id={`${idPrefix}-name`} label="Name" error={problemText(problems, "name")}>
      {(aria) => <input {...aria} className="wg-name" data-widget-name maxLength={WIDGET_NAME_MAX} autoComplete="off"
        value={values.name} onChange={(event) => edit({ name: event.currentTarget.value })} />}
    </Field>
    <Field id={`${idPrefix}-format`} label={textImageLabels.format} error={problemText(problems, "format")}>
      {(aria) => <select {...aria} value={format} onChange={(event) => edit({ format: event.currentTarget.value as TextImageFormat })}>
        {Object.entries(formatLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>}
    </Field>
    <fieldset className="wg-operators wg-schedule">
      <legend>{textImageLabels.schedule}</legend>
      <label><input type="radio" name={`${idPrefix}-schedule`} checked={!values.schedule} onChange={() => edit({ schedule: false })} />dauernd</label>
      <div className="wg-sentence">
        <label><input type="radio" name={`${idPrefix}-schedule`} aria-label="nach Zeitplan" checked={values.schedule}
          onChange={() => edit({ schedule: true })} />alle</label>
        {number("every_min", "Abstand in Minuten", everyError, `${idPrefix}-schedule-help`)}{isCompact ? <><span>Minuten</span><span className="wg-break" /><span className="wg-sentence-next">für</span></> : <span>Minuten für</span>}
        {number("for_s", "Dauer in Sekunden", forError, `${idPrefix}-schedule-help`)}<span>Sekunden</span>
      </div>
      <FieldHelp id={`${idPrefix}-schedule`} error={everyError || forError} />
    </fieldset>
    {values.items.length > 1 && <fieldset className="wg-operators wg-schedule">
      <legend>{textImageLabels.rotate_s}</legend>
      <div className="wg-sentence">
        <span>alle</span>{number("rotate_s", "Wechsel in Sekunden", rotateError, `${idPrefix}-rotate-help`)}<span>Sekunden</span>
      </div>
      <FieldHelp id={`${idPrefix}-rotate`} error={rotateError} />
    </fieldset>}
  </div>;
}

/**
 * Gruppe: Einträge mit Bild und Text. `children` steht zwischen den Feldern des gewählten Eintrags und seinen Knöpfen;
 * dort liegen in „Widgets“ Schrift und Farben.
 */
export function TextImageEntries({ channelId, values, edit, problems, picked, idPrefix = "wg", isCompact = false, children }:
  EntriesProps & { children?: ReactNode }) {
  const chips = useRef<HTMLDivElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const { media, isLoaded, isError } = useImages(channelId);
  const { items } = values;
  const { index, item } = pickedItem(items, picked.index);
  const { pick } = picked;
  const focusLater = (element: () => HTMLElement | null | undefined) => { window.requestAnimationFrame(() => element()?.focus()); };
  const chipAt = (at: number) => chips.current?.querySelectorAll("button")[at];
  const editItem = (patch: Partial<ItemValues>) => edit({ items: editedItems(items, index, patch) });
  const imageError = problemText(problems, `items[${String(index)}].media_id`);

  function add(): void {
    const { font, size, color, background, isClear } = items.at(-1) ?? itemValues(defaultTextImageItem());
    edit({ items: [...items, { ...itemValues(defaultTextImageItem()), font, size, color, background, isClear }] });
    pick(items.length);
    focusLater(() => document.getElementById(`${idPrefix}-text`));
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

  const addAction = <button type="button" ref={addButton} className="mt-link" disabled={items.length >= TEXT_IMAGE_ITEMS_MAX} onClick={add}>
    {isCompact ? "Neuer Eintrag" : "Eintrag hinzufügen"}</button>;

  return <>
    <div className="wg-items">
      {isCompact ? <span className="wg-label"><span id={`${idPrefix}-items-title`}>{textImageLabels.items}</span>
        <span className="mt-muted">{items.length} von {TEXT_IMAGE_ITEMS_MAX}</span></span>
        : <h3 id={`${idPrefix}-items-title`}>{textImageLabels.items}</h3>}
      {isCompact && addAction}
      {items.length > 0
        ? <div ref={chips} className="mt-segments wg-picks" role="group" aria-labelledby={`${idPrefix}-items-title`}>
          {items.map((other, at) => {
            const label = `${String(at + 1)} ${itemLabel(other, media)}`;
            const isWrong = Object.keys(problems).some((field) => field.startsWith(`items[${String(at)}]`));
            return <button type="button" key={at} aria-pressed={at === index} title={label}
              aria-label={isWrong ? `${label}, unvollständig` : isCompact ? label : undefined} onClick={() => pick(at)}>
              {isWrong && <Icon name="warning" size={16} />}<span>{isCompact ? at + 1 : label}</span></button>;
          })}
        </div>
        : <span className="mt-muted">Noch kein Eintrag.</span>}
      {!isCompact && addAction}
      {!isCompact && items.length >= TEXT_IMAGE_ITEMS_MAX && <span className="mt-muted">{widgetFieldText("items", "limit_reached")}</span>}
    </div>

    {item && <div className="wg-item">
      <div className="wg-form">
        <div className="wg-field" role="group" aria-labelledby={`${idPrefix}-image-label`}>
          <span className="wg-label" id={`${idPrefix}-image-label`}>Bild</span>
          {/* Der Wähler gehört zu genau einem Eintrag: Mit jeder Wahl beginnt er neu. Tauscht ein Abruf den Eintrag aus, merkt er
              es am Inhalt, denn eine Kennung haben Einträge nicht. */}
          <ImagePicker key={picked.turn} id={`${idPrefix}-image`} value={item.media_id} belongsTo={JSON.stringify(itemOf(item))} media={media} isLoaded={isLoaded} isError={isError}
            describedBy={`${idPrefix}-image-help`} isInvalid={imageError !== ""} onChange={(media_id) => editItem({ media_id })} />
          <FieldHelp id={`${idPrefix}-image`} error={imageError} help={isError ? imagePickerText.failed : ""} />
        </div>
        <Field id={`${idPrefix}-text`} label="Text" error={problemText(problems, `items[${String(index)}].text`)}>
          {(aria) => <textarea {...aria} rows={2} maxLength={TEXT_IMAGE_TEXT_MAX} value={item.text}
            onChange={(event) => editItem({ text: event.currentTarget.value })} />}
        </Field>
      </div>
      {children}
      <div className="mt-actions">
        <button type="button" className="mt-link" disabled={index === 0} onClick={() => move(-1)}>Nach vorn</button>
        <button type="button" className="mt-link" disabled={index === items.length - 1} onClick={() => move(1)}>Nach hinten</button>
        <button type="button" className="mt-link mt-danger" onClick={remove}>Eintrag löschen</button>
      </div>
    </div>}
  </>;
}

/** Gruppe: Schrift und Farben des gewählten Eintrags. */
export function TextImageStyle({ values, edit, picked, idPrefix = "wg", isCompact = false }: Props & { picked: PickedItem }) {
  const { items } = values;
  const { index, item } = pickedItem(items, picked.index);
  if (!item) return null;
  const editItem = (patch: Partial<ItemValues>) => edit({ items: editedItems(items, index, patch) });

  return <div className="wg-style">
    <div className="wg-field">
      <label htmlFor={`${idPrefix}-font`}>Schrift</label>
      <select id={`${idPrefix}-font`} value={item.font} onChange={(event) => editItem({ font: event.currentTarget.value })}>
        {[...FONT_FAMILIES].map((font) => <option key={font} value={font}>{font}</option>)}
      </select>
    </div>
    <div className="wg-field">
      <span className="wg-label" id={`${idPrefix}-size-label`}>Größe</span>
      <div className="mt-segments" role="group" aria-labelledby={`${idPrefix}-size-label`}>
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
        onChange={(event) => editItem({ isClear: event.currentTarget.checked })} />{isCompact ? "ohne Hintergrund" : "ohne"}</label>
    </div>
  </div>;
}

/** Der gewählte Eintrag, gezeichnet wie im Overlay; die Zahlen des Wechsels dürfen dabei gerade ungültig sein. */
export function ItemPreview({ item, format, media }: { item: ItemValues; format: TextImageFormat; media: readonly EditorMedia[] }) {
  const settings = useMemo(() => ({ ...defaultTextImageSettings(), format, items: [itemOf(item)] }), [item, format]);
  const { w, h } = textImageSize(format);
  // Höchstens so groß wie im Overlay, und die hohen Formate nicht höher als 240 px.
  return <div className="wg-preview" style={{ aspectRatio: `${String(w)} / ${String(h)}`, maxWidth: `${String(Math.min(w, 240 * w / h))}px` }}
    role="img" aria-label="Vorschau des Eintrags">
    <WidgetScenePreview id={0} kind="text_image" name="" settings={settings} media={media} />
  </div>;
}

/** Zeigt die Farbe schon während des Ziehens in der Vorschau; ein verworfener Zug stellt die von davor wieder her. */
function ItemColor({ label, name, value, items, onChange }: { label: string; name: string; value: string; items: readonly ItemValues[];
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
