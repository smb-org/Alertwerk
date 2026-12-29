import { useEffect, useRef, useState } from "react";
import { defaultHotWordsSettings, type HotWordsSettings } from "../../shared/hot-words";
import { WIDGET_NAME_MAX, widgetKindInfo } from "../../shared/widgets";
import { useWidgetDraft, wholeNumber, type WidgetFields, type WidgetFormProps } from "./widget-draft";
import { hideLimitText, hotWordsLabels, operatorLabels, widgetFieldText } from "./widget-texts";
import { Field } from "./WidgetField";

const hotWords = widgetKindInfo("hot_words")!;

type ListField = "extra_fillers" | "ignored_logins";
type NumberField = "entries" | "min_persons" | "auto_hide_min";
type HotWordsFields = Pick<HotWordsSettings, "operators" | ListField> & Record<NumberField, string>;

const fields: WidgetFields<HotWordsFields> = {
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

export function HotWordsForm(props: WidgetFormProps) {
  /** Getippt, aber noch nicht hinzugefügt. */
  const [typed, setTyped] = useState<Record<ListField, string>>({ extra_fillers: "", ignored_logins: "" });
  const { draft, edit, problems } = useWidgetDraft(props, fields, Object.values(typed).some((text) => text.trim() !== ""));
  if (!draft) return null;
  const errorOf = (field: string): string => problems[field] === undefined ? "" : widgetFieldText(field, problems[field]);

  const number = (field: NumberField, label: string, unit?: string, help?: string) =>
    <Field id={`wg-${field}`} label={label} error={errorOf(field)} help={help} unit={unit}>
      {(aria) => <input {...aria} className="wg-number" inputMode="numeric" autoComplete="off" value={draft[field]}
        onChange={(event) => edit({ [field]: event.currentTarget.value })} />}
    </Field>;

  const typedIn = (field: ListField) => ({ text: typed[field], onText: (text: string) => setTyped((current) => ({ ...current, [field]: text })) });

  return <div className="wg-form">
    <div className="wg-column">
      <Field id="wg-name" label="Name, auch im Overlay" error={errorOf("name")}>
        {(aria) => <input {...aria} className="wg-name" data-widget-name maxLength={WIDGET_NAME_MAX} autoComplete="off"
          value={draft.name} onChange={(event) => edit({ name: event.currentTarget.value })} />}
      </Field>
      <div className="wg-pair">
        {number("entries", hotWordsLabels.entries)}
        {number("min_persons", hotWordsLabels.min_persons, "Personen")}
      </div>
      {number("auto_hide_min", hotWordsLabels.auto_hide_min, `Minuten, leer: ${hideLimitText}`,
        "Gilt ab dem nächsten Einblenden.")}
      <fieldset className="wg-operators">
        <legend>{hotWordsLabels.operators}</legend>
        {(["mods", "broadcaster"] as const).map((operators) =>
          <label key={operators}><input type="radio" name="wg-operators" checked={draft.operators === operators}
            onChange={() => edit({ operators })} />{operatorLabels[operators]}</label>)}
      </fieldset>
      <p className="mt-help">Im Chat: <b>!hotwords</b> schaltet um, <b>!hotwords stop</b> blendet aus, <b>!hotwords weg Wort</b>{" "}
        entfernt ein Wort bis zum Ende der Runde, <b>!hotwords 1 2 3</b> startet eine Runde nur mit diesen Antworten.</p>
    </div>
    <div className="wg-column">
      <EntryList field="extra_fillers" label={hotWordsLabels.extra_fillers} entryLabel="Füllwort" error={errorOf("extra_fillers")}
        {...typedIn("extra_fillers")} entries={draft.extra_fillers} onChange={(extra_fillers) => edit({ extra_fillers })} />
      <EntryList field="ignored_logins" label={hotWordsLabels.ignored_logins} entryLabel="Bot" error={errorOf("ignored_logins")}
        {...typedIn("ignored_logins")} entries={draft.ignored_logins} onChange={(ignored_logins) => edit({ ignored_logins })} />
      <p className="mt-help">Gesperrt ist, was unter „<a href="#material/listen">Listen</a>“ als Sperrbegriff steht.</p>
    </div>
  </div>;
}

/** Einträge als Chips. Was ein Eintrag sein darf und wie er geschrieben wird, sagt die Prüfung der Art wie auf dem Server. */
function EntryList({ field, label, entryLabel, text, onText, entries, error, onChange }: { field: ListField; label: string;
  entryLabel: string; text: string; onText: (text: string) => void; entries: string[]; error: string; onChange: (entries: string[]) => void }) {
  const [problem, setProblem] = useState("");
  const input = useRef<HTMLInputElement>(null);

  // Am Handy liegt die Speicherleiste über dem unteren Rand: Der Grund darf nicht darunter stehen.
  useEffect(() => {
    if (problem) document.getElementById(`wg-${field}-help`)?.scrollIntoView?.({ block: "nearest" });
  }, [problem, field]);

  /** Nimmt alle oder keinen. */
  function add(values: string[]): void {
    // Die übrigen Felder dürfen gerade ungültig sein, deshalb stehen hier ihre Vorgaben.
    const checked = hotWords.validate({ ...hotWords.defaults(), [field]: [...entries, ...values] });
    setProblem(checked.ok ? "" : widgetFieldText(field, checked.fields[0]?.code ?? ""));
    if (!checked.ok) return;
    onText("");
    const next = checked.settings[field] as string[];
    if (next.length > entries.length) onChange(next);
  }

  /** Der Fokus geht zum nächsten Chip, sonst fiele er mit dem entfernten weg. */
  function remove(entry: string, chip: Element): void {
    const neighbour = (chip.nextElementSibling ?? chip.previousElementSibling)?.querySelector("button");
    (neighbour ?? input.current)?.focus();
    setProblem("");
    onChange(entries.filter((other) => other !== entry));
  }

  return <div className="wg-list">
    <Field id={`wg-${field}`} label={label} error={problem || error}>
      {(aria) => <>
        <input {...aria} ref={input} autoComplete="off" value={text}
          onChange={(event) => { onText(event.currentTarget.value); setProblem(""); }}
          onPaste={(event) => {
            // Ein einzeiliges Feld würde Zeilen zu einem Wort zusammenkleben: Jede Zeile ist ein Eintrag.
            const lines = event.clipboardData.getData("text").split(/[\r\n]+/u).filter((line) => line.trim());
            if (lines.length < 2) return;
            event.preventDefault();
            add(lines);
          }}
          onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); add([text]); } }} />
        <button type="button" aria-label={`Hinzufügen: ${label}`} onClick={() => add([text])}>Hinzufügen</button>
      </>}
    </Field>
    <ul className="mt-chips" aria-label={label}>
      {entries.map((entry) => <li className="term-chip" key={entry}>
        <span title={entry}>{entry}</span>
        <button type="button" className="term-chip-remove" aria-label={`${entryLabel} „${entry}“ entfernen`}
          onClick={(event) => remove(entry, event.currentTarget.closest("li")!)}>×</button>
      </li>)}
    </ul>
  </div>;
}
