# UI-Optimierungen

Stand 2026-12-26. Grundlage sind die Screenshot-Baselines aller Bereiche (360 × 740 bis 1920 × 1080), `src/dashboard/styles/` und [DESIGN.md](../../DESIGN.md). Die Liste ist nach Wirkung im Streamalltag sortiert.

## Umgesetzt mit „Stellwerk“ (Stand 2026-12-26)

- **Regelzeile entschlacken:** Die Zeile öffnet die Regel, Löschen und Verschieben liegen im Menü der Zeile. Ein „Rückgängig“ nach dem Löschen fehlt noch (#204).
- **Szenen-Werkzeugleiste ausrichten:** Die Leiste ist neu gebaut.
- **Versalien-Labels:** Die Köpfe im Editor stehen in normaler Schrift.
- **Leere Fläche unter „Sonst“:** Die Regelkarte gibt es nicht mehr.

## Grundsatz

**Ein Ort pro Einstellung.** Die Platzierung von Topfi, die nur in der Szene steht, ist das Vorbild. Beim Bauen neuer Einstellungen sollte geprüft werden, ob der Wert schon woanders gepflegt wird.

## Offen

- „Änderungen“ mit Verlauf und Zurückholen (#204).
- Gespeicherte Entwürfe (#205).

## Später

- **Eigene HTML-/CSS-Widgets** als Ergänzung zum Szenen-Editor, für Kanäle mit eigenem Code. Das ist ausdrücklich erwünscht, aber noch nicht geplant. Vorher klären: Sandbox (iframe mit `sandbox`, CSP), Datenzugriff (welche Ereignisfelder) und wie sich Widgets in Zeitleiste und Vorschau einfügen.
