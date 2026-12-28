# Widgets, Teil 1: Fundament auf Server und Overlay: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Alertwerk kann Widgets speichern, platzieren, ein- und ausblenden und im vorhandenen Overlay zeigen, mit Verlauf, Zurückholen, Export und Import. Außerhalb von Tests entsteht noch auf keinem Weg ein Widget, im Dashboard ist nichts zu sehen.

**Spec:** [docs/designs/widgets-und-hot-words.md](../../designs/widgets-und-hot-words.md), freigegeben; hier vor allem Abschnitt 5. „Spec 5.5“ meint ihren Abschnitt, „T3“ ihren Testfall 3 aus Abschnitt 9. Folgepläne: [Teil 2](2026-12-28-widgets-2-hot-words.md), [Teil 3](2026-12-28-widgets-3-dashboard.md). Einen Teil 0 gibt es nicht.

Der Plan enthält bewusst keinen Code. Maßgeblich ist der Name, nicht die Zeile. **Ausgangsstand ist der Branch `docs/widgets-hot-words`** (`main` nach `v0.9.0` plus Entwurf und Pläne).

## Global Constraints (gelten für alle drei Teile)

- **Nach außen ist genau erlaubt:** `git push -u origin <eigener Branch>`, `gh pr create`, lesende `gh`-Aufrufe (`gh pr view`, `gh pr list`, `gh issue view`) und einmal vor dem PR `/codex:review --model gpt-6.2-sol`. **Gesperrt sind** `gh issue edit`, `gh api`, `git rebase`, `curl`, jeder Merge, jedes Release, jeder Deploy und jede Verbindung zu anderen Rechnern. Scheitert ein erlaubter Aufruf an einer Sperre, anhalten und melden, nicht umgehen.
- Die Issues #264, #265 und #266 sind zugewiesen. Dazu gibt es keinen Schritt.
- Issues, PRs, Commits und Doku auf Deutsch, Bezeichner auf Englisch. Commits: Gitmoji plus Conventional Commit mit Scope `widgets`.
- Öffentliches Repo: keine echten Twitch-IDs, Namen oder Secrets; keine Ziffernfolgen ab sechs Stellen in `src`, `tests`, `wrangler.jsonc`, `.dev.vars.example`. Test-IDs kommen aus `tests/worker/test-ids.ts`.
- Architekturregeln der Hauptspec 2.3: im Webhook-Pfad kein Netzwerk, ein Scheduler (`nextWake()`), neue Logik als freie Funktionen mit schmalem Kontext, keine Datei unter `src/channel*` über 2 000 Zeilen, `channel.ts` nur Einstiegspunkte.
- Je Task: Test rot sehen, umsetzen, grün, ein Commit. Keine neue Abhängigkeit.
- **Prüfbefehle:** `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm e2e`, dazu `grep -rnE '[0-9]{6,}' src tests wrangler.jsonc .dev.vars.example` ohne neue Treffer. `typecheck` und `lint` dürfen gleichzeitig laufen. **`pnpm test` und `pnpm e2e` laufen nie gleichzeitig:** Beide bauen zuerst nach `dist`, und `pnpm e2e` belegt Port 22175. Zwei Nachtläufe laufen nie gleichzeitig. Ist der Port belegt, anhalten und melden, keinen fremden Prozess beenden.
- **Kein Rückfallstand (Spec 5.1):** Nach dem Release startet ein älterer Stand auf Schema 18 nicht mehr. Das ist entschieden, weil noch kein Kanal in Benutzung ist. Nichts bauen, was nur Bestand absichert.

## Halteregeln (gelten für alle drei Teile)

Anhalten und melden, statt zu raten, wenn:

1. der Basis-Branch einen Namen aus „Consumes“ nicht enthält oder anders schreibt;
2. ein Schritt eine Datei ändern müsste, die „Nicht ändern“ nennt, oder eine Datei unter `src/channel*` über 2 000 Zeilen brächte;
3. ein vorhandener Test geändert werden müsste und die Änderung nicht unter „Erlaubte Änderungen an vorhandenen Tests“ des Teils steht und auch nicht unter die Freigabe für alle drei Teile fällt (Teil 1, unter der Tabelle). Keine vorhandene Assertion entfällt, kein Test wird gelöscht oder übersprungen;
4. derselbe Fehler nach drei Versuchen bleibt oder ein Prüfbefehl schon auf dem Ausgangsstand rot ist;
5. Spec und Plan sich widersprechen. Dann gilt nichts von beiden stillschweigend.

## Ausgangslage

