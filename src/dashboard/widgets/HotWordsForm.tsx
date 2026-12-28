import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { defaultHotWordsSettings, type HotWordsSettings } from "../../shared/hot-words";
import { WIDGET_NAME_MAX, widgetKindInfo, type WidgetView } from "../../shared/widgets";
import { ApiError } from "../data/api";
import { useDraft } from "../shell/drafts";
import { toast } from "../shell/toast";
import { useWidgetWrites } from "./widget-data";
import { hideLimitText, hotWordsLabels, operatorLabels, widgetFieldText } from "./widget-texts";

const hotWords = widgetKindInfo("hot_words")!;

type ListField = "extra_fillers" | "ignored_logins";
type NumberField = "entries" | "min_persons" | "auto_hide_min";
/** Feld und Code eines Fehlers, von der eigenen Prüfung oder vom Server. */
type Problems = Partial<Record<string, string>>;

/** `id`, `record_id` und `revision` sind der Stand, mit dem die Eingabe begann: Gegen ihn wird gespeichert. */
interface HotWordsDraft extends Pick<HotWordsSettings, "operators" | ListField>, Record<NumberField, string> {
  id: number;
  record_id: string;
  revision: number;
  name: string;
}

export type HotWordsEditor = ReturnType<typeof useHotWordsDraft>;

/** Der Entwurf der Seite „Widgets“. Ohne Widget ist er `null`, außer jemand löscht es während der Eingabe: Dann bleibt sie. */
export function useHotWordsDraft(channelId: string, widget: WidgetView | undefined) {
  const { saveWidget } = useWidgetWrites(channelId);
  const [refused, setRefused] = useState<Problems>({});
  /** Jeder gesehene Stand: Was geändert ist, misst sich an dem, mit dem die Eingabe begann, nicht am neuesten. */
  const seen = useRef(new Map<string, HotWordsDraft>());
  const server = useMemo(() => widget ? draftOf(widget) : null, [widget]);

  const { draft, setDraft } = useDraft<HotWordsDraft | null>("widgets", server, {
    validate: (current) => current !== null && !saveWidget.isPending && Object.keys(problemsOf(current)).length === 0,
    onDiscard: () => setRefused({}),
    save: async (current, confirmed) => {
      if (!current) return;
      const changes = changesOf(current, seen.current.get(standOf(current)));
      if (!changes.name && !changes.settings) return server;
      let saved: WidgetView | undefined;
      try {
        saved = await saveWidget.run({ id: current.id, ...changes, expected_revision: current.revision,
          expected_record_id: current.record_id }, confirmed);
      } catch (error) {
        setRefused(refusedFields(error));
        throw error;
      }
      if (!saved) throw new Error("Die Änderungen konnten nicht gespeichert werden.");
      setRefused({});
      toast("Änderungen gespeichert.");
      const next = draftOf(saved);
      seen.current.set(standOf(next), next);
      return next;
    }
  });

  // Hat sich nur der Platz geändert, gilt die Eingabe für den neuen Stand. Alles andere soll der Server ablehnen.
  useLayoutEffect(() => {
    if (!server) return;
    seen.current.set(standOf(server), server);
    const began = draft && seen.current.get(standOf(draft));
    if (began && server.revision > began.revision && isEqual({ ...began, revision: server.revision }, server)) {
      setDraft({ ...draft, revision: server.revision });
    }
  }, [server, draft, setDraft]);

  const edit = (patch: Partial<HotWordsDraft>) => {
    if (!draft) return;
    setDraft({ ...draft, ...patch });
    setRefused((current) => Object.fromEntries(Object.entries(current).filter(([field]) => !Object.hasOwn(patch, field))));
  };
  return { draft, edit, problems: draft ? { ...refused, ...problemsOf(draft) } : {} };
}

export function HotWordsForm({ editor: { draft, edit, problems } }: { editor: HotWordsEditor }) {
  if (!draft) return null;
  const errorOf = (field: string): string => problems[field] === undefined ? "" : widgetFieldText(field, problems[field]);

  const number = (field: NumberField, label: string, unit?: string, help?: string) =>
    <Field id={`wg-${field}`} label={label} error={errorOf(field)} help={help} unit={unit}>
      {(aria) => <input {...aria} className="wg-number" inputMode="numeric" autoComplete="off" value={draft[field]}
        onChange={(event) => edit({ [field]: event.currentTarget.value })} />}
    </Field>;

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
        entries={draft.extra_fillers} onChange={(extra_fillers) => edit({ extra_fillers })} />
      <EntryList field="ignored_logins" label={hotWordsLabels.ignored_logins} entryLabel="Bot" error={errorOf("ignored_logins")}
        entries={draft.ignored_logins} onChange={(ignored_logins) => edit({ ignored_logins })} />
      <p className="mt-help">Gesperrt ist, was unter „<a href="#material/listen">Listen</a>“ als Sperrbegriff steht.</p>
    </div>
  </div>;
}

