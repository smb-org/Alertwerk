# Widgets, Teil 2: Hot Words auf Server und Overlay: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Hot Words zählt im Chat, lässt sich mit `!hotwords` bedienen und zeigt die Rangliste im Overlay. Danach ist es über die API nutzbar; das Dashboard folgt in Teil 3.

**Spec:** [docs/designs/widgets-und-hot-words.md](../../designs/widgets-und-hot-words.md), freigegeben; hier Abschnitt 5.6 und 6. „T14“ meint Testfall 14 aus Spec 9. Vorgänger: [Teil 1](2026-12-28-widgets-1-fundament.md). **Global Constraints und Halteregeln stehen in Teil 1 und gelten hier unverändert.** Nachfolger: [Teil 3](2026-12-28-widgets-3-dashboard.md).

Der Plan enthält bewusst keinen Code. Maßgeblich ist der Name, nicht die Zeile.

**Nach dem Bau von Teil 1 angepasst (28.12.2026):** Abschnitt „Anschluss an Teil 1“ und E10 bis E12. Wo eine ältere Stelle dieses Plans davon abweicht, gelten sie.

## Ausgangslage

| Bereich | Stand | Zu tun |
|---|---|---|
| `ingest` (`src/channel/ingest.ts`) | prüft `seen_id` unter der bloßen `message_id`; danach endet Chat ohne aktivierte Regel mit `silent` (`!this.hasEnabledChatRule()`), erst dann läuft `rememberChatDelivery`. Die Transaktion der Regelauswertung prüft `seen_id` erneut und trägt die `message_id` ein | Abgriff unmittelbar vor der Zeile mit `hasEnabledChatRule` (Spec 6.2); sonst nichts in der Datei |
| `chatSpamGuard`, `trackChatMessage`, `consumeChatActionCapacity`, `rememberChatDelivery` | gehören den Regeln | **nicht aufrufen, nicht ändern** |
| `eventSubTypes()` (`eventsub.ts`) | nur Regeln. Migration 12 erreicht sie auf drei Wegen: zweimal direkt in `runMigrations` und über `applySubscriptionCoverageChange` → `requiredSubscriptionCoverageTypes` | Widgets ergänzen, ohne vor Schema 18 die Tabelle `widget` zu lesen |
| `ruleNeeds`, `followRuleNeeds` (`changes/chat-activation.ts`) | leiten Bedarf, Abgleich und Revision aus `eventSubTypes()` ab. Import (`applyImport`) und Zurückholen (`followUp` in `changes/apply.ts`) rufen `invalidateRuleCache()` und `followRuleNeeds` schon | dort nichts ändern; nur die Widget-Routen rufen neu |
| `invalidateRuleCache()` (`base.ts`) | verwirft den Regel-Cache | verwirft auch den Widget-Merker |
| Stand des Abgleichs | `getEventSubSyncStatus()` liest `kv.eventsub_sync_status` (`status` aus `unknown`, `ok`, `partial`, `failed`, `retrying`, `skipped_local`, `reauthorize`; dazu `failedTypes`, `pendingTypes`). Ein geplanter Versuch steht in `kv.eventsub_reconcile_retry` (sonst `"null"`). Aktive Abos: `getEventSubState().enabledTypesById` | lesen; ein Feld ergänzen (Task 5) |
| `seen_id` | `message_id`, `seen_at`, `arrival_seq` mit Vorgabe 0; der Alarm löscht nach `SEEN_ID_TTL_MS` (eine Stunde) | Commands unter eigenem Schlüssel `w:<message_id>` |
| `getChatBadgeRoles`, `getEventActor` (`src/events.ts`), `startsWithChatCommand`, `hasUrlOrDomain`, `matchesBlockTerms` (`src/text-policy.ts`) | vorhanden | verwenden, nicht nachbauen |
| `failNextIngestAfterEventForTest()` (`test-hooks.ts`) | lässt die Transaktion der Regelauswertung einmal scheitern | für den Abbruch zwischen beiden Transaktionen (Task 7) |
| `showWidget` | prüft keinen Chat, `data` ist `null` | Chat-Prüfung, Runde |
| `hot_words` im Vokabular | `available: false`, leere Einstellungen | Einstellungen, `available: true` |

## Dateien

