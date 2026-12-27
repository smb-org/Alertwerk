# Widgets, Teil 2: Hot Words auf Server und Overlay: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Hot Words zählt im Chat, lässt sich mit `!hotwords` bedienen und zeigt die Rangliste im Overlay. Danach ist es über die API nutzbar; das Dashboard folgt in Teil 3.

**Spec:** [docs/designs/widgets-und-hot-words.md](../../designs/widgets-und-hot-words.md), freigegeben; hier Abschnitt 5.6 und 6. „T12“ meint Testfall 12 aus Spec 9. Vorgänger: [Teil 1](2026-12-28-widgets-1-fundament.md). **Global Constraints und Halteregeln stehen in [Teil 0](2026-12-28-widgets-0-rueckfallstand.md) und gelten hier unverändert.** Nachfolger: [Teil 3](2026-12-28-widgets-3-dashboard.md).

Der Plan enthält bewusst keinen Code. Maßgeblich ist der Name, nicht die Zeile.

## Ausgangslage

| Bereich | Stand | Zu tun |
|---|---|---|
| `ingest` (`src/channel/ingest.ts`) | Chat ohne aktivierte Regel endet mit `silent`, bevor `rememberChatDelivery` läuft | Abgriff davor (Spec 6.2) |
| `chatSpamGuard`, `trackChatMessage`, `consumeChatActionCapacity` | gehören den Regeln | **nicht aufrufen, nicht ändern** |
| `eventSubTypes()` (`eventsub.ts`) | nur Regeln; Migration 12 ruft sie auf | Regel-Teil abtrennen, Widgets ergänzen |
| `followRuleNeeds`, `ruleNeeds` (`changes/chat-activation.ts`) | stoßen Abgleich und Revision an | nach jeder Widget-Änderung rufen |
| Abgleich | gibt nach fünf Versuchen auf (`EVENTSUB_RECONCILE_DELAYS`), Stand `failed` mit `failedTypes`; lokal `skipped_local` | nur lesen |
| `seen_id` | `message_id`, `seen_at`; `ingest` prüft sie für jeden Typ | angenommene Commands eintragen |
| `getChatBadgeRoles`, `getEventActor` (`src/events.ts`), `startsWithChatCommand`, `hasUrlOrDomain`, `matchesBlockTerms` (`src/text-policy.ts`) | vorhanden | verwenden, nicht nachbauen |
| `showWidget` | prüft keinen Chat, `data` ist `null` | Chat-Prüfung, Runde |
| `hot_words` im Vokabular | `available: false`, leere Einstellungen | Einstellungen, `available: true` |

## Dateien

Neu: `src/shared/hot-words.ts`, unter `src/channel/widgets/`: `hot-words-round.ts`, `chat-tap.ts`, `chat-state.ts`; Tests `tests/worker/hot-words-*.test.ts`, `widgets-chat-*.test.ts`.
Geändert: `src/shared/widgets.ts`, `widget-render.ts`, `widgets/kinds.ts`, `live.ts`, `store.ts`, `routes.ts`, `src/widgets-api.ts`, `ingest.ts` (nur die Stelle aus Spec 6.2), `eventsub.ts`, `channel.ts` (Migration 12, ein Laufzeitobjekt), `config-import.ts` und `changes/apply.ts` (nur der Aufruf von `followRuleNeeds`), `test-hooks.ts`, `index.ts` (eine Testroute), `scripts/test-overlay-widgets.mjs`.
**Nicht ändern:** `src/directory.ts`, `src/channel/evaluation.ts`, `src/rules.ts`, `src/dashboard/`, die CSP in `src/stage.ts`.

## Verträge

**Consumes (aus Teil 1):** `WidgetKindInfo` mit `hideAfterMs`, `widgetKindInfo`, `WidgetChatState`, `WidgetView`, `WidgetContext`, `serverKind` mit `start`, `view` und `notice`, `showWidget`, `hideWidget`, `readWidgetLive`, `writeWidgetLiveData`, `sendWidgetData`, `sendWidgets`, `createWidget`, `deleteWidget`, `handleWidgetsApi`, `renderWidgets`, `renderWidgetData`.

**Produces:**