| Bereich | Stand | Zu tun |
|---|---|---|
| `SCHEMA_VERSION`, `SCHEMA_TOLERATED_VERSION` (`src/channel/schema.ts`) | beide 17; `MIGRATIONS` endet bei 17 | Eintrag 18, beide Konstanten 18 |
| Test-Hooks für alte Schemata (`test-hooks.ts`) | `prepareSchema8ForTest` bis `prepareSchema16ForTest` und `installVersion11RuleFixtureForTest` bauen zurück mit `dropSchema17ForTest`; `prepareSchema17ForTest` tut auf Version 17 nichts und legt sonst die Tabellen von 17 an | müssen auch die drei neuen Tabellen kennen (Task 1) |
| Identität (`admin.ts`, `helpers.ts`, `changes/revision.ts`) | `checkRevision`, `expected_record_id`, Codes `revision_conflict` und `record_identity_conflict`; `raiseRevisionHighWater`, `nextRestoredRevision` | für Widgets genauso |
| `KNOWN_OVERLAY_CAPS` (`overlay-caps.ts`) | `trim`, `after_voice`, `voice_parts` | `widgets` |
| Overlay-Seite (`src/stage.ts`) | Topfi `z-index` 0, `#root` 1; unbekanntes `t` wird übergangen; bei `link_rotated` und `channel_suspended` kein Reconnect | dritte Schicht, zwei Nachrichten, Aufräumen |
| Funktionen fürs Overlay-Skript | in sich geschlossen, per `toString()` kopiert (`voice-parts-run.ts`) | Zeichenfunktion ebenso |
| Platz eines Alerts | `scene.place = {scene, x, y, sw}`, gerechnet in `src/stage.ts` | dieselbe Rechnung für Widgets |
| Sperre | `completeSuspensionCleanup` (`eventsub.ts`): die `transactionSync`, die `admin.suspended = true` schreibt und `recordSuspension` ruft | dort `widget_live` leeren |
| Verlauf und Zurückholen | je Art Einträge an mehreren Stellen des Codes, siehe Task 4 | Art `widget` |
| Routen eines Kanals | Rollenprüfung im Worker (`handleChannelApi`), eigene Datei für den Verlauf (`src/changes-api.ts`) | `src/widgets-api.ts` nach demselben Muster |
| Inventur (`changes-coverage.test.ts`) | liest Routen aus `index.ts`, `changes-api.ts`, `admin.ts` und alle Methoden von `ChannelObject` | neue Quellen und Methoden aufnehmen |
| Import (`config-import.ts`) | verlangt jeden Abschnitt als Liste, ersetzt alles in `replace`, schreibt die Elemente über `importElements` (`changes/import.ts`, Liste `REPLACED`) | Schlüssel `widgets`, optional |

## Dateien

Neu: `src/shared/widgets.ts`, `src/shared/widget-render.ts`, `src/widgets-api.ts`, unter `src/channel/widgets/`: `context.ts`, `store.ts`, `kinds.ts`, `live.ts`, `routes.ts`; Tests `tests/worker/widgets-*.test.ts`, `tests/fixtures/changes/schema-18.json`, `scripts/test-overlay-widgets.mjs`, `tests/e2e/widgets-overlay.spec.ts`.
Geändert: `src/channel/schema.ts`, `test-hooks.ts`, `src/channel.ts`, `admin.ts` (Weiterreichen, `restoreContext`), `overlay-caps.ts`, `eventsub.ts` (nur die Sperr-Transaktion), `src/stage.ts`, `src/index.ts`, `src/shared/changes.ts`, unter `src/channel/changes/` genau die in Task 3, 4 und 8 genannten Dateien, `config-import.ts`, `config-transfer.ts`, `src/dashboard/changes/texts.ts` (ein Eintrag), `scripts/run-tests.mjs`, `scripts/e2e-groups.json`.
**Nicht ändern:** `src/directory.ts`, `src/channel/ingest.ts`, `evaluation.ts`, `eventSubTypes()`, alles übrige unter `src/dashboard/`, die CSP in `src/stage.ts`.

## Verträge

**Migration 18** legt exakt diese Tabellen an, ohne Index und ohne weitere Spalten. Sie ändert weder Regeln noch Einstellungen und schreibt deshalb keinen Eintrag `migrate`.

```
widget       (id INTEGER PRIMARY KEY, record_id TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, name TEXT NOT NULL UNIQUE,
              settings TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL)
widget_place (widget_id INTEGER NOT NULL, overlay TEXT NOT NULL DEFAULT 'main', x REAL NOT NULL, y REAL NOT NULL,
              sw REAL NOT NULL, PRIMARY KEY (widget_id, overlay))
widget_live  (widget_id INTEGER PRIMARY KEY, shown_at INTEGER NOT NULL, hide_at INTEGER NOT NULL,
              saved_at INTEGER NOT NULL, data TEXT)
```

**Identität (Spec 5.1).** `id` darf wiederverwendet werden; es schützen `record_id` und `revision`. `PUT` und `DELETE` verlangen `expected_revision` und `expected_record_id` und antworten wie die Regel-Routen: erst `checkRevision` (`invalid_expected_revision` 400, `revision_conflict` 409 mit `revision`), dann `record_identity_conflict` 409 mit `revision` und `record_id`. Das schreibende SQL trägt `WHERE id = ? AND revision = ? AND record_id = ?`. Jedes Entfernen (Route, Import, Rücknahme eines Imports) ruft vorher `raiseRevisionHighWater` mit der Revision des Widgets. **Jedes** Anlegen (Route, Import, Zurückholen) setzt `nextRestoredRevision`, weil die `id` die eines gelöschten Widgets sein kann.

**Produces:**