Neu: `src/shared/hot-words.ts`, unter `src/channel/widgets/`: `hot-words-round.ts`, `chat-tap.ts`, `chat-state.ts`; Tests `tests/worker/hot-words-*.test.ts`, `widgets-chat-*.test.ts`.
Geändert: `src/shared/widgets.ts`, `widget-render.ts`, `widgets/kinds.ts`, `live.ts`, `store.ts`, `routes.ts`, `src/widgets-api.ts`, `ingest.ts` (nur die Stelle aus der Ausgangslage), `eventsub.ts` (`eventSubTypes()`, Feld `chatSlotMissing`), `base.ts` (Merker), `channel.ts` (ein Laufzeitobjekt, Aufruf beim Start), `index.ts` (Feld `chatSlotMissing`, eine Testroute), `admin.ts` (`widgetContext()`, `handleWidgets()`), `widgets/context.ts`, `test-hooks.ts`, `scripts/test-overlay-widgets.mjs`.
**Nicht ändern:** `src/directory.ts`, `src/channel/evaluation.ts`, `src/rules.ts`, `runMigrations`, `config-import.ts`, `changes/apply.ts`, `src/dashboard/`, die CSP in `src/stage.ts`.

## Verträge

**Consumes (aus Teil 1):** `WidgetKindInfo` mit `hideAfterMs`, `widgetKindInfo`, `widgetKindUsable`, `WidgetChatState`, `WidgetView`, `WidgetContext`, `serverKind` mit `start`, `view` und `notice`, `showWidget`, `hideWidget`, `readWidgetLive`, `writeWidgetLiveData`, `sendWidgetData`, `sendWidgets`, `createWidget`, `deleteWidget`, `handleWidgetRoute`, `handleWidgetsApi`, `renderWidgets`, `renderWidgetData`.

**Anschluss an Teil 1.** Das Fundament liest `widget_live.data` und sendet sofort; die laufende Runde liegt aber bis zu `saveMs` nur im Speicher. Deshalb:

- `WidgetContext` bekommt `runtime: WidgetRuntime` und `blockTerms(): string[]`; `widgetContext()` in `admin.ts` reicht beides durch.
- Die Runde im Speicher gehört zu genau einer Einblendung. `WidgetRuntime` trägt dafür `owner: { widget_id: number; record_id: string; shown_at: number } | null`. Eine Funktion in `live.ts` vergleicht `owner` mit der Zeile in der Datenbank. Passt er nicht oder fehlt die Zeile, verwirft sie Runde und Zeitgeber. **Jeder** Zugriff geht zuerst durch sie: Abgriff, Zeitgeber, Senden, `GET /widgets`. So müssen `hideDueWidgets`, `clearWidgetLive`, `removeWidgetRows`, Import und Zurückholen vom Speicher nichts wissen.
- `sendWidgets`, `sendWidgetData`, `shownWidgets` und `notice` in `store.ts` nehmen den Stand aus dem Speicher, wenn er zur Zeile gehört, sonst `widget_live.data`.
- `serverKind(kind).view(data, settings, blockTerms: readonly string[])` bekommt die Sperrbegriffe als dritten Parameter.
- `writeWidgetLiveData` bekommt `shown_at` und schreibt nur in genau diese Einblendung.
- `showWidget` und `hideWidget` werden geteilt: je eine Funktion, die nur schreibt, und die vorhandene, die schreibt und danach sendet. Der Command schreibt beides (Einblendung und `w:<message_id>`) in einer Transaktion und sendet erst nach ihr.

**Produces:**

`src/shared/hot-words.ts` (rein, auch im Browser nutzbar)
- `interface HotWordsSettings { entries: number; min_persons: number; operators: "mods" | "broadcaster"; auto_hide_min: number | null; extra_fillers: string[]; ignored_logins: string[] }`, Vorgaben und Bereiche aus Spec 6.1; `ignored_logins` ist mit genau `["fossabot"]` vorbelegt. Listen werden klein geschrieben, gekürzt und entdoppelt gespeichert.
- `HOT_WORDS_FILLERS: readonly string[]`, `HOT_WORDS_LIMITS = { persons: 3000, wordsPerPerson: 10, words: 500, wordLength: 25, candidates: 10 }`, `HOT_WORDS_TIMING = { sendMs: 1000, saveMs: 5000, toggleLockMs: 3000 }`.
- `pickHotWord(message: { text: string; fragments: unknown[] }, fillers: ReadonlySet<string>): { key: string; label: string; emote_id: string | null } | null`. Schlüssel eines Emotes: `e:` plus ID.
- `parseHotWordsCommand(text: string): "toggle" | "stop" | null`.
- `interface HotWordsData { persons: number; rows: Array<{ label: string; emote_id: string | null; n: number }> }`, `HOT_WORDS_SAMPLE: HotWordsData`.
- Im Vokabular: `display` liefert `{ entries, min_persons }`; `hideAfterMs` ist `auto_hide_min` in Millisekunden, sonst `safetyMs`.

