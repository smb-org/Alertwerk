import { Fragment, useEffect, useRef, useState } from "react";
import { WIDGET_NAME_MAX, widgetKindInfo } from "../../shared/widgets";
import { hideLimitText, hotWordsLabels, operatorLabels, widgetFieldText, wordLimits } from "./widget-texts";
import type { HotWordsListField, HotWordsNumberField, HotWordsValues, TypedWords } from "./widget-values";
import { Field, problemText, type InputsProps } from "./WidgetField";

const hotWords = widgetKindInfo("hot_words")!;

type Props = InputsProps<HotWordsValues>;
/** Das Getippte hält, wer die Felder zeigt: Es gehört zu den Eingaben. */
interface TypedProps { typed: TypedWords; onTyped: (field: HotWordsListField, text: string) => void }

/** Alle Gruppen offen, in zwei Spalten. */
export function HotWordsInputs({ typed, onTyped, ...props }: Props & TypedProps) {
  return <div className="wg-form">
    <div className="wg-column">
      <HotWordsBasics {...props} />
      <HotWordsChat {...props} />
    </div>
    <div className="wg-column">
      <HotWordsLists {...props} typed={typed} onTyped={onTyped} />
    </div>
  </div>;
}

/** Gruppe: Name und Zahlen. */
export function HotWordsBasics({ values, edit, problems, idPrefix = "wg", isCompact = false }: Props) {
  const number = (field: HotWordsNumberField, label: string, unit?: string, help?: string) =>
    <Field id={`${idPrefix}-${field}`} label={label} error={problemText(problems, field)} help={help} unit={unit}>
      {(aria) => <input {...aria} className="wg-number" inputMode="numeric" autoComplete="off" value={values[field]}
        onChange={(event) => edit({ [field]: event.currentTarget.value })} />}
    </Field>;

  return <>
    <Field id={`${idPrefix}-name`} label="Name, auch im Overlay" error={problemText(problems, "name")}>
      {(aria) => <input {...aria} className="wg-name" data-widget-name maxLength={WIDGET_NAME_MAX} autoComplete="off"
        value={values.name} onChange={(event) => edit({ name: event.currentTarget.value })} />}
    </Field>
    <div className="wg-pair">
      {number("entries", hotWordsLabels.entries)}
      {number("min_persons", hotWordsLabels.min_persons, "Personen")}
    </div>
    {number("auto_hide_min", hotWordsLabels.auto_hide_min, isCompact ? "Minuten" : `Minuten, leer: ${hideLimitText}`,
      `${isCompact ? `Leer: ${hideLimitText}. ` : ""}Gilt ab dem nächsten Einblenden.`)}
  </>;
}

/** Was Streamer und Mods in den Chat schreiben. */
const commands = [["!hotwords", "schaltet um"], ["!hotwords stop", "blendet aus"], ["!hotwords weg Wort", "entfernt ein Wort bis zum Ende der Runde"],
  ["!hotwords 1 2 3", "startet eine Runde nur mit diesen Antworten"]] as const;

/** Gruppe: Im Chat bedienen. */
export function HotWordsChat({ values, edit, idPrefix = "wg", isCompact = false }: Props) {
  return <>
    <fieldset className="wg-operators">
      <legend>{isCompact ? "Wer darf" : hotWordsLabels.operators}</legend>
      {(["mods", "broadcaster"] as const).map((operators) =>
        <label key={operators}><input type="radio" name={`${idPrefix}-operators`} checked={values.operators === operators}
          onChange={() => edit({ operators })} />{operatorLabels[operators]}</label>)}
    </fieldset>
    {isCompact
      ? <dl className="wg-commands">{commands.map(([command, effect]) => <div key={command}><dt>{command}</dt><dd>{effect}</dd></div>)}</dl>
      : <p className="mt-help">Im Chat: {commands.map(([command, effect], index) => <Fragment key={command}>{index > 0 && ", "}<b>{command}</b> {effect}</Fragment>)}.</p>}
  </>;
}

/** Gruppe: Füllwörter und Bots. */
export function HotWordsLists({ values, edit, problems, typed, onTyped, idPrefix = "wg", isCompact = false }: Props & TypedProps) {
  const listOf = (field: HotWordsListField) => ({ idPrefix, field, isCompact, label: hotWordsLabels[field],
    error: problemText(problems, field), text: typed[field], onText: (text: string) => onTyped(field, text),
    entries: values[field] });

  return <>
    <EntryList {...listOf("extra_fillers")} entryLabel="Füllwort" onChange={(extra_fillers) => edit({ extra_fillers })} />
    <EntryList {...listOf("ignored_logins")} entryLabel="Bot" onChange={(ignored_logins) => edit({ ignored_logins })} />
    <p className="mt-help">Gesperrt ist, was unter „<a href="#material/listen">Listen</a>“ als Sperrbegriff steht.</p>
  </>;
}

/** Einträge als Chips. Was ein Eintrag sein darf und wie er geschrieben wird, sagt die Prüfung der Art wie auf dem Server. */
function EntryList({ idPrefix, field, label, entryLabel, text, onText, entries, error, isCompact, onChange }: { idPrefix: string; field: HotWordsListField;
  label: string; isCompact: boolean; entryLabel: string; text: string; onText: (text: string) => void; entries: string[]; error: string; onChange: (entries: string[]) => void }) {
  const [problem, setProblem] = useState("");
  const input = useRef<HTMLInputElement>(null);

  // Am Handy liegt die Speicherleiste über dem unteren Rand: Der Grund darf nicht darunter stehen.
  useEffect(() => {
    if (problem) document.getElementById(`${idPrefix}-${field}-help`)?.scrollIntoView?.({ block: "nearest" });
  }, [problem, idPrefix, field]);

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
    <Field id={`${idPrefix}-${field}`} label={label} error={problem || error}
      note={isCompact ? `${String(entries.length)} von ${String(wordLimits[field])}` : undefined}>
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