interface FieldAria { id: string; "aria-describedby": string; "aria-invalid": boolean }

/** Feldname, Eingabe mit Einheit und darunter die reservierte Zeile für Fehler oder Hinweis. */
function Field({ id, label, error, help = "", unit, children }: { id: string; label: string; error: string; help?: string;
  unit?: string; children: (aria: FieldAria) => ReactNode }) {
  return <div className="wg-field">
    <label htmlFor={id}>{label}</label>
    <div className="wg-input">
      {children({ id, "aria-describedby": `${unit ? `${id}-unit ` : ""}${id}-help`, "aria-invalid": error !== "" })}
      {unit && <span id={`${id}-unit`} className="mt-muted">{unit}</span>}
    </div>
    <p id={`${id}-help`} className="mt-help wg-help" data-kind={error ? "error" : "ok"}>
      <span role="alert">{error}</span>{!error && help}</p>
  </div>;
}

/** Einträge als Chips. Was ein Eintrag sein darf und wie er geschrieben wird, sagt die Prüfung der Art wie auf dem Server. */
function EntryList({ field, label, entryLabel, entries, error, onChange }: { field: ListField; label: string; entryLabel: string;
  entries: string[]; error: string; onChange: (entries: string[]) => void }) {
  const [text, setText] = useState("");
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
    setText("");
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
          onChange={(event) => { setText(event.currentTarget.value); setProblem(""); }}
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

function draftOf({ id, record_id, revision, name, settings }: WidgetView): HotWordsDraft {
  // Kann der Server die Einstellungen nicht lesen, liefert er `{}`.
  const { entries, min_persons, operators, auto_hide_min, extra_fillers, ignored_logins } =
    { ...defaultHotWordsSettings(), ...settings } as HotWordsSettings;
  return { id, record_id, revision, name, entries: String(entries), min_persons: String(min_persons), operators,
    auto_hide_min: auto_hide_min === null ? "" : String(auto_hide_min), extra_fillers, ignored_logins };
}

function readSettings(draft: HotWordsDraft) {
  const { entries, min_persons, operators, auto_hide_min, extra_fillers, ignored_logins } = draft;
  return hotWords.validate({ entries: wholeNumber(entries), min_persons: wholeNumber(min_persons), operators,
    auto_hide_min: auto_hide_min.trim() === "" ? null : wholeNumber(auto_hide_min), extra_fillers, ignored_logins });
}

/** `Number` läse auch „0x5“ und „1e1“. */
function wholeNumber(text: string): number {
  return /^[0-9]{1,4}$/u.test(text.trim()) ? Number(text) : Number.NaN;
}

function problemsOf(draft: HotWordsDraft): Problems {
  const name = draft.name.trim();
  const checked = readSettings(draft);
  return {
    ...(name.length === 0 || name.length > WIDGET_NAME_MAX ? { name: "text" } : {}),
    ...(checked.ok ? {} : Object.fromEntries(checked.fields.map(({ field, code }) => [field, code])))
  };
}

/** Nur Geändertes; die Einstellungen ersetzt der Server als Ganzes, sie gehen deshalb vollständig mit. */
function changesOf(draft: HotWordsDraft, began: HotWordsDraft | undefined): { name?: string; settings?: Record<string, unknown> } {
  const name = draft.name.trim();
  const now = readSettings(draft);
  const before = began && readSettings(began);
  return {
    ...(name === began?.name ? {} : { name }),
    ...(!now.ok || (before?.ok && isEqual(now.settings, before.settings)) ? {} : { settings: now.settings })
  };
}

function refusedFields(error: unknown): Problems {
  if (!(error instanceof ApiError) || error.code !== "validation_failed") return {};
  return Object.fromEntries((error.data?.fields ?? []).map(({ field = "", code = "" }) => [field, code]));
}

/** Eine Revision kehrt zu einer `record_id` nie wieder. */
function standOf({ record_id, revision }: HotWordsDraft): string {
  return `${record_id}:${String(revision)}`;
}

function isEqual(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}
