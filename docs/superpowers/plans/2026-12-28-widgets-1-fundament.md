# Widgets, Teil 1: Fundament auf Server und Overlay: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Alertwerk kann Widgets speichern, platzieren, ein- und ausblenden und im vorhandenen Overlay zeigen, mit Verlauf, Export und Import. Außerhalb von Tests lässt sich noch keines anlegen, im Dashboard ist nichts zu sehen.

**Spec:** [docs/designs/widgets-und-hot-words.md](../../designs/widgets-und-hot-words.md), freigegeben; hier vor allem Abschnitt 5. „T3“ meint Testfall 3 aus Spec 9. Vorgänger: [Teil 0](2026-12-28-widgets-0-rueckfallstand.md). **Global Constraints und Halteregeln stehen in Teil 0 und gelten hier unverändert.** Nachfolger: [Teil 2](2026-12-28-widgets-2-hot-words.md).

Der Plan enthält bewusst keinen Code. Maßgeblich ist der Name, nicht die Zeile.

## Ausgangslage

| Bereich | Stand | Zu tun |
|---|---|---|
| Schema | 17, Duldung 18, `clearWidgetLiveOnFallback` läuft bei jedem Start | Migration 18; **den Aufruf im Konstruktor entfernen**, sonst löscht jeder Start die eingeblendeten Widgets |
| `KNOWN_OVERLAY_CAPS` (`overlay-caps.ts`) | `trim`, `after_voice`, `voice_parts` | `widgets` |
| Overlay-Seite (`src/stage.ts`) | Topfi `z-index` 0, `#root` 1; unbekanntes `t` wird übergangen; bei `link_rotated` und `channel_suspended` kein Reconnect | dritte Schicht, zwei Nachrichten, Aufräumen |
| Funktionen fürs Overlay-Skript | in sich geschlossen, per `toString()` kopiert (`voice-parts-run.ts`) | Zeichenfunktion ebenso |
| Platz eines Alerts | `scene.place = {scene, x, y, sw}`, gerechnet in `src/stage.ts` | dieselbe Rechnung für Widgets, nicht neu erfinden |
| Verlauf | Arten in `ChangeElementKind`; `readElementState` liest je Art eine Tabelle; Zurückholen über `target.ts`, `steps.ts`, `apply.ts` | Art `widget`, Vorbild ist `counter` |
| Routen eines Kanals | Rollenprüfung im Worker (`handleChannelApi`), eigene Datei für den Verlauf (`src/changes-api.ts`) | `src/widgets-api.ts` nach demselben Muster |
| Inventur (`changes-coverage.test.ts`) | liest Routen aus `index.ts`, `changes-api.ts`, `admin.ts` | neue Quellen aufnehmen |
| Import (`config-import.ts`) | ersetzt alles, lehnt unbekannte Schlüssel ab | Schlüssel `widgets` |

## Dateien

Neu: `src/shared/widgets.ts`, `src/shared/widget-render.ts`, `src/widgets-api.ts`, unter `src/channel/widgets/`: `context.ts`, `store.ts`, `kinds.ts`, `live.ts`, `routes.ts`; Tests `tests/worker/widgets-*.test.ts`, `scripts/test-overlay-widgets.mjs`, `tests/e2e/widgets-overlay.spec.ts`.
Geändert: `src/channel/schema.ts`, `src/channel.ts`, `src/channel/admin.ts` (nur Weiterreichen), `src/channel/overlay-caps.ts`, `src/channel/eventsub.ts` (nur Sperre), `src/stage.ts`, `src/index.ts`, `src/shared/changes.ts`, `src/channel/changes/` (Art `widget`), `src/channel/config-import.ts`, `config-transfer.ts`, `src/dashboard/changes/texts.ts` (ein Eintrag), `scripts/run-tests.mjs`, `scripts/e2e-groups.json`.
**Nicht ändern:** `src/directory.ts`, `src/channel/ingest.ts`, `evaluation.ts`, alles übrige unter `src/dashboard/`.

## Verträge

**Consumes (aus Teil 0):** die drei Tabellen in genau der dort genannten Form, `prepareSchema18ForTest()`, `clearWidgetLiveOnFallback` (wird hier aus dem Konstruktor genommen, die Datei bleibt für den Rückfalltest).

**Produces:**