`src/channel/widgets/hot-words-round.ts`
- `interface HotWordsRound { v: 1; persons: Record<string, string[]>; words: Record<string, { n: number; label: string; emote_id: string | null; first_at: number }>; capped: boolean }`.
- `startRound(): HotWordsRound`, `countWord(round, userId: string, pick, now: number): boolean` (wahr, wenn gezählt), `roundView(round, settings: HotWordsSettings, blockTerms: string[]): HotWordsData`, `parseRound(raw: unknown): HotWordsRound | null`.

`src/channel/widgets/chat-tap.ts`
- `interface WidgetRuntime { round: HotWordsRound | null; loaded: boolean; unsavedSince: number | null; lastSentAt: number; lastSent: string; lastToggleAt: number; timer: ReturnType<typeof setTimeout> | null; timing: { sendMs: number; saveMs: number; toggleLockMs: number } }`, `createWidgetRuntime(timing = HOT_WORDS_TIMING): WidgetRuntime`. Das `ChannelObject` hält genau eines.
- `interface ChatTapContext extends WidgetContext { runtime: WidgetRuntime; channelId(): string | null; isBlocked(actor: EventActor): boolean; blockTerms(): string[]; chatState(): WidgetChatState }`.
- `tapChat(ctx, event: Record<string, unknown>, messageId: string, now: number): void`, `flushWidgets(ctx, now: number): void` (sendet und schreibt, was aussteht; der Zeitgeber ruft sie), `stopWidgetTimer(runtime): void`.
- Die 3-Sekunden-Sperre folgt Spec 6.7: nach dem Einblenden aus `shown_at`, nach dem Ausblenden aus `lastToggleAt`.
- `COMMAND_SEEN_PREFIX = "w:"`. Zeilen mit diesem Präfix liest und schreibt nur `chat-tap.ts`.

Übrige Namen
- `base.ts`: Feld `widgetChatWanted: boolean | null` neben `chatRulesCache`; `invalidateRuleCache()` setzt es auf `null`. `widgetsWantChat(): boolean` (`eventsub.ts` oder `base.ts`): **liefert falsch, ohne `widget` zu lesen und ohne sich das zu merken, solange `kv.schema_version` unter 18 liegt**; sonst wahr, wenn ein Widget einer Art mit `needsChat` existiert, gemerkt im Feld.
- `eventsub.ts`: `eventSubTypes()` nimmt `channel.chat.message` zusätzlich auf, wenn `widgetsWantChat()` wahr ist. Sonst bleibt die Funktion Zeichen für Zeichen gleich.
- `chat-state.ts`: `interface ChatStateContext { sql: SqlStorage; readKv(key: string): string | null; isActivated(): boolean; syncStatus(): Record<string, unknown>; enabledTypes(): string[] }`, `widgetChatState(ctx, kind: string): WidgetChatState`, `chatAllowsShow(state: WidgetChatState): boolean` (wahr für `not_needed`, `local`, `ok`).
- Feld `chatSlotMissing: true` im Stand des Abgleichs, siehe Task 5.
- Fehlercodes: `chat_capacity` (409, `POST /widgets`), `chat_unavailable` (409, `show`).
- `WidgetView.live.notice` ist `"capped"`, sobald eine Mengengrenze erreicht ist.
- `test-hooks.ts`: `tapChatForTest(event: unknown, messageId: string): void`, `setWidgetTimingForTest(timing): void`; dazu eine Testroute im Worker für den Abgriff, die es nur mit `TEST_MODE` gibt.

## Entscheidungen

