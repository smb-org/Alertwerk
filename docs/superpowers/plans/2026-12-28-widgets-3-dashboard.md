# Widgets, Teil 3: Dashboard: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Im Dashboard gibt es den Ort „Widgets“. Dort lässt sich Hot Words anlegen und einstellen, in der Szene platzieren und im Pult ein- und ausblenden. Damit sind #265 und #266 fertig.

**Spec:** [docs/designs/widgets-und-hot-words.md](../../designs/widgets-und-hot-words.md), freigegeben; hier Abschnitt 5.8, 5.6 (Texte der Zustände) und 6.1. „T22“ meint Testfall 22 aus Spec 9. Vorgänger: [Teil 2](2026-12-28-widgets-2-hot-words.md). **Global Constraints und Halteregeln stehen in [Teil 0](2026-12-28-widgets-0-rueckfallstand.md) und gelten hier unverändert.**

Der Plan enthält bewusst keinen Code. Maßgeblich ist der Name, nicht die Zeile.

## Ausgangslage

| Bereich | Stand | Zu tun |
|---|---|---|
| `places` (`src/dashboard/shell/views.ts`) | sechs Orte | siebter Ort zwischen „Alerts“ und „Material“ |
| `SceneView.tsx`, `SceneTarget = number \| "topfi"` | Alerts und Topfi in Seitenspalte und Bühne | Widgets als weitere Ziele |
| `LiveDesk.tsx`, `LiveCounters.tsx` | Pult, fragt alle 5 s ab, solange es sichtbar ist | Zeile „Widgets“ |
| Live-Rückfrage (`shell/live-ask.tsx`) | vor allem, was sofort in den Stream wirkt | vor „Einblenden“ |
| `data/api.ts`, `keys.ts`, `writes.tsx` | Zugriff, Schlüssel, Schreibwege | Widgets ergänzen |
| `kindInfo.widget` (`changes/texts.ts`) | Eintrag aus Teil 1 mit geliehenem Symbol | eigenes Symbol, Feldnamen |
| „Verbindung“ | Knopf für den Abgleich (`POST /subscriptions/reconcile`) | dieselbe Anfrage hinter „Erneut versuchen“ |
| `DESIGN.md` | „Sechs Orte“ | nachziehen |

## Dateien

Neu unter `src/dashboard/widgets/`: `WidgetsSection.tsx`, `HotWordsForm.tsx`, `widget-data.ts`, `widget-texts.ts`; `src/dashboard/live/LiveWidgets.tsx`; `src/dashboard/editor/WidgetScenePreview.tsx`; `src/dashboard/styles/widgets.css`; Tests `tests/dashboard/widgets*.test.tsx`, `tests/e2e/widgets.spec.ts` (Gruppe `c`).
Geändert: `shell/views.ts`, `Rail.tsx`, `icons.tsx`, `SettingsPage.tsx`, `data/api.ts`, `keys.ts`, `editor/SceneView.tsx`, `live/LiveDesk.tsx`, `changes/texts.ts`, `styles/scene.css`, `live.css`, `DESIGN.md`, `docs/designs/alertwerk-spec.md`.
**Nicht ändern:** alles unter `src/channel*`, `src/widgets-api.ts`, `src/stage.ts`, `src/shared/` außer einem Fehler, den ein Test dieses Teils aufdeckt; dann anhalten und melden.

## Verträge

**Consumes (aus Teil 1 und 2):** die sechs Routen aus Spec 5.7 mit `WidgetView`, den Fehlercodes `widget_kind_taken`, `widget_limit`, `chat_capacity`, `chat_unavailable`, `conflict`, `validation_failed` mit `fields`; `WidgetChatState`; `widgetKindInfo` mit `label`, `size`, `sample`, `defaults`, `validate`; `HotWordsSettings`, `HOT_WORDS_SAMPLE`; `renderWidgets` und `DEFAULT_WIDGET_PLACE`; `live.notice`.

**Produces:**
- Ansicht `{ id: "widgets", label: "Widgets", hash: "#widgets" }` im Ort `{ id: "widgets", label: "Widgets" }`.
- `widget-data.ts`: `useWidgets(channelId)`, `createWidget`, `saveWidget`, `deleteWidget`, `showWidget`, `hideWidget`, `retryChat` als Schreibwege nach dem Muster von `writes.tsx`; Schlüssel `keys.widgets(channelId)`.
- `widget-texts.ts`: `chatStateText(state: WidgetChatState): { text: string; action: "retry" | null; blocksShow: boolean }` und `widgetErrorText(code: string): string`.
- `SceneTarget = number | "topfi" | \`widget:${number}\``.

## Texte