`src/shared/hot-words.ts` (rein, auch im Browser nutzbar)
- `interface HotWordsSettings { entries: number; min_persons: number; operators: "mods" | "broadcaster"; auto_hide_min: number | null; extra_fillers: string[]; ignored_logins: string[] }`, Vorgaben und Bereiche aus Spec 6.1; `ignored_logins` ist mit genau `["fossabot"]` vorbelegt. Listen werden klein geschrieben, gekürzt und entdoppelt gespeichert.
- `HOT_WORDS_FILLERS: readonly string[]`, `HOT_WORDS_LIMITS = { persons: 3000, wordsPerPerson: 10, words: 500, wordLength: 25, candidates: 10 }`.
- `pickHotWord(message: { text: string; fragments: unknown[] }, fillers: ReadonlySet<string>): { key: string; label: string; emote_id: string | null } | null`. Schlüssel eines Emotes: `e:` plus ID.
- `parseHotWordsCommand(text: string): "toggle" | "stop" | null`.
- `interface HotWordsData { persons: number; rows: Array<{ label: string; emote_id: string | null; n: number }> }`, `HOT_WORDS_SAMPLE: HotWordsData`.
- Im Vokabular: `display` liefert `{ entries, min_persons }`; `hideAfterMs` ist `auto_hide_min` in Millisekunden, sonst `safetyMs`.

`src/channel/widgets/hot-words-round.ts`
- `interface HotWordsRound { v: 1; persons: Record<string, string[]>; words: Record<string, { n: number; label: string; emote_id: string | null; first_at: number }>; capped: boolean }`.
- `startRound(): HotWordsRound`, `countWord(round, userId: string, pick, now: number): boolean` (wahr, wenn gezählt), `roundView(round, settings: HotWordsSettings, blockTerms: string[]): HotWordsData`, `parseRound(raw: unknown): HotWordsRound | null`.

`src/channel/widgets/chat-tap.ts`
- `interface WidgetRuntime { wantsChat?: boolean; round: HotWordsRound | null; loaded: boolean; unsavedSince: number | null; lastSentAt: number; lastSent: string; lastToggleAt: number; timer: ReturnType<typeof setTimeout> | null }`, `createWidgetRuntime(): WidgetRuntime`. Das `ChannelObject` hält genau eines.
- `interface ChatTapContext extends WidgetContext { runtime: WidgetRuntime; channelId(): string | null; isBlocked(actor: EventActor): boolean; blockTerms(): string[] }`.
- `widgetsWantChat(ctx): boolean`, `forgetWidgetChat(ctx): void`, `tapChat(ctx, event: Record<string, unknown>, messageId: string, now: number): void`, `flushWidgets(ctx, now: number): void`.

Übrige Namen
- `eventsub.ts`: `ruleEventSubTypes(): string[]` mit dem heutigen Inhalt; `eventSubTypes()` ergänzt `channel.chat.message`, wenn ein Widget mit `needsChat` existiert.
- `chat-state.ts`: `widgetChatFact(ctx): "not_needed" | "unauthorized" | "local" | "ok" | "pending" | "failed"`. Der Worker macht aus `failed` mit `chatSlotState(channelId) === "full"` den Zustand `no_slot`, sonst `error`.
- Fehlercodes: `chat_capacity` (409, `POST /widgets`), `chat_unavailable` (409, `show`).
- `WidgetView.live.notice` ist `"capped"`, sobald eine Mengengrenze erreicht ist.
- `tapChatForTest(event: unknown, messageId: string): void` in `test-hooks.ts` und eine Testroute im Worker, die es nur mit `TEST_MODE` gibt.

## Entscheidungen