| Nr. | Frage | Entscheidung |
|---|---|---|
| E1 | Wer sendet nach und schreibt den Zwischenstand? | **Allein der Zeitgeber im Speicher.** Die erste ungesicherte Zählung stellt ihn; er sendet den Rest nach `sendMs` und schreibt spätestens `saveMs` nach der ersten ungesicherten Zählung. Der Abgriff schreibt den Stand nie selbst. Belegt: Ein anstehender `setTimeout` verhindert Ruhezustand und Entfernen des Objekts (Spec 6.5). Kein Alarm dafür |
| E2 | Ungeprüft: CPU im deployten Worker | Mit den Grenzen aus `HOT_WORDS_LIMITS` bauen, nichts messen. Prüfung durch einen Menschen: Abnahme, Punkt 4 |
| E3 | Was verlässt den Server? | Nur `roundView`. `widget_live.data` mit den Twitch-IDs geht nie in `widgets`, `widget_data`, `GET /widgets`, Export oder Verlauf |
| E4 | Wann lädt das Objekt die Runde? | Beim ersten Gebrauch nach dem Start (Abgriff, `hello`, Alarm, API), nach dem Löschen abgelaufener Zeilen. Ein unlesbarer Stand gilt als leere Runde |
| E5 | Reihenfolge im Abgriff | Command zuerst. Dann nur in laufender Runde: Ausschlüsse ohne SQL, Wort wählen, Sperrbegriff, schon gezählt, Grenzen, zuletzt `isBlocked` |
| E6 | Sperrbegriff in der Anzeige | `roundView` lässt Wörter aus, die jetzt einen Sperrbegriff treffen, auch wenn sie schon gezählt sind |
| E7 | Wer liefert Sperrbegriffe und Füllwörter? | Sperrbegriffe je Aufruf aus `kv.block_terms`; Füllwörter aus Vorgabe plus `extra_fillers`, je Runde einmal zusammengestellt und bei geänderten Einstellungen neu |
| E8 | Wie erkennt der Abgriff doppelt Zugestelltes? | Commands über `w:<message_id>` in `seen_id`, geschrieben in der Transaktion des Umschaltens (`seen_at = now`, `arrival_seq` 0). Zählungen brauchen nichts: Je Person und Wort gilt einmal |
| E10 | Einstellungen während der Einblendung ändern | Anzeige, Füllwörter, Bediener und ausgenommene Konten gelten sofort. `auto_hide_min` gilt ab dem nächsten Einblenden: `hide_at` einer laufenden Einblendung ändert sich nicht. Teil 3 sagt das am Feld |
| E11 | Seite aus Teil 1 ohne Rangliste | Keine zweite Fähigkeit. Teil 1 und 2 kommen in **einem** Release heraus, eine solche Seite gibt es dann nicht |
| E12 | Runde nach dem Ausblenden im Speicher | Nach `hide` und Command sofort verworfen. Nach Ablauf, Sperre, Löschen, Import und Zurückholen spätestens beim nächsten Zugriff oder Auslösen des Zeitgebers, ohne zu schreiben oder zu senden |
| E9 | Eine Regel auf `!hotwords` | Nichts eigens bauen. Der eigene Schlüssel lässt den Regelweg unberührt; ein Test belegt es |

## Erlaubte Änderungen an vorhandenen Tests

- Die Tests aus Teil 1 zu `widget_kind_unavailable` ohne `TEST_MODE` (API, Import) und zu `not_restorable` beim Zurückholen werden in Task 10 durch „gelingt ohne `TEST_MODE`“ ersetzt.
- Tests aus Teil 1, die ein Hot-Words-Widget mit leeren Einstellungen anlegen, bekommen die Vorgaben aus `defaults()`; Tests, die `chat: not_needed` erwarten, den Zustand nach der Tabelle in Spec 5.6.
- Inventur: die Testroute und die neuen Methoden.
- Sonst keine. `T13` verlangt gerade, dass die Chat-Tests der Regeln unverändert grün bleiben.

## Tasks

### Task 1: Wort wählen

**Dateien:** `src/shared/hot-words.ts`; Test `hot-words-pick.test.ts`.

- [ ] Rote Tests als Tabelle (T14), erwartet ist je `key` und `label` oder `null`: „Ja!!“ → `ja`/„Ja“; „2“ → `2`; „Größe“ → `größe`; „geht's“ und „e-sport“ bleiben ganz; nur ein Emoji → das Emoji; Emote-Fragment vorn → `e:<id>` mit dem Emote-Namen als `label`; Antwort mit `mention` vorn, dann „nein“ → `nein`; Link vorn, dann „toll“ → `toll`; „ich der und“ → `null`; Text beginnt mit `!`, `/` oder `.` → `null`; Wort mit 26 Zeichen, dann „ok“ → `ok`; elf Füllwörter, dann „ja“ → `null`; `cheermote` und `gif` werden übersprungen.
- [ ] Rote Tests: `HOT_WORDS_FILLERS` enthält weder „ja“, „nein“, „yes“, „no“, „vielleicht“ noch Ziffern oder einzelne Buchstaben. `parseHotWordsCommand`: `!hotwords`, `!HotWords` und mit Leerraum → `toggle`; `!hotwords stop` → `stop`; `!hotwords 1 2 3`, `!hotwords weg x`, `!hotwordsx`, `hotwords` → `null`.
- [ ] Umsetzen. Commit: `✨ feat(widgets): Wortwahl für Hot Words`

### Task 2: Einstellungen

**Dateien:** `src/shared/hot-words.ts`, `widgets.ts`; Test `hot-words-settings.test.ts`.