| Anlass | Text |
|---|---|
| `ok` | Chat verbunden |
| `local` | Ohne Twitch-Abo (lokal) |
| `pending` | Chat wird eingerichtet … |
| `unauthorized` | Kanal ist nicht autorisiert |
| `no_slot` | Kein Chat-Platz frei. Höchstens zwei Kanäle nutzen den Chat. · „Erneut versuchen“ |
| `error` | Chat-Abo fehlgeschlagen. Einzelheiten unter „Verbindung“. · „Erneut versuchen“ |
| `chat_capacity` beim Anlegen | Hot Words liest den Chat mit. Dafür ist gerade kein Chat-Platz frei: Höchstens zwei Kanäle nutzen den Chat. |
| `widget_kind_taken` | Hot Words gibt es in diesem Kanal schon. |
| `overlay_outdated` | Die Overlay-Seite in OBS kennt Widgets noch nicht. Lade die Browserquelle in OBS neu. |
| eingeblendet | Eingeblendet seit <Zeit>, bei `notice: capped` dazu „Obergrenze erreicht“ |
| leer | Noch kein Widget. · „Widget hinzufügen“ |

Die Felder des Formulars und ihre Beschriftung stehen in der Skizze in Spec 5.8. Deutsch, du-Form, kein Erklärabsatz.

## Entscheidungen

| Nr. | Frage | Entscheidung |
|---|---|---|
| E1 | Speichern | ein Knopf je Widget für Name und Einstellungen, mit `expected_revision`; bei `conflict` „Neu laden“, nichts wird still überschrieben. Der Platz wird in der Szene gespeichert, wie bei Alerts |
| E2 | Listenfelder | `extra_fillers` und `ignored_logins` als Chips mit Eingabefeld, nach dem Muster der Sperrbegriffe in `ListsSection.tsx` |
| E3 | Wie zeichnet die Szene? | mit `renderWidgets` aus `src/shared/widget-render.ts` und `sample` der Art. Keine zweite Zeichenfassung |
| E4 | Wie oft fragt das Pult ab? | wie die Zähler, alle 5 s, solange es sichtbar ist; nach eigenem Ein- oder Ausblenden sofort |
| E5 | „Einblenden“ auf der Seite „Widgets“ | derselbe Schreibweg wie im Pult, mit Live-Rückfrage. „Ausblenden“ ohne |
| E6 | „Widget hinzufügen“ | zeigt die Arten aus dem Vokabular mit `available`; eine belegte `single`-Art ist gesperrt mit Grund |

## Tasks

### Task 1: Ort und Daten

**Dateien:** `views.ts`, `Rail.tsx`, `icons.tsx`, `SettingsPage.tsx`, `data/api.ts`, `keys.ts`, `widgets/widget-data.ts`, `widget-texts.ts`; Tests `tests/dashboard/widgets-data.test.tsx`, vorhandene Tests zur Leiste.

- [ ] Rote Tests: `#widgets` führt zur Ansicht, die Leiste hat sieben Orte in der Reihenfolge Live, Regeln, Alerts, Widgets, Material, Kanal, Änderungen; Pfeiltasten und Hover-Menü laufen wie bei den anderen. Tests, die sechs Orte zählen, werden auf sieben angepasst; das ist die einzige erlaubte Änderung an ihnen.
- [ ] Rote Tests: `chatStateText` für alle sieben Zustände nach der Tabelle; `widgetErrorText` für jeden Code, unbekannte Codes ergeben den allgemeinen Fehlertext. Jeder Schreibweg macht `keys.widgets` ungültig.
- [ ] Umsetzen. Commit: `✨ feat(widgets): Ort „Widgets“ im Dashboard`

### Task 2: Seite „Widgets“

**Dateien:** `widgets/WidgetsSection.tsx`, `HotWordsForm.tsx`, `styles/widgets.css`; Test `tests/dashboard/widgets-section.test.tsx`.

- [ ] Rote Tests: leerer Zustand mit der einen Aktion; Anlegen zeigt das Formular mit den Vorgaben, `ignored_logins` zeigt den Chip „fossabot“; `chat_capacity` und `widget_kind_taken` stehen am Ort, nichts ist angelegt (T23, erster Teil).
- [ ] Rote Tests: Jedes Feld aus Spec 6.1 lässt sich ändern; „Speichern“ sendet nur Geändertes mit `expected_revision`; Feldfehler aus `fields` stehen in der reservierten Zeile am Feld; `conflict` bietet „Neu laden“ und behält die Eingaben; Verlassen mit Änderungen fragt nach.
- [ ] Rote Tests: Chips hinzufügen und entfernen mit Tastatur; das 101. Füllwort und der 51. Login werden mit Grund abgelehnt; Eingaben werden klein geschrieben.
- [ ] Rote Tests: Löschen fragt nach und meldet mit „Rückgängig“ wie bei Alerts. Die Zeile zu Command und Sperrbegriffen steht da; „Listen“ führt zu `#material/listen`.
- [ ] Umsetzen. Commit: `✨ feat(widgets): Hot Words einstellen`

### Task 3: Szene

**Dateien:** `editor/SceneView.tsx`, `WidgetScenePreview.tsx`, `styles/scene.css`; Test `tests/dashboard/widgets-scene.test.tsx`.

