import { PLACEHOLDER_HINTS } from "../../shared/catalog";
import { placeholderNames } from "./preview";

/** Lesbare Namen der Platzhalter; ein hier unbekannter erscheint mit seinem technischen Namen. */
const LABELS: Record<string, string> = {
  name: "Name", recipient: "Beschenkter", event: "Ereignis", channel: "Kanal", viewers: "Zuschauer", amount: "Anzahl", category: "Kategorie", ai: "KI-Text",
  tier: "Stufe", previous_tier: "Vorherige Stufe", upgrade_kind: "Art des Upgrades", duration_months: "Gekaufte Monate",
  total_gifted: "Insgesamt verschenkt", months: "Monate", streak: "Serie", message: "Nachricht", type: "Art", reward: "Belohnung",
  cost: "Kosten", level: "Level", total: "Stand", goal: "Ziel", progress: "Fortschritt", command: "Befehl", args: "Zusatz",
  count: "Zählerstand"
};

export function PlaceholderChips({ type, onInsert, dataAttribute }: { type: string; onInsert: (text: string) => void; dataAttribute?: string }) {
  return <div className="placeholder-chips" role="group" aria-label="Einfügen" {...(dataAttribute ? { [dataAttribute]: "true" } : {})}>
    <span aria-hidden="true">Einfügen</span>
    {placeholderNames(type).map((name) => <button type="button" key={name} data-placeholder={name} title={PLACEHOLDER_HINTS[name] ? `{${name}}: ${PLACEHOLDER_HINTS[name]}` : `{${name}}`}
      aria-label={`${LABELS[name] ?? name} {${name}}`} onClick={() => onInsert(`{${name}}`)}>{LABELS[name] ?? name}</button>)}
  </div>;
}

/** Puts `token` into the field at its cursor, or appends it, and places the cursor behind it. */
export function insertAtCursor(root: HTMLElement | null, selector: string, value: string, token: string,
  onValue: (next: string) => void): void {
  const field = root?.querySelector<HTMLTextAreaElement>(selector);
  const start = field?.selectionStart ?? value.length;
  const end = field?.selectionEnd ?? start;
  if (field) field.setRangeText(token, start, end, "end");
  onValue(field?.value ?? `${value}${token}`);
  if (field) requestAnimationFrame(() => {
    if (field.isConnected) field.setSelectionRange(start + token.length, start + token.length);
  });
}