- [ ] Rote Tests (T16, erster Satz): Die Vorgabe hat `entries` 5, `min_persons` 2, `operators` `mods`, `auto_hide_min` `null`, `extra_fillers` leer, `ignored_logins` genau `["fossabot"]`. Grenzwerte aus Spec 6.1 werden angenommen, Werte daneben mit Feldname abgelehnt; 101 Füllwörter und 51 Logins ebenso; unbekannte Felder werden abgelehnt. `hideAfterMs` für 10 Minuten und für `null`.
- [ ] Umsetzen; `available` bleibt bis Task 10 falsch. Commit: `✨ feat(widgets): Einstellungen für Hot Words`

### Task 3: Runde

**Dateien:** `widgets/hot-words-round.ts`; Test `hot-words-round.test.ts`.

- [ ] Rote Tests (T15): Eine Person mit „Ja“, „ja!“, „JA“ ergibt Zähler 1 und `label` „Ja“. Zwei Personen: Das Wort steht in `rows`; mit `min_persons` 3 nicht. Bei gleicher Anzahl steht das früher gezählte Wort oben. `rows` hat höchstens `entries` Zeilen, `persons` zählt alle Personen der Runde.
- [ ] Rote Tests (T22): Person 3 001, das elfte Wort einer Person und Wort 501 zählen nicht; bekannte Wörter zählen bei erreichter Wortgrenze weiter; `capped` wird wahr.
- [ ] Rote Tests: `parseRound` nimmt den eigenen Stand an und lehnt fremde Formen ab; `roundView` lässt ein Wort aus, das einen Sperrbegriff trifft (E6); das Ergebnis enthält keine Twitch-ID (E3).
- [ ] Umsetzen. Commit: `✨ feat(widgets): Runde für Hot Words`

### Task 4: Chat-Bedarf

**Dateien:** `base.ts`, `eventsub.ts`, `store.ts`, `routes.ts`, `src/widgets-api.ts`; Test `widgets-chat-need.test.ts`.

- [ ] Rote Tests (T3, zweiter Satz, erneut): Ein Kanal mit leerer Datenbank startet über den echten Startweg und endet auf 18; das deckt Migration 12 auf allen drei Wegen. Auf einem mit `prepareSchema16ForTest` zurückgebauten Kanal (keine Tabelle `widget`) wirft `eventSubTypes()` nicht und enthält keinen Chat; nach `runMigrationsForTest` und dem Anlegen eines Widgets enthält sie ihn.
- [ ] Rote Tests (T11): Widget ohne Chat-Regel: `eventSubTypes()` enthält `channel.chat.message`, `chatRuleState().enabled` ist wahr, die Revision ist gestiegen, der Abgleich ist angestoßen (`eventsub_reconcile_retry` gesetzt). Letzte Chat-Regel gelöscht: bleibt. Widget gelöscht ohne Chat-Regel: Typ weg, Revision gestiegen. Dasselbe nach Import und nach Zurückholen, ohne dass `config-import.ts` oder `changes/apply.ts` geändert sind.
- [ ] Rote Tests (T12, erster Satz): Zwei andere Kanäle halten die Plätze: `POST /widgets` ergibt 409 `chat_capacity`, keine Zeile, kein Eintrag im Verlauf. Braucht der Kanal den Chat schon für eine Regel, gelingt das Anlegen.
- [ ] Umsetzen: Die Routen, die anlegen und löschen, merken sich vorher `ruleNeeds`, rufen danach `invalidateRuleCache()` und `followRuleNeeds`. Der Worker fragt vor `POST` für eine Art mit `needsChat` `chatSlotState`, wenn `chatRuleState().enabled` falsch ist, und lehnt bei `full` ab. Commit: `✨ feat(widgets): Chat-Bedarf von Widgets anmelden`

### Task 5: Zustand `chat` und Einblenden

**Dateien:** `widgets/chat-state.ts`, `live.ts`, `routes.ts`, `eventsub.ts`, `index.ts`; Test `widgets-chat-state.test.ts`.