`src/shared/widgets.ts`
- `type WidgetKind = "hot_words"`, `WIDGET_LIMIT = 20`, `WIDGET_NAME_MAX = 40`, `DEFAULT_WIDGET_PLACE: WidgetPlace`.
- `interface WidgetPlace { x: number; y: number; sw: number }`, Bereiche wie `frame` in `compose.ts` (`x`, `y` von -50 bis 150, `sw` von 1 bis 150); `validateWidgetPlace(raw: unknown): WidgetPlace | null`.
- `interface WidgetKindInfo { kind: WidgetKind; label: string; single: boolean; v: number; needsChat: boolean; available: boolean; size: { w: number; h: number }; safetyMs: number; sample: unknown; defaults(): Record<string, unknown>; validate(raw: unknown): { ok: true; settings: Record<string, unknown> } | { ok: false; fields: Array<{ field: string; code: string }> }; display(settings: Record<string, unknown>): Record<string, unknown>; hideAfterMs(settings: Record<string, unknown>): number }`.
- `widgetKindInfo(kind: string): WidgetKindInfo | null`. Für `hot_words` in diesem Teil: `single: true`, `needsChat: true`, `available: false`, `safetyMs` sechs Stunden, `defaults()` und `validate` nehmen nur ein leeres Objekt an, `sample` ist `null`, `hideAfterMs` liefert `safetyMs`.
- `interface WidgetItem { id: number; kind: string; v: number; name: string; place: WidgetPlace; hide_at: number; settings: Record<string, unknown>; data: unknown }`.
- `type WidgetChatState = "not_needed" | "unauthorized" | "local" | "ok" | "pending" | "no_slot" | "error"`.
- `interface WidgetView { id: number; record_id: string; revision: number; kind: string; name: string; settings: Record<string, unknown>; place: WidgetPlace; live: { shown_at: number; hide_at: number; notice: string | null } | null; chat: WidgetChatState; overlay_outdated: boolean }`.

`src/shared/widget-render.ts` (in sich geschlossen, keine Importe zur Laufzeit)
- `renderWidgets(layer: HTMLElement, scene: { w: number; h: number }, items: WidgetItem[], now: number): void` ersetzt den ganzen Inhalt der Schicht; `renderWidgetData(layer: HTMLElement, id: number, data: unknown): void` ersetzt den Stand eines Widgets; `clearWidgets(layer: HTMLElement): void`.
- Hot Words zeichnet in diesem Teil nur Fläche, Namen und die Zeile „Schreib ein Wort in den Chat“ (Spec 6.8). Unbekannte Art oder höhere `v`: auslassen.

`src/channel/widgets/` (freie Funktionen)
- `interface WidgetContext extends ChangeContext { isSuspended(): boolean; widgetSockets(): WebSocket[]; send(socket: WebSocket, message: unknown): void; testMode: boolean }`.
- `store.ts`: `widgetKindUsable(kind: string, testMode: boolean): boolean` (bekannt und `available`, oder bekannt und `testMode`); `listWidgets(ctx)`; `createWidget(ctx, input: { kind: string; name: string; settings?: unknown }, actor: ChangeActor, now: number)`; `updateWidget(ctx, id: number, patch: { name?: string; settings?: unknown; place?: unknown; expected_revision: unknown; expected_record_id: unknown }, actor, now)`; `deleteWidget(ctx, id: number, expected: { expected_revision: unknown; expected_record_id: unknown }, actor, now)`; `removeWidgetRows(ctx: Pick<ChangeContext, "sql" | "readKv" | "writeKv">, id: number, revision: number): void` hebt die Hochwassermarke und löscht die Zeilen aus `widget_live`, `widget_place` und `widget`. Ergebnis der drei Schreibwege je `{ ok: true; widget } | { ok: false; error: string; status: number; fields?; revision?; record_id? }`.
- `live.ts`: `showWidget(ctx, id: number, now: number): { ok: true } | { ok: false; error: string; status: number }`, `hideWidget(ctx, id: number): void`, `hideDueWidgets(ctx, now: number): number`, `nextWidgetDueAt(ctx): number | null`, `clearWidgetLive(ctx: Pick<ChangeContext, "sql">): void`, `sendWidgets(ctx, socket?: WebSocket): void`, `sendWidgetData(ctx, id: number, data: unknown): void`, `writeWidgetLiveData(ctx, id: number, data: unknown, now: number): void`, `readWidgetLive(ctx, id: number): { shown_at: number; hide_at: number; data: unknown } | null`.
- `kinds.ts`: `serverKind(kind: string): { start(settings: Record<string, unknown>): unknown; view(data: unknown, settings: Record<string, unknown>): unknown; notice(data: unknown): string | null }`. Für `hot_words` liefern in diesem Teil alle drei `null`. **`data` in `WidgetItem` und `widget_data` ist immer das Ergebnis von `view`, nie der Inhalt von `widget_live.data`.**
- `routes.ts`: `handleWidgetRoute(ctx, request: Request, path: string, actor: ChangeActor): Promise<Response | null>`.

