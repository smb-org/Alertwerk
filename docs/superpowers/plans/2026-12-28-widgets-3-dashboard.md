# Widgets, Teil 3: Dashboard: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Im Dashboard gibt es den Ort „Widgets“. Dort lässt sich Hot Words anlegen und einstellen, in der Szene platzieren und im Pult ein- und ausblenden. Damit sind #265 und #266 fertig.

**Spec:** [docs/designs/widgets-und-hot-words.md](../../designs/widgets-und-hot-words.md), freigegeben; hier Abschnitt 5.8, 5.6 (Texte der Zustände) und 6.1. „T24“ meint Testfall 24 aus Spec 9. Vorgänger: [Teil 2](2026-12-28-widgets-2-hot-words.md). **Global Constraints und Halteregeln stehen in [Teil 1](2026-12-28-widgets-1-fundament.md) und gelten hier unverändert.**

Der Plan enthält bewusst keinen Code. Maßgeblich ist der Name, nicht die Zeile.

## Anschluss an Teil 1 und 2

Teil 1 (#278) und Teil 2 (#280) sind auf `main`; geprüft gegen 980f803. Dieser Abschnitt geht älteren Sätzen des Plans vor.

**API**

- `GET /widgets` liefert `{widgets: WidgetView[]}`, `POST` 201 und `PUT` 200 je einen `WidgetView`, `DELETE`, `show` und `hide` 204. Jeder Schreibweg sendet einen JSON-Körper, auch `show` und `hide` (`{}`), sonst antwortet der Worker 403 `invalid_request`.
- `POST` verlangt `name`; gesendet werden `kind` und als Name das `label` der Art. Die Vorgaben setzt der Server.
- **`settings` wird als Ganzes ersetzt, und die Prüfung verlangt alle Felder.** „Nur Geändertes“ heißt: `name` nur, wenn geändert; `settings` vollständig, sobald eines ihrer Felder geändert ist.
- `show` auf ein eingeblendetes Widget beginnt eine neue Runde bei null. „Einblenden“ gibt es deshalb nur im ausgeblendeten Zustand.
- **`POST /subscriptions/reconcile` dürfen nur Besitzer und Admin**, ein Manager bekommt 403. Er sieht statt „Erneut versuchen“ den Satz aus der Tabelle „Texte“. `SettingsPage` reicht die Rolle weiter (wie `manages` in `ConnectionSection.tsx`).

**Speichern und Konflikte**

- Gespeichert wird wie überall mit `useDraft("widgets", …)` und dem Knopf in der Speicherleiste, ohne zweiten Knopf in der Karte. Die Skizze in Spec 5.8 zeigt den Inhalt, nicht den Ort des Knopfs.
- **Der Entwurf trägt `id`, `record_id` und `revision`, mit denen er begann**; diese sendet er, nicht die zuletzt abgefragten. Pult und Seite fragen alle 5 s ab, sonst überschriebe „Speichern“ still, was jemand anderes inzwischen geändert hat. Einzige Ausnahme: Hat der neue Stand dieselbe `record_id`, denselben Namen und dieselben Einstellungen wie der Ausgangsstand des Entwurfs, hat sich nur der Platz geändert, und der Entwurf übernimmt die neue `revision`.
- Das Formular hängt nicht per `key` an der `record_id`: Ein Import während der Eingabe endet im Konflikt, nicht im stillen Verlust.
- „Neu laden“ ist das vorhandene aus `writes.tsx`. Die Eingaben bleiben, bis jemand es drückt; dann verwirft es den Entwurf. `writes.tsx` braucht dafür nur je einen Eintrag für `widgets` in `draftSections` und `resourceLabel` („Das Widget“).
- Bereiche außer Alerts und Szene fragen beim Wechsel nicht nach: Der Entwurf bleibt stehen, die Speicherleiste nennt ihn. Gefragt wird nur beim Schließen der Seite. Dabei bleibt es.

**Szene**

- Daten und Schreibweg der Szene liegen in `AlertsSection.tsx`, Auswahl und Sichtbarkeit in `AlertOverview.tsx`. Beide gehören zu Task 3. `SceneView.tsx` unterscheidet Ziele an vielen Stellen mit `"topfi"` oder `Number(id)`; jede davon muss `widget:<id>` kennen, auch Alt-Klick, Pfeiltasten und Abbruch eines Zugs.
- `renderWidgets(layer, scene, items, now)` nimmt `WidgetItem`, nicht `WidgetView`: `settings` aus `display()`, `v`, `data` aus `sample`, ein `hide_at` nach `now`. Der ziehbare Rahmen trägt den Platz in Prozent wie bei Alerts. Darin steht eine Schicht in den Maßen der Art (`size`), gezeichnet mit `scene` gleich `size` und Platz 0/0/100, und die Seite skaliert diese Schicht. So wird beim Ziehen nicht neu gezeichnet.
- Die Schicht nimmt keine Zeiger an (`pointer-events: none`), sonst startet das Emote-Bild das Ziehen des Browsers. Sie ist für Vorleseprogramme verborgen, der Rahmen hat den Namen. Widgets liegen unter den Alerts wie im Overlay.
- **Emote und CSP:** Die CSP des Dashboards erlaubt Bilder von `static-cdn.jtvnw.net` schon (`src/index.ts`, wegen der Profilbilder; `channel-avatar.test.ts` hält es fest). Lädt das Bild nicht, zeigt `renderWidgets` den Namen „Kappa“. Es braucht keine Änderung und keine eigenen Beispieldaten. Animationen laufen nicht, weil der Stand nie wechselt.

**Felder**

- Chips und Formular prüfen mit `widgetKindInfo(kind).validate` und übernehmen dessen Ergebnis: Kleinschreibung, doppelte Einträge und Grenzen sind dann dieselben wie auf dem Server. Eine eigene Regel für Füllwörter gibt es nicht. Die Grenzen 100 und 50 sind in `src/shared` nicht exportiert; für die Texte stehen sie wie `BLOCK_TERM_LIMIT` als Konstante mit Verweis im Dashboard.

**Übriges**

- Verlauf: `summary.fields` nennt nur `name`, `settings` oder `places`. Die einzelnen Felder vergleicht das Dashboard selbst; das interne `v` erscheint nie.
- Ein **Import** ersetzt immer alle Widgets, auch wenn die Datei keine enthält. Der Dialog sagt das (Task 5).
- Kein Hinweis beim Anlegen, dass das Widget den Chat-Platz dauerhaft belegt: Die Oberfläche sagt das auch bei Chat-Regeln nicht.
- `feat/persoenliche-videos-ui` ändert ebenfalls `data/keys.ts` und kann vorher gemergt werden. In gemeinsamen Dateien nur Zeilen ergänzen, nichts umsortieren. `data/api.ts` bleibt unverändert, Texte zu Codes stehen in `widget-texts.ts`.

## Ausgangslage

| Bereich | Stand | Zu tun |
|---|---|---|
| `places` (`src/dashboard/shell/views.ts`) | sechs Orte | siebter Ort zwischen „Alerts“ und „Material“ |
| `SceneView.tsx`, `SceneTarget = number \| "topfi"` | Alerts und Topfi in Seitenspalte und Bühne | Widgets als weitere Ziele |
| `LiveDesk.tsx`, `LiveCounters.tsx` | Pult, fragt alle 5 s ab, solange es sichtbar ist | Zeile „Widgets“ |
| Live-Rückfrage (`shell/live-ask.tsx`) | vor allem, was sofort in den Stream wirkt; `LiveKind` kennt sechs Arten | neue Art `show` („Das Einblenden wirkt“, „Trotzdem einblenden“) vor „Einblenden“ |
| `data/keys.ts`, `writes.tsx` | Schlüssel, Schreibwege; `writes.tsx` behandelt `revision_conflict` und `record_identity_conflict` schon für Regeln | Widgets ergänzen, Konflikte nach demselben Muster |
| `kindInfo.widget` (`changes/texts.ts`) | Eintrag aus Teil 1 mit geliehenem Symbol | eigenes Symbol, Feldnamen |
| „Verbindung“ | Knopf für den Abgleich (`POST /subscriptions/reconcile`), nur für Besitzer und Admin | dieselbe Anfrage samt Live-Rückfrage hinter „Erneut versuchen“, für dieselben Rollen |
| „Rückgängig“ nach dem Löschen (`changes/restore.tsx`) | `UndoTarget` kennt `widget` nicht | ergänzen |
| Import (`channels/ImportDialog.tsx`) | nennt Widgets weder im Text noch in den Zahlen | beides |
| `DESIGN.md` | Zeilen 3 und 192 „Sechs Orte“, Zeile 490 „der sechste Ort“ | „Sieben Orte“, „der siebte Ort“ |

## Dateien

Neu unter `src/dashboard/widgets/`: `WidgetsSection.tsx`, `HotWordsForm.tsx`, `WidgetSwitch.tsx` (Zustand in Worten, Ein- und Ausblenden, „Erneut versuchen“; für Seite und Pult), `widget-data.ts`, `widget-texts.ts`; `src/dashboard/live/LiveWidgets.tsx`; `src/dashboard/editor/WidgetScenePreview.tsx`; `src/dashboard/styles/widgets.css`; Tests `tests/dashboard/widgets*.test.tsx`, `tests/e2e/widgets.spec.ts` (Gruppe `c`).
Geändert: `shell/views.ts`, `icons.tsx`, `SettingsPage.tsx`, `live-ask.tsx`, `data/keys.ts`, `writes.tsx`, `editor/AlertsSection.tsx`, `AlertOverview.tsx`, `SceneView.tsx`, `live/LiveDesk.tsx`, `changes/texts.ts`, `Detail.tsx`, `restore.tsx`, `channels/ImportDialog.tsx`, `styles/scene.css`, `live.css`, `scripts/e2e-groups.json`, `DESIGN.md`, `docs/designs/alertwerk-spec.md`, `AGENTS.md`.
**Nicht ändern:** alles unter `src/channel*`, `src/widgets-api.ts`, `src/stage.ts`, `src/shared/`. Deckt ein Test dieses Teils dort einen Fehler auf, anhalten und melden.

## Verträge

**Consumes (aus Teil 1 und 2):** die sechs Routen aus Spec 5.7 mit `WidgetView` (darin `record_id`, `revision`, `chat`, `live.notice`, `overlay_outdated`); die Fehlercodes `widget_kind_unknown`, `widget_kind_unavailable`, `widget_kind_taken`, `widget_limit`, `widget_not_found`, `chat_capacity`, `authorization_unavailable`, `chat_unavailable`, `channel_suspended`, `revision_conflict`, `record_identity_conflict`, `validation_failed` mit `fields`, dazu wie überall `change_history_full` und `change_log_failed`; `WidgetChatState`; `widgetKindInfo` mit `label`, `single`, `available`, `size`, `sample`, `defaults`, `validate`; `HotWordsSettings`, `HOT_WORDS_SAMPLE`; `renderWidgets`.

**Produces:**
- Ansicht `{ id: "widgets", label: "Widgets", hash: "#widgets" }` im Ort `{ id: "widgets", label: "Widgets" }`.
- `widget-data.ts`: `useWidgets(channelId)`, `createWidget`, `saveWidget`, `deleteWidget`, `showWidget`, `hideWidget`, `retryChat` als Schreibwege nach dem Muster von `writes.tsx`; Schlüssel `keys.widgets(channelId)`. `saveWidget` und `deleteWidget` senden immer `expected_revision` und `expected_record_id`: das Formular aus seinem Entwurf, die Szene aus dem Stand, mit dem die Geste begann, das Löschen aus dem angezeigten `WidgetView`. Anlegen fragt nicht nach dem Stream, `showWidget` mit `show`, `hideWidget` nie.
- `widget-texts.ts`: `chatStateText(state: WidgetChatState, canRetry: boolean): { text: string; action: "retry" | null; blocksShow: boolean }`, `widgetErrorText(error: unknown): string` (Codes ohne eigenen Text gehen an `displayError`) und `widgetFieldText(field: string, code: string): string`. **`blocksShow` sperrt nur das Einblenden.** Ein eingeblendetes Widget lässt sich in jedem Zustand ausblenden.
- `SceneTarget = number | "topfi" | \`widget:${number}\``.

## Texte

| Anlass | Text | `blocksShow` |
|---|---|---|
| `not_needed` | kein Text | nein |
| `ok` | Chat verbunden | nein |
| `local` | Ohne Twitch-Abo (lokal) | nein |
| `pending` | Chat wird eingerichtet … | ja |
| `unauthorized` | Kanal ist nicht autorisiert | ja |
| `no_slot` | Kein Chat-Platz frei. Höchstens zwei Kanäle nutzen den Chat. · „Erneut versuchen“ | ja |
| `error` | Chat-Abo fehlgeschlagen. Einzelheiten unter „Verbindung“. · „Erneut versuchen“ | ja |
| `no_slot` und `error` für Manager | derselbe Text, statt des Knopfs „Erneut versuchen kann nur der Besitzer.“ | ja |
| `chat_capacity` beim Anlegen | Hot Words liest den Chat mit. Dafür ist gerade kein Chat-Platz frei: Höchstens zwei Kanäle nutzen den Chat. | |
| `widget_kind_taken` | Hot Words gibt es in diesem Kanal schon. | |
| `widget_limit` | Mehr als 20 Widgets gehen nicht. | |
| `widget_kind_unknown`, `widget_kind_unavailable` | Diese Art lässt sich hier nicht anlegen. | |
| `widget_not_found` | Das Widget gibt es nicht mehr. (und neu abfragen) | |
| `chat_unavailable` | Der Chat ist gerade nicht verbunden. (und neu abfragen, danach steht der Zustand da) | |
| `revision_conflict`, `record_identity_conflict` | der Text, den `writes.tsx` für Regeln zeigt, mit „Neu laden“ | |
| `overlay_outdated` | Die Overlay-Seite in OBS kennt Widgets noch nicht. Lade die Browserquelle in OBS neu. | |
| eingeblendet | Eingeblendet seit <Zeit>, bei `notice: capped` dazu „Obergrenze erreicht. Nicht alle Stimmen zählen.“ | |
| leer | Noch kein Widget. · „Widget hinzufügen“ | |

Die Felder des Formulars und ihre Beschriftung stehen in der Skizze in Spec 5.8, dazu an `auto_hide_min` „leer: nach 6 Stunden“ und „Gilt ab dem nächsten Einblenden.“ Deutsch, du-Form, kein Erklärabsatz.

**Feldfehler.** Jede Kombination, die der Server liefern kann, hat einen Text:

| Feld | Code | Text |
|---|---|---|
| `name` | `text` | Gib einen Namen mit 1 bis 40 Zeichen ein. |
| `name` | `duplicate` | Ein anderes Widget heißt schon so. |
| `entries` / `min_persons` / `auto_hide_min` | `range` | Eine ganze Zahl von 3 bis 10. / 1 bis 10. / 1 bis 120, oder leer. |
| `extra_fillers` | `text` | Nur ein einzelnes Wort bis 25 Zeichen, kein Link und kein Smiley. Etwas anderes zählt im Chat nie. |
| `extra_fillers` | `limit_reached` | Höchstens 100 Füllwörter. |
| `ignored_logins` | `text` | Kein gültiger Login: nur Buchstaben, Ziffern und _, höchstens 25 Zeichen. |
| `ignored_logins` | `limit_reached` | Höchstens 50 Logins. |
| `place` | `range` | Der Platz liegt außerhalb des erlaubten Bereichs. (als Meldung in der Szene) |
| jedes | `enum`, `array_required`, `object_required`, `unknown`, `unknown_key` und Unbekanntes | Dieser Wert wurde abgelehnt. Lade die Seite neu. |

## Entscheidungen

| Nr. | Frage | Entscheidung |
|---|---|---|
| E1 | Speichern | über die Speicherleiste, Name und Einstellungen zusammen; bei einem der beiden Konflikte „Neu laden“, bis dahin bleiben die Eingaben, nichts wird still überschrieben. Der Platz wird in der Szene gespeichert, wie bei Alerts |
| E2 | Listenfelder | `extra_fillers` und `ignored_logins` als Chips mit Eingabefeld, nach dem Muster der Sperrbegriffe in `ListsSection.tsx` |
| E3 | Wie zeichnet die Szene? | mit `renderWidgets` aus `src/shared/widget-render.ts` und `sample` der Art. Keine zweite Zeichenfassung |
| E4 | Wie oft fragen Pult und Seite „Widgets“ ab? | wie die Zähler, alle 5 s, solange sie sichtbar sind; nach eigenem Ein- oder Ausblenden sofort. Die Szene fragt nicht laufend ab |
| E5 | „Einblenden“ auf der Seite „Widgets“ | derselbe Schreibweg wie im Pult, mit Live-Rückfrage. „Ausblenden“ ohne |
| E6 | „Widget hinzufügen“ | zeigt die Arten aus dem Vokabular mit `available`; eine belegte `single`-Art ist gesperrt mit Grund |
| E7 | Zurückholen eines Widgets | braucht keine eigene Oberfläche: Die Prüfansicht zeigt, was der Plan liefert (`name_taken`, `limit_reached`). Einen Hinweis zum Chat-Platz gibt es dort nicht |
| E8 | Wo steht die Zeile im Pult? | als Letztes in der rechten Spalte, unter dem Ereignisstrom. Er gibt die Höhe ab, darüber rückt nichts, auch wenn die Zeile erst nach dem Laden erscheint |

## Erlaubte Änderungen an vorhandenen Tests

Mit eingesetztem Ort und einem zusätzlichen `GET /widgets` in Pult und Szene laufen alle übrigen Dashboard-Tests unverändert (probeweise gemessen). Ihre Attrappen antworten auf `/widgets` teils mit `{}`: Ein fehlendes `widgets` gilt als leere Liste.

- `tests/dashboard/shell.test.tsx` (97), `tests/e2e/react-shell.spec.ts` (82) und `tests/e2e/settings.spec.ts` (137): Die erwartete Liste der Orte bekommt „Widgets“ zwischen „Alerts“ und „Material“.
- `tests/dashboard/views.test.tsx` (29): 14 Ansichten werden 15.
- `tests/e2e/react-shell.spec.ts` (75 bis 81): Die Liste `sections` bekommt `widgets`, weil die Zahl der Tafeln an ihr hängt (83). Die Liste der Bereiche bei 360 px (967) bekommt `widgets` dazu.
- `tests/dashboard/navigation.ts` (4): Eintrag „Widgets“ in `ids`.
- `tests/dashboard/changes.test.tsx`, `channel-place.test.tsx`: nur neue Fälle. Das geliehene Symbol aus Teil 1 hält kein Test fest.
- Sonst keine. Es gilt weiter die Freigabe für alle drei Teile (Teil 1, unter der Tabelle); jede Stelle steht im PR-Text.

## Tasks

### Task 1: Ort und Daten

**Dateien:** `views.ts`, `icons.tsx` (Symbol `widgets`, die Leiste verlangt es), `SettingsPage.tsx`, `live-ask.tsx`, `data/keys.ts`, `writes.tsx`, `widgets/widget-data.ts`, `widget-texts.ts`, `WidgetsSection.tsx` (hier nur die Überschrift, damit der Ort eine Tafel hat); Tests `tests/dashboard/widgets-data.test.tsx`, die Tests zu Orten und Ansichten.

- [ ] Rote Tests: `#widgets` führt zur Ansicht, die Leiste hat sieben Orte in der Reihenfolge Live, Regeln, Alerts, Widgets, Material, Kanal, Änderungen; Pfeiltasten laufen wie bei den anderen. „Widgets“ hat eine Ansicht, also wie „Regeln“ kein Menü. `Rail.tsx` bleibt unverändert.
- [ ] Rote Tests: `chatStateText` für alle sieben Zustände nach der Tabelle, samt `blocksShow` und `action`, `no_slot` und `error` auch ohne `canRetry`; `widgetErrorText` und `widgetFieldText` für jeden Code der Tabellen, unbekannte Codes ergeben den allgemeinen Text. Jeder Schreibweg macht `keys.widgets` ungültig, `retryChat` dazu `keys.subscriptions`; `saveWidget` und `deleteWidget` senden beide Erwartungswerte, `show` und `hide` einen leeren JSON-Körper. Fehler des Abgleichs nennt `channelError`.
- [ ] Umsetzen. Commit: `✨ feat(widgets): Ort „Widgets“ im Dashboard`

### Task 2: Seite „Widgets“

**Dateien:** `widgets/WidgetsSection.tsx`, `HotWordsForm.tsx`, `WidgetSwitch.tsx`, `changes/restore.tsx`, `styles/widgets.css`; Test `tests/dashboard/widgets-section.test.tsx`.

- [ ] Rote Tests: leerer Zustand mit der einen Aktion; Ladefehler mit „Neu laden“; Anlegen zeigt das Formular mit den Vorgaben, `ignored_logins` zeigt den Chip „fossabot“; `chat_capacity` und `widget_kind_taken` stehen am Ort, nichts ist angelegt (T25, erster Satz).
- [ ] Rote Tests: Jedes Feld aus Spec 6.1 lässt sich ändern; „Speichern“ in der Speicherleiste sendet `name` nur geändert, `settings` immer vollständig, nie `place`; Feldfehler aus `fields` stehen in der reservierten Zeile am Feld; am Feld für `auto_hide_min` steht „Gilt ab dem nächsten Einblenden.“
- [ ] Rote Tests: Kommt während der Eingabe ein neuer Stand mit anderem Namen, anderen Einstellungen oder anderer `record_id`, sendet „Speichern“ die alten Erwartungswerte, der Konflikt bietet „Neu laden“, und die Eingaben bleiben bis dahin. Hat sich nur der Platz geändert, gelingt das Speichern. Nach einem Wechsel in einen anderen Ort und zurück steht die Eingabe noch da.
- [ ] Rote Tests: Kopfzeile mit Zustand in Worten und `WidgetSwitch` nach E5: Einblenden mit Rückfrage, Ausblenden ohne; `blocksShow` sperrt nur das Einblenden und nennt den Grund; „Erneut versuchen“ nur für Besitzer und Admin, danach wird neu abgefragt.
- [ ] Rote Tests: Chips hinzufügen und entfernen mit Tastatur; das 101. Füllwort und der 51. Login werden mit Grund abgelehnt, ebenso ein Füllwort, das nie zählen kann („:D“, ein Link, zwei Wörter), und ein ungültiger Login; der Chip zeigt die Schreibweise, die `validate` liefert.
- [ ] Rote Tests: Löschen fragt nach, sendet beide Erwartungswerte und meldet mit „Rückgängig“ wie bei Alerts. Die Zeile zu Command und Sperrbegriffen steht da; „Listen“ führt zu `#material/listen`.
- [ ] Umsetzen. Commit: `✨ feat(widgets): Hot Words einstellen`

### Task 3: Szene

**Dateien:** `editor/AlertsSection.tsx`, `AlertOverview.tsx`, `SceneView.tsx`, `WidgetScenePreview.tsx`, `SettingsPage.tsx`, `widgets/WidgetsSection.tsx`, `styles/scene.css`; Test `tests/dashboard/widgets-scene.test.tsx`.

- [ ] Rote Tests: Ein Widget steht in der Seitenspalte nach Alerts und Topfi und auf der Bühne mit `sample`, auch wenn es nicht gewählt ist, gezeichnet von `renderWidgets`. Ziehen, Größe ändern, Pfeiltasten und die Zahlenfelder X, Y, Breite ändern `place`, mit Live-Rückfrage wie bei Topfi; Speichern sendet `PUT` nur mit `place` und beiden Erwartungswerten; Werte außerhalb der Bereiche werden wie bei Alerts begrenzt. Ein Konflikt lädt neu und meldet es wie bei Topfi. Ohne Widget ist die Szene unverändert; scheitert nur `GET /widgets`, lassen sich Alerts und Topfi weiter platzieren.
- [ ] Rote Tests zur Zeichnung: Die Schicht enthält Name, die fünf Zeilen aus `sample` und das Bild zu „Kappa“; ein Ladefehler des Bilds zeigt „Kappa“ als Text; die Zahl der Zeilen folgt `entries`; Ziehen zeichnet nicht neu; die Skalierung ist Rahmenbreite durch `size.w`. Danach ein Bildschirmfoto der Szene bei 1519 × 739 **ansehen** und neben das Overlay mit demselben Platz legen.
- [ ] Rote Tests: Nach dem Speichern des Platzes trägt die Seite „Widgets“ die neue Revision: Ein anschließendes „Speichern“ dort gelingt ohne Konflikt und lässt den Platz stehen, auch wenn der Entwurf schon vor dem Verschieben begonnen war.
- [ ] Rote Tests: „In der Szene platzieren“ auf der Seite „Widgets“ öffnet `#alerts/szene` mit dem Widget als gewähltem Ziel (`openScene`, `SceneRequest` wie bei Topfi), auch wenn es dort ausgeblendet war, und setzt den Fokus darauf.
- [ ] Umsetzen. Commit: `✨ feat(widgets): Widgets in der Szene platzieren`

### Task 4: Pult

**Dateien:** `live/LiveWidgets.tsx`, `LiveDesk.tsx`, `styles/live.css`; Test `tests/dashboard/live-widgets.test.tsx`.

- [ ] `LiveWidgets` nutzt `WidgetSwitch` aus Task 2, keine zweite Fassung. Rote Tests: Je Widget ein Schalter mit Zustand in Worten. Einblenden bei laufendem Stream oder unbekanntem Status fragt nach, Ausblenden nie. Ist das Widget ausgeblendet und `blocksShow` wahr, ist der Schalter gesperrt und nennt den Grund; „Erneut versuchen“ ruft den Abgleich und fragt danach neu ab, ein Manager sieht stattdessen den Satz (T25, zweiter Satz). `chat_unavailable` als Antwort steht am Schalter, der Schalter steht danach auf „aus“.
- [ ] Rote Tests (T25, dritter Satz): Ein **eingeblendetes** Widget im Zustand `error`, `no_slot`, `pending` und `unauthorized`: Der Schalter ist bedienbar, ein Klick ruft `hide`, danach ist er gesperrt mit Grund.
- [ ] Rote Tests: `overlay_outdated` zeigt den Hinweis; `notice: capped` zeigt „Obergrenze erreicht. Nicht alle Stimmen zählen.“ Ohne Widget fehlt die Zeile ganz, das Pult verschiebt sich nicht (E8).
- [ ] Umsetzen. Commit: `✨ feat(widgets): Widgets im Pult ein- und ausblenden`

### Task 5: Änderungen und Import

**Dateien:** `changes/texts.ts`, `Detail.tsx`, `channels/ImportDialog.tsx`; vorhandene Tests `tests/dashboard/changes.test.tsx`, `channel-place.test.tsx`.

- [ ] Rote Tests: Ein Eintrag der Art `widget` zeigt „Widget“ mit dem Symbol `widgets` aus Task 1; Vorher und Nachher nennen `name`, `places` und die Felder aus Spec 6.1 in Worten, etwa „Einträge“, „Wort erscheint ab“, „Im Chat bedienen“. Aus `settings` steht je geändertem Feld eine Zeile, unveränderte und `v` fehlen; ein Platz steht als X, Y und Breite in Prozent. Ein angelegtes oder gelöschtes Widget zeigt seinen Stand (`factFields`). Ein gelöschtes Widget erscheint in der Prüfansicht des Zurückholens; `limit_reached` und `name_taken` stehen dort mit den Texten, die es für Alerts schon gibt.
- [ ] Rote Tests: Der Importdialog nennt Widgets unter „Ersetzt“ (nach „Zähler“) und in „In der Datei“, bei einer Datei ohne `widgets` als „0 Widgets“.
- [ ] Umsetzen. Commit: `✨ feat(widgets): Widgets in „Änderungen“ und beim Import benennen`

### Task 6: Browser, Doku, Abschluss

**Dateien:** `tests/e2e/widgets.spec.ts`, `scripts/e2e-groups.json`, `DESIGN.md`, `docs/designs/alertwerk-spec.md`, `AGENTS.md`.

- [ ] E2E (T24): Widget anlegen, in der Szene verschieben, im Pult einblenden; die Overlay-Seite zeigt es am neuen Platz, nach Neuladen wieder; ausblenden. Läuft mit `chat: local`: Vor dem Einblenden warten, bis der Zustand da ist, und vorhandene Widgets zuerst löschen (Muster `newWidget` in `widgets-overlay.spec.ts`; der Kanal gehört allen Specs).
- [ ] E2E: In der Szene steht das Emote als Bild und meldet keinen CSP-Verstoß; `static-cdn.jtvnw.net` beantwortet der Test selbst, einmal mit Bild, einmal mit Fehler.
- [ ] E2E (T26) bei 1519 × 739 und 390 × 844 mit klassischen Bildlaufleisten, je für „Widgets“, Szene und Pult: kein Querscrollen, genau ein Scrollbereich, nichts Klebendes, Karten links und rechts bündig mit den Nachbarn, Fokusrahmen ganz sichtbar. Dazu die Leiste mit sieben Orten bei 1280 × 560: „Suchen“ bleibt ganz sichtbar (rechnerisch 4 px Luft). Bilder ansehen, nicht nur messen.
- [ ] Doku: `DESIGN.md` („Sieben Orte“ an allen drei Stellen, Abschnitt zu Widgets nach dem Muster „Listen, Zähler, Medien“), Hauptspec 8 (Einstellungsseite), `AGENTS.md` (`src/dashboard/widgets/`). Commit: `📝 docs(widgets): Bedienung der Widgets beschreiben`
- [ ] Prüfbefehle, einmal Codex-Review, `git push -u origin feat/widgets-3-dashboard`, `gh pr create --base main`.

## Review Focus

1. Die Szene zeichnet anders als das Overlay, weil sie eine eigene Fassung hat (Task 3, E3).
2. „Speichern“ überschreibt den Platz, den die Szene inzwischen gesetzt hat, oder scheitert danach an der alten Revision (Task 2; Task 3, zweiter Test).
3. Ein eingeblendetes Widget lässt sich nicht ausblenden, weil der Chat-Zustand den Schalter sperrt (Task 4, zweiter Test).
4. Bei 390 px läuft die Zeile mit Chips oder der Schalter aus der Karte (Task 6, T26).
5. Löschen ohne `expected_record_id` trifft ein Ersatz-Widget mit derselben `id` (Task 1, Task 2).
6. Die laufende Abfrage schiebt dem Entwurf eine fremde Revision unter, und „Speichern“ überschreibt still (Task 2, dritter Test).

## PR und Abnahme

- Branch `feat/widgets-3-dashboard`, abgezweigt von `main` mit #280, Basis des PRs `main`; nichts ist mehr gestapelt. Titel: `✨ feat(widgets): Widgets im Dashboard einstellen, platzieren und einblenden`. Im Text: `Closes #265`, `Closes #266`. Das Epic #264 bleibt offen und wird nur erwähnt.
- **Mensch, in dieser Reihenfolge:** **erst nach dem bestandenen OBS-Test aus Teil 2** mergen; der PR-Text sagt das oben. Danach Release veröffentlichen, dann im Stream-Deck einen Knopf mit der Chat-Nachricht `!hotwords` anlegen und einmal im Stream probieren.
- Rückweg: der Stand aus Teil 2 (gleiches Schema); Hot Words bleibt dann über Chat und API bedienbar.

## Abdeckung

Spec 5.8: Task 1 bis 4. 5.6 (Texte, „Erneut versuchen“, Ausblenden geht immer): Task 1, 4. 5.7 (Erwartungswerte aus Sicht der Oberfläche): Task 1, 2, 3. 6.1 (Oberfläche): Task 2. 5.5 (Anzeige im Verlauf, Import): Task 5. T24: Task 6. T25: Task 2, 4. T26: Task 6. `overlay_outdated` und „Obergrenze erreicht“: Task 2, 4.