- [ ] `chatSlotMissing: true` schreiben, wo heute `channel.chat.message` wegen des Platzes als gescheitert gilt, vier Stellen: in `eventsub.ts` (a) `scheduleEventSubReconcile`, wenn der Grund `chat_capacity` ist, in beiden Ständen, die sie schreibt, und (b) der Stand nach dem Abgleich mit `failedTypes`, wenn `chatCapacityMissing` gilt oder `syncReconciledChatSlot` falsch lieferte; in `index.ts` (c) und (d) die zwei Stellen, die `failedTypes` um den Chat ergänzen, weil `chatSlotSynced` falsch ist (Rückkehr von der Autorisierung, `POST /subscriptions/reconcile`). Kein anderer Stand trägt das Feld.
- [ ] Rote Tests als Tabelle über `widgetChatState`, je Zeile ein Stand, der mit `setEventSubSyncStatus` und `kv` hergestellt ist, erster zutreffender Fall gilt: Art ohne `needsChat` → `not_needed`; nicht aktiviert oder `status: reauthorize` → `unauthorized`, auch wenn sonst alles stimmt; `skipped_local` → `local`; Chat in `enabledTypesById` → `ok`; `eventsub_reconcile_retry` trägt einen Versuch → `pending`; kein Versuch und `chatSlotMissing` → `no_slot`; kein Versuch, `failed` ohne das Feld → `error`; kein Versuch, `partial` mit `pendingTypes` → `error`; `unknown` → `error`.
- [ ] Rote Tests (T12, Rest), nach dem Muster der vorhandenen Abgleichstests: Import im dritten Kanal legt das Widget an, erst `pending`, nach dem letzten Versuch `no_slot`; `show` ergibt 409 `chat_unavailable`. Gibt **danach** ein anderer Kanal seinen Platz frei, bleibt `no_slot`, ohne dass der Kanal etwas tut; nach `POST /subscriptions/reconcile` ist es `ok` und `show` gelingt. Bei `local` gelingt `show`. `hide` gelingt in jedem Zustand.
- [ ] Umsetzen: `showWidget` prüft `chatAllowsShow`; `GET /widgets` liefert den Zustand. Commit: `✨ feat(widgets): Chat-Zustand eines Widgets`

### Task 6: Abgriff und Zählen

**Dateien:** `widgets/chat-tap.ts`, `ingest.ts`, `channel.ts`, `kinds.ts`, `live.ts`, `test-hooks.ts`; Test `widgets-chat-tap.test.ts`.

- [ ] Rote Tests (T13): Ohne Widget sind für einen Kanal mit und einen ohne Chat-Regel Rückgabewert von `ingest`, `chatSeenIds` und alle Tabellen nach 20 Nachrichten gleich wie vor diesem Teil.
- [ ] Rote Tests (T18, zweiter Satz): Mit Widget und Chat-Regel sind `chatChatterAt`, `chatRecent`, `chatSilentCount`, `chatActionAt` und `chatSeenIds` nach 20 Nachrichten gleich wie ohne Widget; die Regel feuert wie zuvor, in und außerhalb einer Runde.
- [ ] Rote Tests (T16, Rest): In laufender Runde zählen nicht: das Konto des Streamers, ein Login aus `ignored_logins`, eine blockierte Person, eine Nachricht mit fremdem `source_broadcaster_user_id`. Eine Nachricht mit eigenem oder leerem `source_broadcaster_user_id` zählt. Eine zweimal zugestellte Nachricht zählt einmal.
- [ ] Rote Tests (T19, erster Satz): Außerhalb einer Runde schreiben 100 Nachrichten keine Zeile und lesen keine Blockliste. Ein Fehler im Abgriff lässt `ingest` unverändert weiterlaufen. Testnachrichten (`isTest`) erreichen den Abgriff nicht.
- [ ] Umsetzen: `showWidget` beginnt mit `startRound()`. Commit: `✨ feat(widgets): Chat für Hot Words mitlesen`

### Task 7: Command

**Dateien:** `widgets/chat-tap.ts`; Test `hot-words-command.test.ts`.

- [ ] Rote Tests (T17): `!hotwords` vom Zuschauer: nichts. Vom Mod bei `operators: broadcaster`: nichts. Vom Mod bei `mods` und vom Streamer: eingeblendet mit leerer Runde. Zweites nach 1 s: nichts; nach 4 s: ausgeblendet. `!hotwords stop` blendet immer aus, auch 1 s nach dem Einblenden. `!hotwords 1 2 3`: nichts. Aus einem fremden Kanal im geteilten Chat: nichts.
- [ ] Rote Tests (T18, erster Satz, E9), über den echten `ingest`: Der Command wirkt ohne Chat-Regel. Mit einer Regel, die auf `!hotwords` passt, schaltet das Widget um **und** die Regel legt ihr Ereignis an, je genau einmal; `seen_id` enthält danach die bloße `message_id` und `w:<message_id>`.
- [ ] Rote Tests (T20, dritter Satz), über den echten `ingest`: (a) Dieselbe Nachricht erneut zustellen: Zustand unverändert, kein zweites Ereignis. (b) Objekt neu erzeugen, dann erneut zustellen: ebenso; für `toggle` in beide Richtungen und für `stop`. (c) Ohne Chat-Regel, nach einem Neustart: Zustand unverändert. (d) Abbruch dazwischen: `failNextIngestAfterEventForTest()`, zustellen (das Widget schaltet um, die Regelauswertung scheitert), erneut zustellen: Das Widget schaltet **nicht** noch einmal um, die Regel legt ihr Ereignis genau einmal an. Abgelehnte Commands schreiben nichts in `seen_id`.
- [ ] Roter Test: Scheitert die Transaktion des Umschaltens, ist nichts geändert und keine Nachricht hinausgegangen.
- [ ] Rote Tests: Bei einem Zustand `chat`, der das Einblenden sperrt, blendet der Command nicht ein, aber aus. `hide_at` folgt `auto_hide_min`. Der Alarm, der `seen_id` aufräumt, entfernt auch `w:`-Zeilen nach einer Stunde.
- [ ] Umsetzen. Commit: `✨ feat(widgets): Hot Words im Chat bedienen`