Übrige Namen
- `src/widgets-api.ts`: `handleWidgetsApi(request, env, channel, channelId, channelPath, caller): Promise<Response | null>`, Signatur wie `handleChangesApi`.
- `overlay-caps.ts`: `supportsWidgets(socket)`, `overlayWidgetsOutdated(sql, owner): boolean` (ein Widget ist eingeblendet und der Besitzer kennt `widgets` nicht).
- Nachrichten: `{t:"widgets", scene, items: WidgetItem[]}` und `{t:"widget_data", id, data}`.
- Fehlercodes: `widget_not_found` (404), `widget_kind_unknown` (400), `widget_kind_unavailable` (409), `widget_kind_taken` (409), `widget_limit` (409), `revision_conflict` und `record_identity_conflict` (409), `invalid_expected_revision` (400), `validation_failed` (400), `channel_suspended` (409). `chat_capacity` und `chat_unavailable` kommen in Teil 2.
- Verlauf: Art `widget`, Schlüssel `record_id`. Stand eines Widgets (`ElementState.row`): die Spalten der Zeile, dazu `places` als nach `overlay` sortierte Liste aus `[overlay, x, y, sw]`. `widget_live` gehört nie dazu.
- Export: Schlüssel `widgets`, Einträge `{ kind, name, settings, places: [{ overlay, x, y, sw }] }`.

## Entscheidungen

| Nr. | Frage | Entscheidung |
|---|---|---|
| E1 | Wo wird `available` geprüft? | An einer Stelle, `widgetKindUsable`, für API, Import und Zurückholen. Umgangen nur mit `env.TEST_MODE === "1"` |
| E2 | Prüft `show` in diesem Teil den Chat? | Nein. `chat` ist für jede Art `not_needed`. Teil 2 ersetzt das |
| E3 | Reihenfolge der Widgets auf der Seite | nach `id`, keine Stapelfolge |
| E4 | Import ohne Schlüssel `widgets` | gilt als leere Liste: Der Import ersetzt immer alles (Spec 5.5) |
| E5 | Symbol in „Änderungen“ | ein vorhandener `IconName`, kein neues Symbol. Teil 3 darf es ersetzen |
| E6 | Platz beim Anlegen | `DEFAULT_WIDGET_PLACE` für `overlay = 'main'` |
| E7 | `single` und die Grenze 20 beim Zurückholen | wie die Grenze der Alerts: Was nicht passt, ist „nicht möglich“ mit `limit_reached`, und der Plan ist erst anwendbar, wenn die Auswahl passt. Einen Hinweis zum Chat-Platz gibt die Prüfansicht für Widgets nicht |

## Erlaubte Änderungen an vorhandenen Tests

Nur diese, in den Tasks 1, 3, 4, 5 und 7:

| Was | Wo (mit `grep` gefunden, Zeilen des Ausgangsstands) | Änderung |
|---|---|---|
| Endstand eines Migrationslaufs oder Starts | `changes-schema.test.ts` (115, 150, 197 und die Erwartung am Ende von „leaves version 16 complete …“), `channel.test.ts` (jedes `schemaVersion).toBe("17")`, rund 14 Stellen), `changes-fallback.test.ts` (175, 187: der neue Kanal steht dort schon auf 18 und startet ohne Migration) | `"17"` → `"18"`. Die Erwartung `"16"` nach der gescheiterten Migration 17 bleibt |
| Abgelehnte Version | `changes-fallback.test.ts` „rejects schema 18“, `channel.test.ts` „still rejects versions above the tolerated one“ | setzt 19 statt 18 und danach auf 18 statt 17 zurück; der Name des ersten Tests nennt 19 |
| „Läuft auf neuerem Schema“, von Hand gesetzt | `alert-replace.test.ts` (346, 351), `changes-apply.test.ts` (310, 314), `changes-media.test.ts` (674) | 18 → 19 und beim Zurücksetzen 17 → 18 |
| Schemavergleich gegen den festen Stand 17 | `changes-schema.test.ts`: „creates exactly the schema of prepareSchema17ForTest“, „starts on what the fallback state left behind …“ | Der Vergleich lässt die drei Widget-Tabellen aus; die Referenz bleibt auf 17, der gestartete oder migrierte Kanal endet auf 18. Die Aussagen zu Migration 17 (Indizes, ganz oder gar nicht) bleiben wörtlich |
| `state_version` frisch geschriebener Einträge | `changes-record.test.ts`, `changes-import.test.ts` | 17 → 18. Von Hand eingefügte alte Stände (`changes-list.test.ts`, `restore-fixtures.ts`) bleiben 17 |
| Beispielstände | `changes-upgrade.test.ts` | neue Datei `schema-18.json`: Kopie von `schema-17.json` mit `version` 18 und einem Stand der Art `widget`. Die erwartete Menge der Arten enthält `widget` ab Version 18; die Schleife über die Arten der aktuellen Version bekommt `widget` |
| Liste der Fähigkeiten | `tests/e2e/zuschnitt-abnahmen.spec.ts` (172), `scripts/test-overlay-voice-parts.mjs` (742) | `"widgets"` am Ende der erwarteten Liste |
| Inventur | `changes-coverage.test.ts`, `route-inventory.ts` | neue Routen, Quellen und Methoden eintragen |

**Zusätzlich für alle drei Teile freigegeben (Nutzer, 28.12.2026):** Schreibt ein vorhandener Test einen vollständigen Bestand fest (Tabellen, Arten, Fähigkeiten, Routen, Schemaversion und Ähnliches), darf er um die neuen Einträge der Widgets ergänzt werden. Keine Assertion entfällt oder wird gelockert, und jede solche Stelle steht im PR-Text.

