import type { ReactNode } from "react";

/** Die Aktionen einer Zeile hinter „…“. `<details>` bringt Tastatur und Zustand mit, hier kommt nur das Schließen dazu. */
export function RuleMenu({ label, children }: { label: string; children: ReactNode }) {
  return <details className="rule-menu" onBlur={(event) => {
    if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
  }} onKeyDown={(event) => {
    if (event.key !== "Escape") return;
    event.currentTarget.open = false;
    event.currentTarget.querySelector("summary")?.focus();
  }} onClick={(event) => {
    if ((event.target as HTMLElement).closest("button")) event.currentTarget.open = false;
  }}>
    <summary className="float-trigger" aria-label={label}>…</summary>
    {/* Safari fokussiert Knöpfe beim Klick nicht: ohne preventDefault verliert die Zeile beim Drücken den Fokus,
        und das Menü schließt, bevor der Klick ankommt. */}
    <div className="float float-menu" onMouseDown={(event) => {
      if ((event.target as HTMLElement).closest("button")) event.preventDefault();
    }}>{children}</div>
  </details>;
}
