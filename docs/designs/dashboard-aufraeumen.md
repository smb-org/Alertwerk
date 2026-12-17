# Dashboard aufräumen: Tokens, Overlay-Warnung, Mobil, Topfi-Seite, Seitenspalte

Diese Spec setzt die Vorschläge #97 bis #101 aus [ui-optimierungen.md](ui-optimierungen.md) um. Grundlage für Farben, Schrift und Komponenten bleibt [DESIGN.md](../../DESIGN.md).

Vier PRs in dieser Reihenfolge: **Teil 1** Tokens (#101), **Teil 2** Overlay-Warnung (#99), **Teil 3** Mobil (#100), **Teil 4** Topfi-Seite und Seitenspalte (#97, #98). Jeder Teil ist für sich auslieferbar.

**(F)** markiert eine Festlegung dieser Spec, die weder vom Nutzer noch im Issue vorgegeben ist.

## Ziel und Nicht-Ziele

Ziel:

- Vor dem Stream führt die wichtigste Warnung mit einem Klick zur Lösung, auch auf dem Handy.
- Jeder Topfi-Wert hat genau einen Ort, und bei jedem Knopf ist klar, was er speichert.
- Die rechte Spalte zeigt nur, was zum Bereich gehört.
- Neue Oberfläche entsteht mit einem einzigen Satz benannter Farben, Radien und Schriftgrößen.

Nicht-Ziele:

- Ein neuer Look. Teil 1 ist optisch praktisch neutral.
- Änderungen an Overlay und Alert-Darstellung (`src/stage.ts`, `src/shared/compose.ts`, `src/shared/effects.ts`).
- Änderungen an Speicherform oder Prüfung der Topfi-Platzierung (`embed.x`, `embed.foot`, `embed.size`).
- Aufteilen oder Auflösen von `legacy.css`.
- Die kleineren Vorschläge ohne Issue aus `ui-optimierungen.md`.

## Ansätze

| Entscheidung | Verworfen | Grund |
|---|---|---|
| Tokens zuerst, danach die sichtbaren Teile | Tokens zuletzt | Sonst entstehen neue Stile mit alten Namen und werden gleich wieder angefasst |
| Namen aus `DESIGN.md` im Code übernehmen | `DESIGN.md` an die Code-Namen anpassen | `DESIGN.md` ist das Vokabular für neue UI und kennt die fehlenden Tokens schon |
| #97 und #98 in einem PR | Getrennte PRs | Beide brauchen die Topfi-Vorschau; getrennt würde sie erst auf die Seite und dann in die Spalte gebaut |
| Listen, Zähler und Medien ohne Spalte | Spalte nur mit Testen und Status | Nichts davon gehört zum Bereich, und die Tabellen gewinnen Platz. Preis: Der schnelle Testknopf fehlt dort |

## Teil 1: Tokens (#101)

- Es gibt einen Token-Satz im `@theme`-Block von `app.css`. Die Farben heißen `--color-<name>` mit den Namen aus `DESIGN.md`: `bg`, `rail`, `surface`, `surface-raised`, `line`, `line-strong`, `ink`, `muted`, `amber`, `amber-ink`, `ok`, `danger`, `conflict-bg`, `conflict-line`. Alle `--ui-*` verschwinden, auch in TSX.
- Werte, die einem Token gleichen oder kaum sichtbar davon abweichen, nutzen das Token: `rgb(20, 21, 24)` wird `rail`, `#6b5426` wird `conflict-line`. **(F)**
- Was kein Gegenstück hat, bekommt einen benannten Token: Zeitleisten-Spuren, Topfi-Vorschau, Toast-Flächen, Abdunkelungen, Farben des Anteilsbalkens in den Regeln. Neue Tokens stehen auch in `DESIGN.md`.
- Radien: 4 px, 8 px und Pille (`999px`), dazu `0`, `50%` und `inherit`. 3 und 5 px werden 4 px, 6 und 7 px werden 8 px. Zierformen mit 1 und 2 px sowie die Figur der Topfi-Vorschau bleiben. **(F)**
- Schriftgrößen: 11, 12, 13, 14, 16, 20 und 28 px. 9 und 10 px werden 11 px, 15 px wird 14 px, 18 px wird 16 px, 22 px wird 20 px. Die mitskalierende Größe in der Topfi-Vorschau (`clamp`) bleibt. 11 px kommt in `DESIGN.md` dazu. Läuft Text durch die größere Schrift über, wird die Stelle angepasst, nicht die Skala. **(F)**
- **Ausgenommen** sind Farben, die Inhalt und keine Oberfläche sind: Standardfarben neuer Alert-Ebenen, Szenen-Hintergründe, der Beispiel-Avatar. Sie werden gespeichert oder im Overlay gezeigt.
- Ein Vitest-Test liest die CSS-Dateien und schlägt fehl bei einer direkten Farbe außerhalb der Token-Definition, bei einem `--ui-*` und bei Radien oder Schriftgrößen außerhalb der Skala, auch in der Kurzform `font:`. **(F)**

Fertig, wenn der Test grün ist und der lokale Screenshot-Vergleich nur Abweichungen zeigt, die sich auf die oben genannten Rundungen zurückführen lassen.

## Teil 2: Overlay-Warnung (#99)

- Ist das Overlay getrennt, ist der Chip im Kopf ein Knopf. Er öffnet ein Popover mit „Overlay-URL kopieren“, dem Satz „In OBS als Browserquelle einfügen, 1920 × 1080.“ und dem Link „Verbindung und Status“.
- In allen anderen Zuständen (verbunden, wird geprüft, nicht verfügbar) bleibt der Chip reiner Text ohne Popover.
- Das Popover schließt mit Escape, mit einem Klick außerhalb, nach dem Link und wenn das Overlay sich verbindet. Nach Escape liegt der Fokus wieder auf dem Chip. War der Fokus im Popover, während sich das Overlay verbindet, geht er auf den Seitenkopf und nicht verloren.
- Kopieren meldet Erfolg und Fehler als Toast. Ist die URL noch nicht geladen, ist der Knopf gesperrt; scheitert das Laden, steht dort ein Hinweis mit „Erneut versuchen“.
- Das Kopieren gibt es heute zweimal. Beide Stellen und das Popover nutzen danach denselben Helfer.
- Der Zustand wird alle 15 Sekunden neu geholt, solange der Tab sichtbar ist, und sofort bei der Rückkehr in den Tab. **(F)**
- Bis 600 px Breite ist der Chip bei „getrennt“ sichtbar, sonst wie bisher ausgeblendet. Das Popover passt bei 360 px ganz in den Bildschirm. **(F)**

Fertig, wenn man von der Warnung mit einem Klick zum Popover und mit dem zweiten zur kopierten URL kommt, am Desktop und bei 360 px.

## Teil 3: Mobil (#100)

Gilt bis 600 px Breite.

- Im Kopf der Regelkarte stehen die Aktionen nebeneinander unter dem Titel. Der Titel bricht bei den vorhandenen Ereignisnamen nicht um.
- Die Navigation und die Ereignis-Reiter zeigen am Rand einen weichen Verlauf, und zwar nur auf der Seite, auf der es weitergeht. Das gilt überall, wo die Leisten scrollen, also auch oberhalb von 600 px. Der aktive Reiter ist beim Öffnen sichtbar.
- Die Speichern-Leiste ist 56 px hoch, die Knöpfe bleiben 44 px hoch.
- Der Zustandstext heißt mobil „Gespeichert“, „Ungespeichert“ und „Speichert …“. „Ungespeichert“ steht auch für Änderungen in einem anderen Bereich. Am Desktop und für Screenreader bleiben die langen Texte. **(F)**

Fertig, wenn bei 360 × 740 kein Titel umbricht, jede scrollbare Leiste ihren Hinweis zeigt und die Leiste 56 px hoch ist.

## Teil 4: Topfi-Seite und Seitenspalte (#97, #98)

### Topfi-Seite

- Die Felder Widget-X, Widget-Fuß und Widget-Größe fallen weg. Platziert wird nur in der Szene. Der Server nimmt `embed` weiter an, das Dashboard schickt daraus nur noch `subtitles`.
- Die Zugangsdaten sind eine eigene Karte unter der Topfi-Karte mit dem Hinweis „Wird sofort und verschlüsselt gespeichert. Gespeicherte Werte sind nicht auslesbar.“ Erfolg und Fehler kommen als Toast. Bei einem Fehler bleiben die Eingaben stehen.
- „Verbindung prüfen“ zieht in die Spalte um und steht nicht zusätzlich auf der Seite. Der Verbindungszustand bleibt neben dem Schalter der Delegation sichtbar.

### Spalte je Bereich

| Bereich | Inhalt |
|---|---|
| Regeln | Vorschau der gewählten Regel oder Variante, darunter Testen wie heute |
| Topfi | Topfi-Vorschau in der Szene, „In der Szene platzieren“, „Verbindung prüfen“ mit Ergebnis, letzte Delegation |
| Stimme | Vorhören mit Testsatz (zieht aus dem Inhalt um) |
| Verbindung und Status | OBS-Hilfe in drei Schritten, Testalert, Warteschlange und letzter Alert |
| Listen, Zähler, Medien | keine Spalte, volle Breite |
| Alerts, Szene, Event-Log | unverändert ohne Spalte |

- **Regeln:** Ohne Auswahl zeigt die Vorschau die erste Regel des Ereignisses, sonst die Sonst-Regel. Hat eine Regel mehrere Varianten, zählt die in „Variante erzwingen“ gewählte, sonst die erste mit Alert. Delegiert die Variante an Topfi, erscheint die Topfi-Vorschau; spielt sie nichts, steht dort „Diese Regel zeigt keinen Alert.“ Ungespeicherte Änderungen zählen mit. **(F)**
- **Topfi:** „Letzte Delegation“ zeigt Zeitpunkt, Ereignis und Ergebnis des jüngsten an Topfi übergebenen Ereignisses aus dem Event-Log, mit Link dorthin. Gibt es keine, steht dort „Noch keine Delegation.“ Dafür wird die vorhandene Event-Abfrage genutzt und kein neuer Endpunkt gebaut, sofern sie delegierte und gescheiterte Delegationen liefern kann. **(F)**
- **Verbindung:** Die EventSub-Zahl steht nur noch in der Twitch-Karte. Die Overlay-URL wird in der Hilfe nicht wiederholt, sie verweist auf das Feld daneben.
- Die Breite der Spalte bleibt bei 300 bis 360 px. Unter 1280 px steht sie wie heute unter dem Inhalt.
- `DESIGN.md` und `PRODUCT.md` werden angepasst, wo sie die alte Spalte beschreiben.

Fertig, wenn kein Bereich etwas zeigt, das auf derselben Seite schon steht oder nicht zu ihm gehört, und wenn die Platzierung nur noch in der Szene änderbar ist.

## Prüfung

- Die Prüfbefehle aus [AGENTS.md](../../AGENTS.md) sind je PR grün.
- Vor Teil 1 entstehen lokal Referenz-Screenshots vom unveränderten Stand (`CAPTURE_SETTINGS_SHOTS=1`). Jeder Teil wird dagegen verglichen, und jede Abweichung wird angesehen. Die Bilder kommen nicht ins Repo.
- Neues Verhalten (Popover, Verlauf, Spalteninhalte, Toasts) bekommt Tests in `tests/dashboard`, Maße und Sichtbarkeit bei 360 × 740 in `tests/e2e`.
