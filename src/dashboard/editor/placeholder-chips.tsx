import { placeholderNames } from "./preview";

export function PlaceholderChips({ type, onInsert, dataAttribute }: { type: string; onInsert: (text: string) => void; dataAttribute?: string }) {
  return <div className="placeholder-chips" aria-label="Platzhalter" {...(dataAttribute ? { [dataAttribute]: "true" } : {})}>
    {placeholderNames(type).map((name) => <button type="button" key={name} aria-label={`{${name}}`} onClick={() => onInsert(`{${name}}`)}>{`{${name}}`}</button>)}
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