- [ ] Rote Tests: Ein Widget steht in der Seitenspalte nach Alerts und Topfi und auf der Bühne mit `sample`, gezeichnet von `renderWidgets`. Ziehen und die Zahlenfelder X, Y, Breite ändern `place`; Speichern sendet `PUT` mit `place` und `expected_revision`; Werte außerhalb der Bereiche werden wie bei Alerts begrenzt. Ohne Widget ist die Szene unverändert.
- [ ] Rote Tests: „In der Szene platzieren“ auf der Seite „Widgets“ öffnet `#alerts/szene` mit dem Widget als gewähltem Ziel.
- [ ] Umsetzen. Commit: `✨ feat(widgets): Widgets in der Szene platzieren`

### Task 4: Pult

**Dateien:** `live/LiveWidgets.tsx`, `LiveDesk.tsx`, `styles/live.css`; Test `tests/dashboard/live-widgets.test.tsx`.

- [ ] Rote Tests: Je Widget ein Schalter mit Zustand in Worten. Einblenden bei laufendem Stream oder unbekanntem Status fragt nach, Ausblenden nie. Bei `blocksShow` ist der Schalter gesperrt und nennt den Grund; „Erneut versuchen“ ruft den Abgleich und fragt danach neu ab (T23, zweiter Teil). `chat_unavailable` als Antwort steht am Schalter.
- [ ] Rote Tests: `overlay_outdated` zeigt den Hinweis; `notice: capped` zeigt „Obergrenze erreicht“. Ohne Widget fehlt die Zeile ganz, das Pult verschiebt sich nicht.
- [ ] Umsetzen. Commit: `✨ feat(widgets): Widgets im Pult ein- und ausblenden`

### Task 5: Änderungen

**Dateien:** `changes/texts.ts`, `icons.tsx`; vorhandener Test `tests/dashboard/changes.test.tsx`.

- [ ] Rote Tests: Ein Eintrag der Art `widget` zeigt „Widget“ mit eigenem Symbol; Vorher und Nachher nennen `name`, `places` und die Felder aus Spec 6.1 in Worten, etwa „Einträge“, „Wort erscheint ab“, „Im Chat bedienen“. Zurückholen eines gelöschten Widgets erscheint in der Prüfansicht; `chat_slot_full` steht dort als Einschränkung.
- [ ] Umsetzen. Commit: `✨ feat(widgets): Widgets in „Änderungen“ benennen`

### Task 6: Browser, Doku, Abschluss

**Dateien:** `tests/e2e/widgets.spec.ts`, `scripts/e2e-groups.json`, `DESIGN.md`, `docs/designs/alertwerk-spec.md`, `AGENTS.md`.

- [ ] E2E (T22): Widget anlegen, in der Szene verschieben, im Pult einblenden; die Overlay-Seite zeigt es am neuen Platz, nach Neuladen wieder; ausblenden. Läuft mit `chat: local`.
- [ ] E2E (T24) bei 1519 × 739 und 390 × 844 mit klassischen Bildlaufleisten, je für „Widgets“, Szene und Pult: kein Querscrollen, genau ein Scrollbereich, nichts Klebendes, Karten links und rechts bündig mit den Nachbarn, Fokusrahmen ganz sichtbar. Bilder ansehen, nicht nur messen.
- [ ] Doku: `DESIGN.md` („Sieben Orte“, Abschnitt zu Widgets nach dem Muster „Listen, Zähler, Medien“), Hauptspec 8 (Einstellungsseite), `AGENTS.md` (`src/dashboard/widgets/`). Commit: `📝 docs(widgets): Bedienung der Widgets beschreiben`
- [ ] Prüfbefehle, Zweitmeinung, PR.

## Review Focus

1. Die Szene zeichnet anders als das Overlay, weil sie eine eigene Fassung hat (Task 3, E3).
2. „Speichern“ überschreibt den Platz, den die Szene inzwischen gesetzt hat (Task 2, nur Geändertes senden; Task 3).
3. Der Schalter im Pult bleibt nach `chat_unavailable` auf „an“ stehen (Task 4).
4. Bei 390 px läuft die Zeile mit Chips oder der Schalter aus der Karte (Task 6, T24).
5. Ein Test zählt noch sechs Orte und wird gelöscht statt angepasst (Task 1).

## PR und Abnahme

- Branch `feat/widgets-3-dashboard`, Basis `feat/widgets-2-hot-words` (gestapelt). Titel: `✨ feat(widgets): Widgets im Dashboard einstellen, platzieren und einblenden`. Im Text: `Closes #265`, `Closes #266`. Das Epic #264 bleibt offen und wird nur erwähnt.
- **Mensch, in dieser Reihenfolge:** erst nach dem bestandenen OBS-Test aus Teil 2 mergen (Basis auf `main` umstellen), Release veröffentlichen, dann im Stream-Deck einen Knopf mit der Chat-Nachricht `!hotwords` anlegen und einmal im Stream probieren.
- Rückweg: der Stand aus Teil 2; Hot Words bleibt dann über Chat und API bedienbar.

## Abdeckung

Spec 5.8: Task 1 bis 4. 5.6 (Texte, „Erneut versuchen“): Task 1, 4. 6.1 (Oberfläche): Task 2. 5.5 (Anzeige im Verlauf): Task 5. T22: Task 6. T23: Task 2, 4. T24: Task 6. `overlay_outdated` und „Obergrenze erreicht“: Task 4.