`src/shared/widgets.ts`
- `type WidgetKind = "hot_words"`, `WIDGET_LIMIT = 20`, `WIDGET_NAME_MAX = 40`, `DEFAULT_WIDGET_PLACE: WidgetPlace`.
- `interface WidgetPlace { x: number; y: number; sw: number }`, Bereiche wie `frame` in `compose.ts` (`x`, `y` von -50 bis 150, `sw` von 1 bis 150); `validateWidgetPlace(raw: unknown): WidgetPlace | null`.
- `interface WidgetKindInfo { kind: WidgetKind; label: string; single: boolean; v: number; needsChat: boolean; available: boolean; size: { w: number; h: number }; safetyMs: number; sample: unknown; defaults(): Record<string, unknown>; validate(raw: unknown): { ok: true; settings: Record<string, unknown> } | { ok: false; fields: Array<{ field: string; code: string }> }; display(settings: Record<string, unknown>): Record<string, unknown>; hideAfterMs(settings: Record<string, unknown>): number }`.
- `widgetKindInfo(kind: string): WidgetKindInfo | null`. Für `hot_words` in diesem Teil: `single: true`, `needsChat: true`, `available: false`, `safetyMs` sechs Stunden, `defaults()` und `validate` nehmen nur ein leeres Objekt an, `sample` ist `null`, `hideAfterMs` liefert `safetyMs`.
- `interface WidgetItem { id: number; kind: string; v: number; name: string; place: WidgetPlace; hide_at: number; settings: Record<string, unknown>; data: unknown }`.
- `type WidgetChatState = "not_needed" | "unauthorized" | "local" | "ok" | "pending" | "no_slot" | "error"`.
- `interface WidgetView { id: number; kind: string; name: string; settings: Record<string, unknown>; place: WidgetPlace; revision: number; live: { shown_at: number; hide_at: number; notice: string | null } | null; chat: WidgetChatState; overlay_outdated: boolean }`.

`src/shared/widget-render.ts` (in sich geschlossen, keine Importe zur Laufzeit)
- `renderWidgets(layer: HTMLElement, scene: { w: number; h: number }, items: WidgetItem[], now: number): void` ersetzt den ganzen Inhalt der Schicht; `renderWidgetData(layer: HTMLElement, id: number, data: unknown): void` ersetzt den Stand eines Widgets; `clearWidgets(layer: HTMLElement): void`.
- Hot Words zeichnet in diesem Teil nur Fläche, Namen und die Zeile „Schreib ein Wort in den Chat“ (Spec 6.8). Unbekannte Art oder höhere `v`: auslassen.

`src/channel/widgets/` (freie Funktionen)
- `interface WidgetContext extends ChangeContext { isSuspended(): boolean; widgetSockets(): WebSocket[]; send(socket: WebSocket, message: unknown): void; testMode: boolean }`.
- `store.ts`: `listWidgets(ctx)`, `createWidget(ctx, input: { kind: string; name: string; settings?: unknown }, actor: ChangeActor, now: number)`, `updateWidget(ctx, id: number, patch: { name?: string; settings?: unknown; place?: unknown; expected_revision: number }, actor, now)`, `deleteWidget(ctx, id: number, actor, now)`. Ergebnis je `{ ok: true; widget } | { ok: false; error: string; status: number; fields? }`.
- `live.ts`: `showWidget(ctx, id: number, now: number): { ok: true } | { ok: false; error: string; status: number }`, `hideWidget(ctx, id: number): void`, `hideDueWidgets(ctx, now: number): number`, `nextWidgetDueAt(ctx): number | null`, `clearWidgetLive(ctx): void`, `sendWidgets(ctx, socket?: WebSocket): void`, `sendWidgetData(ctx, id: number, data: unknown): void`, `writeWidgetLiveData(ctx, id: number, data: unknown, now: number): void`, `readWidgetLive(ctx, id: number): { shown_at: number; hide_at: number; data: unknown } | null`.
- `kinds.ts`: `serverKind(kind: string): { start(settings: Record<string, unknown>): unknown; view(data: unknown, settings: Record<string, unknown>): unknown; notice(data: unknown): string | null }`. Für `hot_words` liefern in diesem Teil alle drei `null`. **`data` in `WidgetItem` und `widget_data` ist immer das Ergebnis von `view`, nie der Inhalt von `widget_live.data`.**
- `routes.ts`: `handleWidgetRoute(ctx, request: Request, path: string, actor: ChangeActor): Promise<Response | null>`.