### Task 8: Zwischenstand, Drosselung, Löschen

**Dateien:** `widgets/chat-tap.ts`, `live.ts`, `channel.ts`, `test-hooks.ts`; Test `hot-words-live.test.ts`. Die Tests verkürzen die Zeiten mit `setWidgetTimingForTest`, statt Sekunden zu warten.

- [ ] Rote Tests (T19, zweiter Satz): Eine Runde von zwölf `saveMs`-Fünfteln Dauerchat (im Verhältnis von 12 s zu 5 s) schreibt höchstens drei Zwischenstände. Ohne Änderung schreibt niemand.
- [ ] Rote Tests (T23): 50 Zählungen innerhalb von `sendMs` ergeben höchstens zwei `widget_data`; eine Zählung unterhalb der Anzeige keine. **Ohne jede weitere Nachricht** kommt der Rest spätestens nach `sendMs` an, und `widget_live.data`, per SQL gelesen, enthält die letzte Zählung spätestens `saveMs` nach der ersten ungesicherten. Danach das Objekt neu erzeugen: Das erste `hello` liefert die letzte Zählung.
- [ ] Rote Tests (T20, erster und zweiter Satz): Objekt mitten in der Runde neu erzeugen: Eine Person aus dem Stand zählt für ihr Wort nicht erneut. Mit abgelaufenem `hide_at` ist die Zeile weg und nichts geladen.
- [ ] Rote Tests (T21), mit einer Chat-Regel, die auf dieselben Nachrichten passt: Nach `hide`, nach Ablauf, nach Sperre und nach dem Löschen des Widgets ist `widget_live` leer, und keine `w:`-Zeile enthält eine Test-ID oder ein Testwort. Das Ereignis, das die Regel zu derselben Nachricht abgelegt hat, steht unverändert in `event`. Auch nach Ablauf von `saveMs` schreibt und sendet niemand mehr etwas (E12); danach hält das Laufzeitobjekt weder Runde noch Zeitgeber.
- [ ] Rote Tests (Anschluss an Teil 1): Zählt jemand und meldet sich vor `saveMs` eine zweite Seite mit `hello`, wird das Widget umbenannt oder ändert sich die Größe der Szene, trägt die Nachricht den neuesten Stand. Ein Import ersetzt das laufende Widget durch ein anderes mit derselben `id`, das sofort eingeblendet wird: Nach `saveMs` steht dort keine Person der alten Runde. Dasselbe nach Ausblenden und sofortigem Einblenden desselben Widgets.
- [ ] Rote Tests (E3): `widgets`, `widget_data` und `GET /widgets` enthalten keine Test-ID; `live.notice` ist `capped` nach erreichter Grenze.
- [ ] Umsetzen. Commit: `✨ feat(widgets): Zwischenstand und Drosselung für Hot Words`

### Task 9: Rangliste im Overlay

**Dateien:** `shared/widget-render.ts`, `shared/hot-words.ts`, `scripts/test-overlay-widgets.mjs`.

- [ ] Roter Prüfstand: `HOT_WORDS_SAMPLE` ergibt fünf Zeilen mit Rang, Wort, Balken und Anzahl; der erste Balken ist voll, die übrigen im Verhältnis; oben stehen der Name und „<n> dabei“. Leere `rows`: die Hinweiszeile. Ein Emote ist ein Bild von `static-cdn.jtvnw.net/emoticons/v2/<id>/static/dark/2.0`; eine ID mit anderem Zeichen als Buchstabe, Ziffer oder `_` wird als Text gezeichnet; schlägt das Laden fehl, steht der Name da. Text wird nie als HTML eingesetzt.
- [ ] Umsetzen nach Spec 6.8. Die Funktion bleibt in sich geschlossen. Commit: `✨ feat(widgets): Rangliste für Hot Words zeichnen`

