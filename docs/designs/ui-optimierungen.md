# UI-Optimierungen

Stand 2026-12-16. Grundlage sind die Screenshot-Baselines aller Bereiche (360 × 740 bis 1920 × 1080), `src/dashboard/styles/` und [DESIGN.md](../../DESIGN.md). Die Liste ist nach Wirkung im Streamalltag sortiert.

## Mit Issue

| # | Thema | Warum | Aufwand |
|---|---|---|---|
| #97 | **Topfi-Seite:** Platzierung nur in der Szene, Zugangsdaten klar getrennt | Dieselbe Position steht an zwei Stellen in zwei Einheiten (Pixel ohne Einheit und Prozent). Auf derselben Seite speichern zwei Knöpfe unterschiedlich. | etwa 2 Std. |
| #98 | **Seitenspalte je Bereich** statt überall Standard-Vorschau, Testen und Status | Auf „Verbindung“ doppelt die Spalte den Status, auf „Topfi“ zeigt sie einen fremden Alert. Der Platz von 360 px kann zeigen, was zum Bereich gehört. | etwa 3 Std. |
| #99 | **„Overlay getrennt“ anklickbar** | Das ist die wichtigste Warnung vor dem Stream, bisher ohne Weg zur Lösung. | etwa 1 Std. |
| #100 | **Mobil kompakter:** Kartenköpfe, Reiter-Scrollhinweis, Speichern-Leiste | Bei 360 px bricht der Kartentitel um, die Reiter sind ohne Hinweis abgeschnitten, und die Speichern-Leiste frisst fast 10 % der Höhe. | etwa 2 Std. |
| #101 | **Tokens zusammenführen** | Es gibt zwei Token-Sätze (`--ui-*`, `--color-*`), acht Hex-Werte in Selektoren, sechs Radien und sieben Schriftgrößen in 1-px-Schritten. Jede neue UI rät sonst weiter. | etwa 2 Std., optisch neutral |

## Ohne Issue (kleiner, bei Gelegenheit)

1. **Regelzeile entschlacken.** „Bearbeiten ↑ ↓ Löschen“ stehen gleich gewichtet nebeneinander, und Löschen liegt direkt neben den Pfeilen. Vorschlag: Die Zeile öffnet die Regel ohnehin. Die Pfeile bleiben für die Tastatur, und Löschen wandert in den geöffneten Editor mit einem Rückgängig-Toast.
2. **Ein Ort pro Einstellung als Grundsatz.** #97 ist der erste Fall. Beim Bauen neuer Einstellungen sollte geprüft werden, ob der Wert schon woanders gepflegt wird.
3. **Szenen-Werkzeugleiste ausrichten.** „Größe kopieren“ wirkt im Screenshot niedriger und kleiner gesetzt als die Selects daneben. Das Label „Hintergrund“ ist kleiner als „Format“.
4. **Versalien-Labels einheitlich.** „ZUGANGSDATEN“, „EBENEN“ und „EIGENSCHAFTEN · PANEL“ sind Versalien, gleichrangige Köpfe anderswo nicht. Entweder überall Label-Stil oder überall Title-Stil.
5. **Leere Fläche unter „Sonst“.** Die Regelkarte reserviert unter der letzten Zeile etwa 56 px ohne Inhalt. Hier könnte eine Zeile „+ Regel hinzufügen“ stehen, statt nur oben im Kopf.

## Später

- **Eigene HTML-/CSS-Widgets** als Ergänzung zum Szenen-Editor, für Kanäle mit eigenem Code. Das ist ausdrücklich erwünscht, aber noch nicht geplant. Vorher klären: Sandbox (iframe mit `sandbox`, CSP), Datenzugriff (welche Ereignisfelder) und wie sich Widgets in Zeitleiste und Vorschau einfügen.