| Nr. | Frage | Entscheidung |
|---|---|---|
| E1 | Ungeprüft: Hält ein ausstehender Zeitgeber das Objekt wach? | **Gebaut wird beides:** der Abgriff schreibt selbst, sobald der letzte Zwischenstand älter als 5 s ist, und ein Zeitgeber im Speicher sendet und schreibt den Rest. Hält der Zeitgeber nicht, fehlen nach einem Ausfall höchstens 5 s. Kein Alarm dafür. Prüfung durch einen Menschen: Abnahme, Punkt 3 |
| E2 | Ungeprüft: CPU im deployten Worker | Mit den Grenzen aus `HOT_WORDS_LIMITS` bauen, nichts messen. Prüfung durch einen Menschen: Abnahme, Punkt 4 |
| E3 | Was verlässt den Server? | Nur `roundView`. `widget_live.data` mit den Twitch-IDs geht nie in `widgets`, `widget_data`, `GET /widgets`, Export oder Verlauf |
| E4 | Wann lädt das Objekt die Runde? | Beim ersten Gebrauch nach dem Start (Abgriff, `hello`, Alarm, API), nach dem Löschen abgelaufener Zeilen. Ein unlesbarer Stand gilt als leere Runde |
| E5 | Reihenfolge im Abgriff | Command zuerst. Dann nur in laufender Runde: Ausschlüsse ohne SQL, Wort wählen, Sperrbegriff, schon gezählt, Grenzen, zuletzt `isBlocked` |
| E6 | Sperrbegriff in der Anzeige | `roundView` lässt Wörter aus, die jetzt einen Sperrbegriff treffen, auch wenn sie schon gezählt sind |
| E7 | Wer liefert Sperrbegriffe und Füllwörter? | Sperrbegriffe je Aufruf aus `kv.block_terms`; Füllwörter aus Vorgabe plus `extra_fillers`, je Runde einmal zusammengestellt und bei geänderten Einstellungen neu |

## Tasks

### Task 1: Wort wählen

**Dateien:** `src/shared/hot-words.ts`; Test `hot-words-pick.test.ts`.

- [ ] Rote Tests als Tabelle (T12), erwartet ist je `key` und `label` oder `null`: „Ja!!“ → `ja`/„Ja“; „2“ → `2`; „Größe“ → `größe`; „geht's“ und „e-sport“ bleiben ganz; nur ein Emoji → das Emoji; Emote-Fragment vorn → `e:<id>` mit dem Emote-Namen als `label`; Antwort mit `mention` vorn, dann „nein“ → `nein`; Link vorn, dann „toll“ → `toll`; „ich der und“ → `null`; Text beginnt mit `!`, `/` oder `.` → `null`; Wort mit 26 Zeichen, dann „ok“ → `ok`; elf Füllwörter, dann „ja“ → `null`; `cheermote` und `gif` werden übersprungen.
- [ ] Rote Tests: `HOT_WORDS_FILLERS` enthält weder „ja“, „nein“, „yes“, „no“, „vielleicht“ noch Ziffern oder einzelne Buchstaben. `parseHotWordsCommand`: `!hotwords`, `!HotWords` und mit Leerraum → `toggle`; `!hotwords stop` → `stop`; `!hotwords 1 2 3`, `!hotwords weg x`, `!hotwordsx`, `hotwords` → `null`.
- [ ] Umsetzen. Commit: `✨ feat(widgets): Wortwahl für Hot Words`

### Task 2: Einstellungen

**Dateien:** `src/shared/hot-words.ts`, `widgets.ts`; Test `hot-words-settings.test.ts`.

- [ ] Rote Tests (T14, erster Satz): Die Vorgabe hat `entries` 5, `min_persons` 2, `operators` `mods`, `auto_hide_min` `null`, `extra_fillers` leer, `ignored_logins` genau `["fossabot"]`. Grenzwerte aus Spec 6.1 werden angenommen, Werte daneben mit Feldname abgelehnt; 101 Füllwörter und 51 Logins ebenso; unbekannte Felder werden abgelehnt. `hideAfterMs` für 10 Minuten und für `null`.
- [ ] Umsetzen. Commit: `✨ feat(widgets): Einstellungen für Hot Words`

### Task 3: Runde

**Dateien:** `widgets/hot-words-round.ts`; Test `hot-words-round.test.ts`.