Übrige Namen
- `src/widgets-api.ts`: `handleWidgetsApi(request, env, channel, channelId, channelPath, caller): Promise<Response | null>`, Signatur wie `handleChangesApi`.
- `overlay-caps.ts`: `supportsWidgets(socket)`, `overlayWidgetsOutdated(sql, owner): boolean` (ein Widget ist eingeblendet und der Besitzer kennt `widgets` nicht).
- Nachrichten: `{t:"widgets", scene, items: WidgetItem[]}` und `{t:"widget_data", id, data}`.
- Fehlercodes: `widget_not_found` (404), `widget_kind_unknown` (400), `widget_kind_unavailable` (409), `widget_kind_taken` (409), `widget_limit` (409), `conflict` (409), `validation_failed` (400), `channel_suspended` (409). `chat_capacity` und `chat_unavailable` kommen in Teil 2.
- Verlauf: Art `widget`, Schlüssel `record_id`. Export: Schlüssel `widgets`, Einträge `{ kind, name, settings, place }`.

## Entscheidungen

| Nr. | Frage | Entscheidung |
|---|---|---|
| E1 | Wo wird `available` umgangen? | Nur wenn `env.TEST_MODE === "1"`. In jeder anderen Umgebung antwortet `POST /widgets` für `hot_words` mit `widget_kind_unavailable` |
| E2 | Prüft `show` in diesem Teil den Chat? | Nein. `chat` ist für jede Art `not_needed`. Teil 2 ersetzt das |
| E3 | Reihenfolge der Widgets auf der Seite | nach `id`, keine Stapelfolge |
| E4 | Stand eines Widgets im Verlauf | eine Zeile aus `widget` (ohne `id`, `revision`, `updated_at`) plus `places` als sortierte Liste; `widget_live` gehört nie dazu |
| E5 | Symbol in „Änderungen“ | ein vorhandener `IconName`, kein neues Symbol. Teil 3 darf es ersetzen |
| E6 | Platz beim Anlegen | `DEFAULT_WIDGET_PLACE` für `overlay = 'main'` |

## Tasks

### Task 1: Migration 18

**Dateien:** `schema.ts`, `channel.ts`, `test-hooks.ts`; Tests `changes-schema.test.ts`, `widgets-fallback.test.ts`.

- [ ] Rote Tests (T3, zweiter Satz): Ein Kanal mit leerer Datenbank durchläuft alle Migrationen und endet auf 18 mit den drei Tabellen in genau der Form aus Teil 0. Ein Kanal auf Schema 17 mit Regeln und Alerts behält alles. Ein Kanal auf Schema 18 mit einer Zeile in `widget_live` behält sie beim Start.
- [ ] Umsetzen: `SCHEMA_VERSION` und Duldung 18, Aufruf von `clearWidgetLiveOnFallback` aus dem Konstruktor nehmen. Der Rückfalltest ruft die Funktion direkt. Commit: `✨ feat(widgets): Tabellen für Widgets anlegen`

### Task 2: Vokabular

**Dateien:** `src/shared/widgets.ts`; Test `widgets-vocabulary.test.ts`.

- [ ] Rote Tests: `widgetKindInfo("hot_words")` trägt die Werte aus „Produces“; unbekannte Art ergibt `null`; `validateWidgetPlace` nimmt die Grenzwerte an und lehnt fehlende Felder, Text und Werte außerhalb ab.
- [ ] Umsetzen. Commit: `✨ feat(widgets): Vokabular der Widget-Arten`

### Task 3: Ablage mit Verlauf

**Dateien:** `widgets/context.ts`, `store.ts`, `shared/changes.ts`, `changes/state.ts`, `changes/list.ts`, `dashboard/changes/texts.ts`; Tests `widgets-store.test.ts`.

- [ ] Rote Tests (T1, erster Satz): Anlegen, Umbenennen, Einstellungen ändern, Verschieben und Löschen schreiben je genau einen Eintrag der Art `widget` mit dem Stand davor; `changedFields` nennt `name`, `settings` oder `places`.
- [ ] Rote Tests: Name leer oder über 40 Zeichen, doppelter Name, unbekannte Art, zweite `single`-Art, Widget Nummer 21, falsche `expected_revision` ergeben die Codes aus „Produces“ und schreiben nichts. `revision` steigt je Änderung um eins.
- [ ] Umsetzen mit `changeElement` in derselben Transaktion. Commit: `✨ feat(widgets): Widgets speichern und im Verlauf führen`

### Task 4: Zurückholen

**Dateien:** `changes/plan.ts`, `list.ts`, `target.ts`, `steps.ts`, `apply.ts`, bei Bedarf `upgrade.ts`; Test `widgets-restore.test.ts`.