Muss ein vorhandener Test aus einem anderen Grund geändert werden, gilt Halteregel 3.

## Tasks

### Task 1: Migration 18

**Dateien:** `schema.ts`, `test-hooks.ts`; Tests laut Tabelle, neu `widgets-schema.test.ts`.

- [ ] Rote Tests (T3, zweiter Satz): Ein Kanal mit leerer Datenbank startet über den echten Startweg, durchläuft alle Migrationen und endet auf 18 mit den drei Tabellen in genau der Form aus „Verträge“ (Spalten, Typen, `NOT NULL`, Vorgaben, Primärschlüssel). Ein Kanal, der mit `prepareSchema16ForTest` zurückgebaut wurde, endet nach `runMigrationsForTest` auf demselben Schema wie ein neuer. Schema 19 wird mit `invalid_schema_version` abgelehnt.
- [ ] Umsetzen: Eintrag 18 in `MIGRATIONS`, beide Konstanten 18. In `test-hooks.ts`: eine private `dropSchema18ForTest()` (die drei Tabellen, `DROP TABLE IF EXISTS`), die **jeder** Aufrufer von `dropSchema17ForTest` zusätzlich ruft; `prepareSchema17ForTest` tut auf Version 17 **und 18** nichts (heute nur auf 17; sonst scheiterte es auf jedem neuen Kanal an vorhandenen Tabellen) und sonst, was es heute tut.
- [ ] Vorhandene Tests nach der Tabelle anpassen. Commit: `✨ feat(widgets): Tabellen für Widgets anlegen`

### Task 2: Vokabular

**Dateien:** `src/shared/widgets.ts`; Test `widgets-vocabulary.test.ts`.

- [ ] Rote Tests: `widgetKindInfo("hot_words")` trägt die Werte aus „Produces“; unbekannte Art ergibt `null`; `validateWidgetPlace` nimmt die Grenzwerte an und lehnt fehlende Felder, Text und Werte außerhalb ab.
- [ ] Umsetzen. Commit: `✨ feat(widgets): Vokabular der Widget-Arten`

### Task 3: Ablage, Verlauf und die vier Routen dazu

**Dateien:** `widgets/context.ts`, `store.ts`, `routes.ts`, `src/widgets-api.ts`, `index.ts`, `admin.ts`, `shared/changes.ts` (`ChangeElementKind` um `widget`), `changes/state.ts`, `changes/list.ts`, `dashboard/changes/texts.ts`; Tests `widgets-store.test.ts`, `widgets-api.test.ts`, Inventur.

- [ ] `changes/state.ts`: Eintrag `widget` in `RECORD_KINDS` (Tabelle `widget`, Schlüssel `record_id`, Name `name`, JSON-Spalte `settings`); `readElementState` hängt `places` an, so wie es für Listen `members` anhängt. `changes/list.ts`: `widget` in `RECORDS`, `READABLE` und `JSON_COLUMNS`. `texts.ts`: Eintrag in `kindInfo`.
- [ ] Rote Tests (T1, erster Satz): Anlegen, Umbenennen, Einstellungen ändern, Verschieben und Löschen schreiben je genau einen Eintrag der Art `widget` mit dem Stand davor, in derselben Transaktion (`changeElement`); `changedFields` nennt `name`, `settings` oder `places`.
- [ ] Rote Tests: Name leer oder über 40 Zeichen, doppelter Name, unbekannte Art, zweite `single`-Art, Widget Nummer 21 ergeben die Codes aus „Produces“ und schreiben nichts. `revision` steigt je Änderung um eins.
- [ ] Rote Tests (T10, erster Teil): `PUT` und `DELETE` ohne oder mit falscher `expected_revision` oder `expected_record_id` ergeben die Codes aus „Identität“ und ändern nichts. Widget löschen, neues anlegen, das dieselbe `id` bekommt: `PUT` und `DELETE` mit den Werten des alten ergeben 409. Die Revision des neuen ist höher als jede des alten.
- [ ] Rote Tests (T8, E1): `GET`, `POST`, `PUT`, `DELETE` antworten für `owner`, `manager` und `admin`; ohne Rolle wie die Alert-Routen; schreibende verlangen gültigen Ursprung und JSON. `GET /widgets` liefert `WidgetView[]` unter `widgets`. Ohne `TEST_MODE` ergibt `POST /widgets` mit `hot_words` 409 `widget_kind_unavailable`.
- [ ] Inventur (T2): `POST`, `PUT`, `DELETE` als `logged` mit je einem Aufruf, `GET` als Lesen; `widgets-api.ts` und `routes.ts` werden gelesen, sodass eine weitere Route den Test rot macht.
- [ ] Umsetzen. Commit: `✨ feat(widgets): Widgets speichern und im Verlauf führen`

### Task 4: Zurückholen

**Dateien:** `changes/plan.ts`, `list.ts`, `upgrade.ts`, `steps.ts`, `target.ts`, `apply.ts`, `admin.ts` (`restoreContext`, `applyRestore`); Tests `widgets-restore.test.ts`, `changes-upgrade.test.ts`, Fixture `schema-18.json`.