### Task 10: Freischalten, Browser, Doku, Abschluss

**Dateien:** `shared/widgets.ts`, `index.ts`, `tests/e2e/widgets-overlay.spec.ts`, `docs/designs/alertwerk-spec.md`.

- [ ] `available: true`; die Tests aus Teil 1 laut „Erlaubte Änderungen“ ersetzen. Die Testroute steht in der Inventur.
- [ ] E2E: Widget anlegen, auf `chat: local` warten (der E2E-Worker hat keine öffentliche Adresse; steht der Kanal dort nicht auf `skipped_local`, anhalten und melden, die Prüfung in `show` wird nicht gelockert), einblenden, drei Testpersonen schreiben „ja“, zwei „nein“: Die Overlay-Seite zeigt beide Zeilen mit 3 und 2. Nach `!hotwords stop` vom Streamer ist die Seite leer.
- [ ] Doku: Hauptspec 2.3 Nr. 11 (Ergänzung aus Spec 6.4), 5.3 (Abgriff vor dem Verwerfen, eigener Schlüssel in `seen_id`), 9.1 (Bedarf durch Widgets, `chatSlotMissing`), 11.3 (Kosten aus Spec 8). Commit: `📝 docs(widgets): Hot Words beschreiben`
- [ ] Prüfbefehle, einmal Codex-Review, `git push -u origin feat/widgets-2-hot-words`, `gh pr create`.

## Review Focus

1. Der Abgriff verändert Regeln: Er ruft `chatSpamGuard`, zählt in deren Statistik oder schreibt die bloße `message_id` in `seen_id` (Task 6, T13 und T18; Task 7).
2. Twitch-IDs verlassen den Server über `widgets`, `GET /widgets` oder den Export (Task 8, E3).
3. Nach dem Ausblenden schreibt der Zeitgeber den Stand noch einmal und die Runde liegt wieder in der Tabelle (Task 8, T21).
4. `eventSubTypes()` liest `widget`, bevor die Tabelle existiert, auf einem der drei Wege von Migration 12 (Task 4, erster Test).
5. `no_slot` kippt auf `error`, sobald ein anderer Kanal seinen Platz freigibt, weil der Zustand das Verzeichnis fragt (Task 5).

## PR und Abnahme

- Branch `feat/widgets-2-hot-words`, abgezweigt von `feat/widgets-1-fundament`, Basis des PRs `feat/widgets-1-fundament` (gestapelt). Titel: `✨ feat(widgets): Hot Words zählen und im Overlay zeigen`. Im Text: `Teil von #265`, `Teil von #266`, kein `Closes`.
- **Mensch, in dieser Reihenfolge:**
  1. Teil 1 mergen. Dann setzt eine betreute Claude-Sitzung auf Zuruf diesen Branch neu auf `main` auf und stellt die Basis des PRs um (nach einem Squash reicht das Umstellen allein nicht). Diesen PR mergen, dann erst **ein** Release für Teil 1 und 2 zusammen (E11), nicht während eines Streams.
  2. Test in OBS: im angemeldeten Dashboard in der Browser-Konsole per `POST /api/c/<id>/widgets` ein Hot-Words-Widget mit `min_persons: 1` anlegen, OBS-Quelle neu laden, im Chat `!hotwords`.
  3. Zeitgeber: Zwei Konten schreiben dasselbe neue Wort innerhalb einer Sekunde, **danach schreibt niemand**. Die Zeile muss ohne weitere Nachricht binnen zwei Sekunden die 2 zeigen. Erscheint die 2 erst mit der nächsten Nachricht oder gar nicht, ist der Zeitgeber defekt: Teil 3 nicht mergen.
  4. In `wrangler tail` auf `exceededCpu` achten (E2). Zum Schluss `!hotwords stop`.
  5. Erst danach Teil 3 mergen.
- Rückweg: keiner zurück hinter Schema 18 (Teil 1). Fehler werden nach vorn behoben; bis dahin lässt sich das Widget über die API löschen.

## Abdeckung

Spec 5.6: Task 4, 5. 6.1: Task 2. 6.2: Task 6. 6.3: Task 1, 6. 6.4: Task 3, 8. 6.5: Task 8. 6.6: Task 9. 6.7: Task 7. 6.8: Task 9. Spec 8: Task 6, 8. T3 (leere Datenbank): Task 4. T11: Task 4. T12: Task 4, 5. T13: Task 6. T14: Task 1. T15: Task 3. T16: Task 2, 6. T17: Task 7. T18: Task 6, 7. T19: Task 6, 8. T20: Task 7, 8. T21: Task 8. T22: Task 3. T23: Task 8.