- [ ] Rote Tests (T1, zweiter Satz): Ein gelöschtes Widget kommt mit Namen, Einstellungen und Platz zurück; eine zurückgenommene Änderung stellt den alten Stand her; ist der Name inzwischen vergeben, bekommt es einen neuen wie ein Zähler; ist die `single`-Art inzwischen belegt, ist der Schritt „nicht möglich“.
- [ ] Umsetzen nach dem Vorbild `counter`. Braucht es mehr als die genannten Dateien, anhalten (Halteregel 2). Commit: `✨ feat(widgets): Widgets zurückholen`

### Task 5: Ein- und Ausblenden

**Dateien:** `widgets/live.ts`, `channel.ts` (`nextWake`, Alarm, Start), `eventsub.ts` (Sperr-Transaktion), `store.ts`; Test `widgets-live.test.ts`.

- [ ] Rote Tests (T6, erster Satz; T2, erste Hälfte): `showWidget` legt die Zeile mit `hide_at = now + hideAfterMs(settings)` und `data` aus `start` an und ersetzt eine vorhandene; `hideWidget` löscht sie und ist ohne Zeile wirkungslos. Beide schreiben keinen Eintrag im Verlauf. `nextWake()` setzt den Alarm auf `hide_at`; der Alarm blendet aus. Ein Start mit abgelaufenem `hide_at` löscht die Zeile, bevor irgendetwas gesendet wird.
- [ ] Rote Tests: Die Sperre des Kanals leert `widget_live` in ihrer Transaktion; `showWidget` im gesperrten Kanal ergibt `channel_suspended`. `deleteWidget` löscht die Zeile in derselben Transaktion.
- [ ] Rote Tests (T5): Während ein Alert der Halter ist und während ein Topfi-Auftrag läuft, ändern Ein- und Ausblenden weder `status`, `phase`, `deadline_at` noch die Alarmzeit des Halters.
- [ ] Umsetzen. `nextWidgetDueAt` ist ein weiterer Kandidat in `nextWake()`, kein eigener `setAlarm`. Commit: `✨ feat(widgets): Widgets ein- und ausblenden`

### Task 6: Protokoll

**Dateien:** `overlay-caps.ts`, `widgets/live.ts`, `channel.ts` (`hello`); Tests `overlay-caps.test.ts`, `widgets-protocol.test.ts`.

- [ ] Rote Tests (T3 erster Satz, T4): Nach `hello` mit `widgets` kommt genau eine Nachricht `widgets` mit allen eingeblendeten Widgets, auch mit leerer Liste; ohne die Fähigkeit keine. Zwei Sockets mit der Fähigkeit bekommen beide die Nachricht nach Ein- und Ausblenden, nach einer Änderung von Name, Einstellungen oder Platz eines eingeblendeten Widgets, und `widget_data`. Eine Änderung an einem ausgeblendeten Widget sendet nichts.
- [ ] Rote Tests: `settings` in der Nachricht ist `display(settings)`, `data` ist `view(...)`: Ein von Hand in `widget_live.data` geschriebener Wert erscheint in keiner Nachricht und nicht in `GET /widgets`; `overlayWidgetsOutdated` ist nur wahr, wenn ein Widget eingeblendet ist und der Besitzer die Fähigkeit nicht hat. Der Besitz der Alert-Bühne ändert sich durch keine dieser Nachrichten.
- [ ] Umsetzen. Commit: `✨ feat(widgets): Widgets an das Overlay senden`

### Task 7: Overlay-Seite

**Dateien:** `shared/widget-render.ts`, `src/stage.ts`, `scripts/test-overlay-widgets.mjs`, `scripts/run-tests.mjs` (Gruppe `checks`).

- [ ] Roter Prüfstand (T25): `widgets` zeichnet je Widget ein Element an dem Platz, den `scene.place` für einen Alert gleicher Werte ergäbe; `widget_data` ersetzt nur dessen Stand; eine zweite `widgets` ersetzt alles. Schließen mit `channel_suspended` und mit `link_rotated` leert die Schicht, ein gewöhnliches Schließen nicht. Ohne Verbindung verschwindet ein Widget, sobald die Uhr `hide_at` erreicht.
- [ ] Roter Prüfstand: Schichtfolge Topfi 0, Widgets 1, Alerts 2; `hello.caps` enthält `widgets`; ein laufender Alert spielt unverändert, wenn währenddessen `widgets` eintrifft. `test-overlay-bundle.mjs` bleibt grün.
- [ ] Umsetzen. Die CSP der Seite bleibt Byte für Byte gleich. Commit: `✨ feat(widgets): Widget-Schicht im Overlay`

### Task 8: API, Rollen, Inventur