Der Weg eines zurückgeholten Elements, damit nichts geraten werden muss: `planRestore` (`plan.ts`) gruppiert die gewählten Einträge, `TargetState` (`target.ts`) plant je Art und prüft in `finish()` Grenzen und Namen, daraus werden `RestoreStep` (`steps.ts`), die `applyPlan` (`apply.ts`) in einer Transaktion schreibt. Jeder gespeicherte Stand geht vorher durch `upgradeState` (`upgrade.ts`); ohne Fall in `hasForm` gilt er als `corrupt`.

- [ ] `plan.ts` und `list.ts`: `widget` in beide `RESTORABLE`. `upgrade.ts`: `widget` mit `settings` in `JSON_COLUMNS`; Fall `widget` in `hasForm` (Texte `record_id`, `kind`, `name`, `settings`, Zahlen `id`, `revision`, `places` als Liste aus `[Text, Zahl, Zahl, Zahl]`).
- [ ] `steps.ts`: `interface WidgetStep extends Step { kind: "widget"; op: "insert" | "update"; id: number; name: string; widget_kind: string; settings: string; places: Array<[string, number, number, number]> }` in `RestoreStep`; `widget` in `ORDER` nach `counter`.
- [ ] `target.ts`: `IdSpace` kennt die Tabelle `widget`. `TargetState` plant `selected(selection, "widget")` mit einer neuen `planWidget` nach dem Muster von `planAlert`, ohne dessen Reparatur: `goal(...)`; ein Grund statt eines Ziels wird mit `refuse` gemeldet; gleicher Stand heißt `op: null`; sonst prüfen und bei Verstoß ablehnen: Art unbekannt, Name außerhalb 1 bis 40, `validate(settings)` oder `validateWidgetPlace` schlägt fehl → `old_format`; `ctx.widgetKindUsable(kind)` falsch → `not_restorable`. Neue bekommen ihre `id` über `IdSpace.assign`.
- [ ] `target.ts`, `finish()`: die Widgets von heute lesen wie `today("alert", …)` (das lässt aus, was `selection.removed` entfernt), dann `limit(widgets, WIDGET_LIMIT − heute)`, **je `single`-Art ein weiterer `limit` über die geplanten Neuen dieser Art mit Raum `1 − heute vorhandene dieser Art`**, dann `name(widgets, heute, 40, …)`. Geschriebene werden zu `WidgetStep`. `RestoreContext` bekommt `widgetKindUsable(kind: string): boolean`.
- [ ] `apply.ts`: `TABLES` um `widget`; Fall `widget` im `switch` von `restoredElements` mit einer `writeWidget` (neu: `nextRestoredRevision`; vorhanden: `revision + 1`; Plätze ersetzen; `widget_live` bleibt); `freeNames` und `readBefore` behandeln `widget` wie `alert` und `list`, damit zwei Widgets Namen tauschen können. `RestoreEntryContext` bekommt `notifyWidgets(): void`, das `followUp` ruft, wenn ein Schritt ein Widget schrieb oder entfernte (ab Task 6 sendet es `widgets`).
- [ ] Rote Tests (T1, zweiter Satz): Ein gelöschtes Widget kommt mit Namen, Einstellungen und Platz zurück und trägt eine Revision über der Hochwassermarke; eine zurückgenommene Änderung stellt den alten Stand her; ist der Name inzwischen vergeben, bekommt es einen neuen (`name_taken`); ist die `single`-Art inzwischen belegt, ist es „nicht möglich“ mit `limit_reached` und der Plan nicht anwendbar. Ein Eintrag mit zerstörtem `settings` ergibt `corrupt`.
- [ ] Rote Tests (T10, zweiter Teil): Nach dem Zurückholen ergeben `PUT` und `DELETE` mit Revision und `record_id` von vor dem Löschen 409.
- [ ] Umsetzen. Braucht es eine weitere Datei unter `changes/`, anhalten (Halteregel 2). Commit: `✨ feat(widgets): Widgets zurückholen`

### Task 5: Ein- und Ausblenden

**Dateien:** `widgets/live.ts`, `routes.ts`, `src/widgets-api.ts`, `channel.ts` (`nextWake`, Alarm, Start), `eventsub.ts` (Sperr-Transaktion), `store.ts`; Tests `widgets-live.test.ts`, Inventur.

- [ ] Rote Tests (T6; T2, erste Hälfte): `showWidget` legt die Zeile mit `hide_at = now + hideAfterMs(settings)` und `data` aus `start` an und ersetzt eine vorhandene; `hideWidget` löscht sie und ist ohne Zeile wirkungslos. Beide schreiben keinen Eintrag im Verlauf. `nextWake()` setzt den Alarm auf `hide_at`; der Alarm blendet aus. Ein Start mit abgelaufenem `hide_at` löscht die Zeile, bevor irgendetwas gesendet wird.
- [ ] Rote Tests: Die Sperre des Kanals leert `widget_live` in der Transaktion aus der Ausgangslage; `showWidget` im gesperrten Kanal ergibt `channel_suspended`. `deleteWidget` löscht die Zeile in derselben Transaktion.
- [ ] Rote Tests (T5): Während ein Alert der Halter ist und während ein Topfi-Auftrag läuft, ändern Ein- und Ausblenden weder `status`, `phase`, `deadline_at` noch die Alarmzeit des Halters.
- [ ] Routen `POST /widgets/:id/show` und `/hide` mit Rollen wie in Task 3; Inventur mit Grund „Betrieb, keine Konfiguration“. `hide` antwortet immer 204.
- [ ] Umsetzen. `nextWidgetDueAt` ist ein weiterer Kandidat in `nextWake()`, kein eigener `setAlarm`. Commit: `✨ feat(widgets): Widgets ein- und ausblenden`