- [ ] Rote Tests (T13): Eine Person mit „Ja“, „ja!“, „JA“ ergibt Zähler 1 und `label` „Ja“. Zwei Personen: Das Wort steht in `rows`; mit `min_persons` 3 nicht. Bei gleicher Anzahl steht das früher gezählte Wort oben. `rows` hat höchstens `entries` Zeilen, `persons` zählt alle Personen der Runde.
- [ ] Rote Tests (T20): Person 3 001, das elfte Wort einer Person und Wort 501 zählen nicht; bekannte Wörter zählen bei erreichter Wortgrenze weiter; `capped` wird wahr.
- [ ] Rote Tests: `parseRound` nimmt den eigenen Stand an und lehnt fremde Formen ab; `roundView` lässt ein Wort aus, das einen Sperrbegriff trifft (E6); das Ergebnis enthält keine Twitch-ID (E3).
- [ ] Umsetzen. Commit: `✨ feat(widgets): Runde für Hot Words`

### Task 4: Chat-Bedarf

**Dateien:** `eventsub.ts`, `channel.ts`, `store.ts`, `config-import.ts`, `changes/apply.ts`, `src/widgets-api.ts`; Test `widgets-chat-need.test.ts`.

- [ ] Rote Tests (T3, zweiter Satz, erneut): Ein Kanal mit leerer Datenbank durchläuft Migration 12 und endet auf 18. `ruleEventSubTypes()` liefert für jeden vorhandenen Fall dasselbe wie `eventSubTypes()` vor diesem Teil.
- [ ] Rote Tests (T9): Widget ohne Chat-Regel: `eventSubTypes()` enthält `channel.chat.message`, `chatRuleState().enabled` ist wahr, die Revision ist gestiegen, der Abgleich ist angestoßen. Letzte Chat-Regel gelöscht: bleibt. Widget gelöscht ohne Chat-Regel: Typ weg, Revision gestiegen. Dasselbe nach Import und nach Zurückholen.
- [ ] Rote Tests (T10, erster Satz): Zwei andere Kanäle halten die Plätze: `POST /widgets` ergibt 409 `chat_capacity`, keine Zeile, kein Eintrag im Verlauf.
- [ ] Umsetzen. Commit: `✨ feat(widgets): Chat-Bedarf von Widgets anmelden`

### Task 5: Zustand `chat` und Einblenden

**Dateien:** `widgets/chat-state.ts`, `live.ts`, `routes.ts`, `src/widgets-api.ts`; Test `widgets-chat-state.test.ts`.

- [ ] Rote Tests, je Zeile der Tabelle in Spec 5.6 einer, in ihrer Reihenfolge: `unauthorized` schlägt alles andere, `local` bei `skipped_local`, `ok` mit aktivem Chat-Abo, `pending` während der Versuche, `no_slot` und `error` nach dem Aufgeben je nach Verzeichnis.
- [ ] Rote Tests (T10, Rest): Import im dritten Kanal legt das Widget an, erst `pending`, nach dem fünften Versuch `no_slot`; `show` ergibt 409 `chat_unavailable`. Wird der Platz **danach** frei, bleibt `no_slot`; nach `POST /subscriptions/reconcile` ist es `ok` und `show` gelingt. Bei `local` gelingt `show`.
- [ ] Umsetzen. Commit: `✨ feat(widgets): Chat-Zustand eines Widgets`

### Task 6: Abgriff und Zählen

**Dateien:** `widgets/chat-tap.ts`, `ingest.ts`, `channel.ts`, `kinds.ts`, `live.ts`; Test `widgets-chat-tap.test.ts`.

- [ ] Rote Tests (T11): Ohne Widget sind für einen Kanal mit und einen ohne Chat-Regel Rückgabewert von `ingest`, `chatSeenIds` und alle Tabellen nach 20 Nachrichten gleich wie vor diesem Teil.
- [ ] Rote Tests (T16, zweite Hälfte): Mit Widget und Chat-Regel sind `chatChatterAt`, `chatRecent`, `chatSilentCount` und `chatActionAt` nach 20 Nachrichten gleich wie ohne Widget; die Regel feuert wie zuvor.
- [ ] Rote Tests (T14, Rest): In laufender Runde zählen nicht: das Konto des Streamers, ein Login aus `ignored_logins`, eine blockierte Person, eine Nachricht mit fremdem `source_broadcaster_user_id`. Eine Nachricht mit eigenem oder leerem `source_broadcaster_user_id` zählt. Eine zweimal zugestellte `message_id` zählt einmal.
- [ ] Rote Tests (T17, erster Satz): Außerhalb einer Runde schreiben 100 Nachrichten keine Zeile und lesen keine Blockliste. Ein Fehler im Abgriff lässt `ingest` unverändert weiterlaufen.
- [ ] Umsetzen: `showWidget` beginnt mit `startRound()`, `widgetsWantChat` verfällt nach jeder Widget-Änderung. Commit: `✨ feat(widgets): Chat für Hot Words mitlesen`