**Dateien:** `src/widgets-api.ts`, `widgets/routes.ts`, `admin.ts`, `index.ts`; Tests `widgets-api.test.ts`, `changes-coverage.test.ts`, `route-inventory.ts`.

- [ ] Rote Tests (T8): Die sechs Routen aus Spec 5.7 antworten für `owner`, `manager` und `admin`; ohne Rolle wie die Alert-Routen. Schreibende Routen verlangen gültigen Ursprung und JSON wie die übrigen. `GET /widgets` liefert `WidgetView[]` unter `widgets`.
- [ ] Rote Tests (E1): Ohne `TEST_MODE` ergibt `POST /widgets` mit `hot_words` 409 `widget_kind_unavailable`.
- [ ] Inventur (T2, zweite Hälfte): `POST`, `PUT`, `DELETE` als `logged` mit je einem Aufruf, `show` und `hide` mit Grund „Betrieb, keine Konfiguration“, `GET` als Lesen; die neuen Quelldateien werden gelesen, sodass eine siebte Route den Test rot macht.
- [ ] Umsetzen. Commit: `✨ feat(widgets): API für Widgets`

### Task 9: Export und Import

**Dateien:** `config-transfer.ts`, `config-import.ts`, `changes/import.ts`; Test `widgets-transfer.test.ts`.

- [ ] Rote Tests (T7): Export ohne Widgets hat keinen Schlüssel `widgets`. Export und Import mit einem Widget ergeben gleichen Namen, gleiche Art, Einstellungen und Platz, nie `widget_live`. Import mit `widgets` ersetzt alle vorhandenen und blendet eingeblendete aus; Import ohne den Schlüssel lässt sie stehen. Zwei Widgets einer `single`-Art, unbekannte Art oder ungültige Einstellungen: `validation_failed`, nichts ist geändert. Der Import steht mit seinen Widgets in einem Eintrag `import`.
- [ ] Umsetzen. Commit: `✨ feat(widgets): Widgets exportieren und importieren`

### Task 10: Browser, Doku, Abschluss

**Dateien:** `tests/e2e/widgets-overlay.spec.ts` (Gruppe `c` in `e2e-groups.json`), `docs/designs/alertwerk-spec.md`, `AGENTS.md`.

- [ ] E2E: Widget über die API anlegen und einblenden, die Overlay-Seite zeigt die Fläche mit dem Namen; nach Neuladen der Seite wieder; nach `hide` nicht mehr.
- [ ] Doku: Hauptspec 3.1 (Tabellen), 7.6 (`widgets`, `widget_data`, Fähigkeit), 9 (Routen); `AGENTS.md`, Landkarte (`src/channel/widgets/`, `src/shared/widgets.ts`, `widget-render.ts`, `src/widgets-api.ts`). Commit: `📝 docs(widgets): Fundament beschreiben`
- [ ] Prüfbefehle, Zweitmeinung, PR.

## Review Focus

1. Der Aufruf aus Teil 0 bleibt im Konstruktor und löscht eingeblendete Widgets bei jedem Start (Task 1, dritter Fall).
2. `hide_at` bekommt einen eigenen `setAlarm` und überschreibt die Frist eines Halters (Task 5, T5).
3. Eine Änderung schreibt zwei Einträge oder einen außerhalb der Transaktion (Task 3, erster Test; Task 8, Inventur).
4. `widgets` geht nur an den Besitzer oder auch an Seiten ohne Fähigkeit (Task 6).
5. Die Seite behält die Rangliste nach `channel_suspended` (Task 7).

## PR und Abnahme

- Branch `feat/widgets-1-fundament`, Basis `feat/widgets-0-rueckfallstand` (gestapelt). Titel: `✨ feat(widgets): Fundament für Widgets im Overlay`. Im Text: `Teil von #265`, kein `Closes`.
- **Mensch:** erst mergen, wenn Teil 0 veröffentlicht ist; vorher die Basis des PRs auf `main` umstellen. Ein eigenes Release ist nicht nötig.
- Rückweg: der Stand aus Teil 0.

## Abdeckung

Spec 5.1: Task 1, 3. 5.2: Task 2, 7. 5.3: Task 6, 7. 5.4: Task 5. 5.5: Task 3, 4, 8, 9. 5.7: Task 8. T1: Task 3, 4. T2: Task 5, 8. T3: Task 1, 6. T4: Task 6. T5: Task 5. T6: Task 5. T7: Task 9. T8: Task 8. T25: Task 7. Spec 5.6 und `chat`: Teil 2. Spec 5.8: Teil 3.