### Task 6: Protokoll

**Dateien:** `overlay-caps.ts`, `widgets/live.ts`, `channel.ts` (`hello`); Tests `overlay-caps.test.ts`, `widgets-protocol.test.ts`.

- [ ] Rote Tests (T3 erster Satz, T4): Nach `hello` mit `widgets` kommt genau eine Nachricht `widgets` mit allen eingeblendeten Widgets, auch mit leerer Liste; ohne die Fähigkeit keine. Zwei Sockets mit der Fähigkeit bekommen beide die Nachricht nach Ein- und Ausblenden, nach einer Änderung von Name, Einstellungen oder Platz eines eingeblendeten Widgets und nach dem Zurückholen, dazu `widget_data`. Eine Änderung an einem ausgeblendeten Widget sendet nichts.
- [ ] Rote Tests: `settings` in der Nachricht ist `display(settings)`, `data` ist `view(...)`: Ein von Hand in `widget_live.data` geschriebener Wert erscheint in keiner Nachricht und nicht in `GET /widgets`; `overlayWidgetsOutdated` ist nur wahr, wenn ein Widget eingeblendet ist und der Besitzer die Fähigkeit nicht hat. Der Besitz der Alert-Bühne ändert sich durch keine dieser Nachrichten.
- [ ] Umsetzen. Commit: `✨ feat(widgets): Widgets an das Overlay senden`

### Task 7: Overlay-Seite

**Dateien:** `shared/widget-render.ts`, `src/stage.ts`, `scripts/test-overlay-widgets.mjs`, `scripts/run-tests.mjs` (Gruppe `checks`); die zwei Stellen mit der Liste der Fähigkeiten laut Tabelle.

- [ ] Roter Prüfstand (T27): `widgets` zeichnet je Widget ein Element an dem Platz, den `scene.place` für einen Alert gleicher Werte ergäbe; `widget_data` ersetzt nur dessen Stand; eine zweite `widgets` ersetzt alles. Schließen mit `channel_suspended` und mit `link_rotated` leert die Schicht, ein gewöhnliches Schließen nicht. Ohne Verbindung verschwindet ein Widget, sobald die Uhr `hide_at` erreicht.
- [ ] Roter Prüfstand: Schichtfolge Topfi 0, Widgets 1, Alerts 2; `hello.caps` endet auf `widgets`; ein laufender Alert spielt unverändert, wenn währenddessen `widgets` eintrifft. `test-overlay-bundle.mjs` bleibt grün.
- [ ] Umsetzen. Die CSP der Seite bleibt Byte für Byte gleich. Commit: `✨ feat(widgets): Widget-Schicht im Overlay`

### Task 8: Export, Import und Rücknahme eines Imports

**Dateien:** `config-transfer.ts`, `config-import.ts`, `changes/import.ts`, `changes/removal.ts`, `changes/steps.ts`, `changes/apply.ts`; Tests `widgets-transfer.test.ts`, `widgets-import-restore.test.ts`.

Wie eine Rücknahme heute läuft: `importElements` schreibt für jede Art aus `REPLACED` erst die gelöschten Elemente mit ihrem Stand, dann die neuen nur mit ihrem Fingerabdruck. Beim Zurückholen mit `remove_imported` trennt `separateImported` (`removal.ts`) die vom Import angelegten Elemente der Arten aus `IMPORTED_KINDS`: unverändert (`there`), schon weg (`gone`) oder seither geändert (`changed`, bleibt und wird genannt). Aus `there` werden `RemoveStep`, die `removeImported` (`apply.ts`) zuerst ausführt; `TargetState` rechnet mit dem Zustand ohne sie.