### Task 7: Command

**Dateien:** `widgets/chat-tap.ts`; Test `hot-words-command.test.ts`.

- [ ] Rote Tests (T15): `!hotwords` vom Zuschauer: nichts. Vom Mod bei `operators: broadcaster`: nichts. Vom Mod bei `mods` und vom Streamer: eingeblendet mit leerer Runde. Zweites nach 1 s: nichts; nach 4 s: ausgeblendet. `!hotwords stop` blendet immer aus, auch 1 s nach dem Einblenden. `!hotwords 1 2 3`: nichts. Aus einem fremden Kanal im geteilten Chat: nichts.
- [ ] Rote Tests (T16, erste Hälfte): Der Command wirkt ohne Chat-Regel; mit einer Regel auf `!hotwords` laufen beide.
- [ ] Rote Tests (T18, dritter Satz): Ein angenommener Command steht mit seiner `message_id` in `seen_id`, geschrieben in der Transaktion des Umschaltens. Objekt neu erzeugen, dieselbe Nachricht erneut zustellen: `duplicate`, Zustand unverändert; für `toggle` in beide Richtungen und für `stop`. Abgelehnte Commands schreiben nichts.
- [ ] Rote Tests: Bei `chat` ungleich `ok` und `local` blendet der Command nicht ein. `hide_at` folgt `auto_hide_min`.
- [ ] Umsetzen. Commit: `✨ feat(widgets): Hot Words im Chat bedienen`

### Task 8: Zwischenstand und Drosselung

**Dateien:** `widgets/chat-tap.ts`, `live.ts`, `channel.ts`; Test `hot-words-live.test.ts`.

- [ ] Rote Tests (T17, zweiter Satz): Eine Runde von 12 s mit einer zählenden Nachricht je 100 ms schreibt höchstens drei Zwischenstände. Ohne Änderung schreibt niemand.
- [ ] Rote Tests (T21): 50 Zählungen in einer Sekunde ergeben höchstens zwei `widget_data`; eine Zählung unterhalb der Anzeige keine; der Zeitgeber sendet den Rest spätestens nach 1 s und schreibt spätestens 5 s nach der ersten ungesicherten Änderung.
- [ ] Rote Tests (T18, erster und zweiter Satz): Objekt mitten in der Runde neu erzeugen: Der geladene Stand ist höchstens 5 s alt, eine Person aus dem Stand zählt für ihr Wort nicht erneut. Mit abgelaufenem `hide_at` ist die Zeile weg und nichts geladen. Nach `hello` kommt `widgets` mit `roundView`.
- [ ] Rote Tests (T19): Nach `hide`, nach Ablauf, nach Sperre und nach dem Löschen des Widgets enthält keine Tabelle außer `seen_id` etwas aus der Runde: jede Tabelle nach einer Test-ID und einem Testwort durchsuchen. Der Zeitgeber ist dann gelöscht und schreibt nichts mehr.
- [ ] Rote Tests (E3): `widgets`, `widget_data` und `GET /widgets` enthalten keine Test-ID; `live.notice` ist `capped` nach erreichter Grenze.
- [ ] Umsetzen. Commit: `✨ feat(widgets): Zwischenstand und Drosselung für Hot Words`

### Task 9: Rangliste im Overlay

**Dateien:** `shared/widget-render.ts`, `shared/hot-words.ts`, `scripts/test-overlay-widgets.mjs`.

- [ ] Roter Prüfstand: `HOT_WORDS_SAMPLE` ergibt fünf Zeilen mit Rang, Wort, Balken und Anzahl; der erste Balken ist voll, die übrigen im Verhältnis; oben stehen der Name und „<n> dabei“. Leere `rows`: die Hinweiszeile. Ein Emote ist ein Bild von `static-cdn.jtvnw.net/emoticons/v2/<id>/static/dark/2.0`; eine ID mit anderem Zeichen als Buchstabe, Ziffer oder `_` wird als Text gezeichnet; schlägt das Laden fehl, steht der Name da. Text wird nie als HTML eingesetzt.
- [ ] Umsetzen nach Spec 6.8. Die Funktion bleibt in sich geschlossen. Commit: `✨ feat(widgets): Rangliste für Hot Words zeichnen`