- [ ] `config-transfer.ts`: `widgets` in `EXPORT_KEYS`. `buildExport` schreibt den Schlüssel nur, wenn es ein Widget gibt.
- [ ] `config-import.ts`, Prüfung vor der Transaktion: `widgets` fehlt → leere Liste; vorhanden und keine Liste → `array_required`. Je Eintrag: unbekannte Felder (`unknown_key`), Art unbekannt, `widgetKindUsable` falsch (`widget_kind_unavailable`), Name, `validate(settings)`, Plätze; über die Datei: doppelter Name, mehr als 20, zwei einer `single`-Art. Alles als `validation_failed` mit `fields`, nichts ist geändert. `ConfigTransferContext` bekommt dafür `testMode` und `notifyWidgets()`.
- [ ] `config-import.ts`, in `replace`: `widget` in die Abfrage der höchsten Revision aufnehmen; alle Zeilen der drei Tabellen löschen; die neuen mit `crypto.randomUUID()` und der gemeinsamen `revision` einfügen. Nach der Transaktion `notifyWidgets()`. `imported` in der Antwort nennt `widgets`.
- [ ] `changes/import.ts`: `widget` in `REPLACED`. `minimumImportBytes` bleibt, wie es ist: Es ist eine Untergrenze.
- [ ] `removal.ts`: `widget` in `IMPORTED_KINDS`. `steps.ts`: `widget` in `ImportedKind` und in `REMOVAL_ORDER`. `apply.ts`, `removeImported`: Für `widget` löscht `removeWidgetRows` statt des einfachen `DELETE`, damit Platz und Einblendung mitgehen.
- [ ] Rote Tests (T7): Export ohne Widgets hat keinen Schlüssel `widgets`. Export und Import mit einem Widget ergeben gleichen Namen, gleiche Art, Einstellungen und Platz, nie `widget_live`. Jeder Import ersetzt alle vorhandenen, auch ohne den Schlüssel, und blendet eingeblendete aus; offene Sockets bekommen `widgets`. Die Formfehler aus dem zweiten Schritt je einmal: nichts ist geändert. Ohne `TEST_MODE` scheitert ein Import mit `hot_words` an `widget_kind_unavailable`. Der Import steht mit gelöschten und neuen Widgets in einem Eintrag `import`.
- [ ] Rote Tests (T9): Import ersetzt Widget A durch Widget B derselben `single`-Art. Den Import zurücknehmen mit `remove_imported`: B ist weg, A ist da mit Namen, Einstellungen und Platz. Dasselbe, nachdem B umbenannt wurde: B bleibt und steht unter `kept` mit `changed`, A ist „nicht möglich“ mit `limit_reached`. War B eingeblendet, ist es nach der Rücknahme ausgeblendet.
- [ ] Rote Tests (T10, dritter Teil): Nach dem Import ergeben `PUT` und `DELETE` mit Revision und `record_id` eines Widgets von vorher 409, auch wenn die `id` dieselbe ist.
- [ ] Umsetzen. Commit: `✨ feat(widgets): Widgets exportieren, importieren und Import zurücknehmen`

### Task 9: Browser, Doku, Abschluss

**Dateien:** `tests/e2e/widgets-overlay.spec.ts` (Gruppe `c` in `e2e-groups.json`), `docs/designs/alertwerk-spec.md`, `AGENTS.md`.

- [ ] E2E: Widget über die API anlegen und einblenden, die Overlay-Seite zeigt die Fläche mit dem Namen; nach Neuladen der Seite wieder; nach `hide` nicht mehr.
- [ ] Doku: Hauptspec 3.1 (Tabellen, Schema 18 ohne Rückfallstand), 7.6 (`widgets`, `widget_data`, Fähigkeit), 9 (Routen); `AGENTS.md`, Landkarte (`src/channel/widgets/`, `src/shared/widgets.ts`, `widget-render.ts`, `src/widgets-api.ts`). Commit: `📝 docs(widgets): Fundament beschreiben`
- [ ] Prüfbefehle, einmal Codex-Review, `git push -u origin feat/widgets-1-fundament`, `gh pr create`.

## Review Focus

1. Ein Hook für ein altes Schema lässt die Widget-Tabellen stehen, und die Migration scheitert an „table widget already exists“ (Task 1, zweiter Fall).
2. `hide_at` bekommt einen eigenen `setAlarm` und überschreibt die Frist eines Halters (Task 5, T5).
3. Eine veraltete Seite trifft ein Ersatz-Widget mit derselben `id` (Task 3, 4 und 8, T10).
4. Die Rücknahme eines Imports lässt das importierte Widget stehen oder dessen Platz und Einblendung zurück (Task 8, T9).
5. Ein Weg legt ohne `TEST_MODE` ein Widget an: Import oder Zurückholen (Task 4, Task 8).

## PR und Abnahme

- Branch `feat/widgets-1-fundament`, abgezweigt von `docs/widgets-hot-words`, Basis des PRs `main`. Titel: `✨ feat(widgets): Fundament für Widgets im Overlay`. Im Text: `Teil von #265`, kein `Closes`; dazu der Satz, dass dieser PR den Entwurf und die drei Pläne nach `main` bringt, und der Hinweis aus „Kein Rückfallstand“.
- **Mensch:** PR mergen (Squash). Ein eigenes Release ist nicht nötig; mit dem nächsten Release gilt Schema 18, danach geht es bei Fehlern nach vorn. Vor dem Merge von Teil 2 setzt eine betreute Claude-Sitzung auf Zuruf dessen Branch neu auf `main` auf und stellt die Basis des PRs um; die Basis umzustellen allein reicht nach einem Squash nicht.
- Abgenommen, wenn alle Prüfbefehle grün sind und im Dashboard nichts anders aussieht.

## Abdeckung

Spec 5.1: Task 1, 3. 5.2: Task 2, 7. 5.3: Task 6, 7. 5.4: Task 5. 5.5: Task 3, 4, 8. 5.7: Task 3, 5. Spec 10 (kein Rückfallstand): Task 1, 9. T1: Task 3, 4. T2: Task 3, 5. T3: Task 1, 6. T4: Task 6. T5: Task 5. T6: Task 5. T7: Task 8. T8: Task 3. T9: Task 8. T10: Task 3, 4, 8. T27: Task 7. Spec 5.6 und `chat`: Teil 2. Spec 5.8: Teil 3.