### Task 10: Freischalten, Browser, Doku, Abschluss

**Dateien:** `shared/widgets.ts`, `test-hooks.ts`, `index.ts`, `tests/e2e/widgets-overlay.spec.ts`, `docs/designs/alertwerk-spec.md`.

- [ ] `available: true`; der Test aus Teil 1 zu `widget_kind_unavailable` wird durch „lässt sich ohne `TEST_MODE` anlegen“ ersetzt. Die Testroute steht in der Inventur.
- [ ] E2E mit `chat: local`: Widget anlegen und einblenden, drei Testpersonen schreiben „ja“, zwei „nein“: Die Overlay-Seite zeigt beide Zeilen mit 3 und 2. Nach `!hotwords stop` vom Streamer ist die Seite leer. Steht der E2E-Kanal nicht auf `skipped_local`, stellt die Testroute diesen Stand her; die Prüfung in `show` wird dafür nicht gelockert.
- [ ] Doku: Hauptspec 2.3 Nr. 11 (Ergänzung aus Spec 6.4), 5.3 (Abgriff vor dem Verwerfen), 9.1 (Bedarf durch Widgets), 11.3 (Kosten aus Spec 8). Commit: `📝 docs(widgets): Hot Words beschreiben`
- [ ] Prüfbefehle, Zweitmeinung, PR.

## Review Focus

1. Der Abgriff verändert Regeln: Er ruft `chatSpamGuard` oder zählt in deren Statistik (Task 6, T11 und T16).
2. Twitch-IDs verlassen den Server über `widgets`, `GET /widgets` oder den Export (Task 8, E3).
3. Nach dem Ausblenden schreibt der Zeitgeber den Stand noch einmal und die Runde liegt wieder in der Tabelle (Task 8, T19).
4. Migration 12 fragt `widget` ab, bevor die Tabelle existiert (Task 4, erster Test).
5. Ein wiederzugestellter Command schaltet nach einem Neustart erneut um (Task 7, T18).

## PR und Abnahme

- Branch `feat/widgets-2-hot-words`, Basis `feat/widgets-1-fundament` (gestapelt). Titel: `✨ feat(widgets): Hot Words zählen und im Overlay zeigen`. Im Text: `Teil von #265`, `Teil von #266`, kein `Closes`.
- **Mensch, in dieser Reihenfolge:**
  1. Teil 1 und dann diesen PR mergen (Basis jeweils auf `main` umstellen), Release veröffentlichen, nicht während eines Streams.
  2. Test in OBS: im angemeldeten Dashboard in der Browser-Konsole per `POST /api/c/<id>/widgets` ein Hot-Words-Widget anlegen, OBS-Quelle neu laden, im Chat `!hotwords`, ein paar Wörter von zwei Konten, `!hotwords stop`.
  3. Dabei `wrangler tail` beobachten: Nach 10 s Stille im Chat und einem weiteren Wort muss der Stand vollständig sein (E1).
  4. In `wrangler tail` auf `exceededCpu` achten (E2).
  5. Erst danach Teil 3 mergen.
- Rückweg: der Stand aus Teil 0, danach der Abgleich je Kanal (`README.md`).

## Abdeckung

Spec 5.6: Task 4, 5. 6.1: Task 2. 6.2: Task 6. 6.3: Task 1, 6. 6.4: Task 3, 8. 6.5: Task 8. 6.6: Task 9. 6.7: Task 7. 6.8: Task 9. Spec 8: Task 6, 8. T3 (Migration): Task 4. T9: Task 4. T10: Task 4, 5. T11: Task 6. T12: Task 1. T13: Task 3. T14: Task 2, 6. T15: Task 7. T16: Task 6, 7. T17: Task 6, 8. T18: Task 7, 8. T19: Task 8. T20: Task 3. T21: Task 8.
