# Ablauf der Sprachausgabe, Lieferschritt 1: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ein Alert mit `tts.order` „nach, nach“ spielt erst das Video und spricht danach Ansage und Nachricht. Alerts ohne das Feld bleiben Byte für Byte gleich.

**Architecture:** Der Server leitet beim Speichern den Anker am Video ab, trennt den Sprechtext in Teile und legt sie als Liste mit Zeiten in die Szene (`scene.voice_order`). Eine gemeinsame, reine Schrittfunktion rechnet den Plan auf dem Server und steuert die Wiedergabe im Overlay. Der bisherige Weg (`after_voice`) bleibt daneben unverändert.

**Tech Stack:** Cloudflare Workers, Durable Objects mit SQLite, R2, TypeScript, Vitest, Overlay-Prüfstand (`scripts/overlay-harness.mjs`), Playwright. Keine neue Abhängigkeit.

**Spec:** [docs/designs/sprachausgabe-ablauf.md](../../designs/sprachausgabe-ablauf.md), freigegeben. „Spec 4.4“ meint ihre Abschnitte, „K5“ ihr Abnahmekriterium 5, „Nr. 9“ die Zeile der Tabelle in 2.2.

Der Plan enthält bewusst keinen Code. Er legt Namen, Verträge, Grenzfälle und Reihenfolge fest. Maßgeblich ist der Name, nicht die Zeile. Ausgangsstand ist `0cb10f3` (`main` nach PR #214). Vergleichsstand für den Rückweg ist `v0.4.0`; Overlay, Zustellung, Stimme und Szenenrechnung sind in beiden gleich. „Vorversion“ meint die letzte Version vor PR 1, also `v0.4.0` oder das als Entwurf vorliegende `v0.5.0`.

## Global Constraints

- Ein PR zu Issue #208, Branch `feat/sprachausgabe-startfall`. Der PR schreibt „Teil von #208“; `Closes #208` steht erst in PR 3. **Agenten mergen nie und veröffentlichen kein Release.**
- Nicht anfassen: `src/dashboard/`, dort wird parallel weitergearbeitet (PR #218 ist offen). `README.md` und `scripts/run-e2e.mjs` braucht PR 1 nicht. In `admin.ts` und `config-import.ts` nur die in Task 3 genannten Stellen ändern.
- Kein Schemawechsel, keine Migration, das Dokument bleibt `v: 2`.
- Auswertung im Webhook-Pfad bleibt ohne Netzwerk. Alles Neue mit Netzwerk läuft in `prepareAlertScene`, also im Alarm-Tick.
- Neue Logik als freie Funktionen in eigenen Modulen. Keine Datei unter `src/channel*` über 2.000 Zeilen (`admin.ts` steht bei 1.916, also dort nur die Aufrufe). Der Verlaufseintrag bleibt in derselben Transaktion wie die Änderung.
- Was ins Overlay-Skript kopiert wird (`toString()`), ist in sich geschlossen: keine Modulkonstanten, keine Aufrufe anderer Modulfunktionen. `scripts/test-overlay-after-voice.mjs` prüft das für jede eingebettete Funktion.
- Grenzen wörtlich: 200 Zeichen und 400 Bytes, Sound höchstens 4 s abwarten, 2 s Nachlauf, 2 s Wartezeit bei Störungen, 58 s Ende nach dem Empfang, im Plan 56 s mit Startreserve, harte Frist 60 s.
- Keine Ziffernfolgen ab sechs Stellen, keine Secrets, keine echten IDs.

## Review Focus

Fälle, die die Spec nur andeutet. Jeder hat einen Test in der genannten Task.

1. Die Ansage endet mit einem Punkt („Danke.“), die Nachricht ist „Hallo“: Die Nahtprüfung darf darin keine Domain sehen und die Nachricht nicht streichen. (4)
2. Das Video stockt 1,5 s und läuft weiter: Die Stimme wartet auf das echte Ende und spricht nicht hinein. (9)
3. Ein Alert wird gestoppt oder vom nächsten abgelöst, während ein Teil spricht oder aussteht: Alle Audioelemente des alten Alerts sind angehalten, keines startet später noch. (9)
4. Nach einem Rückfall von PR 2 auf PR 1 steht eine noch nicht freigegebene Kombination im Dokument: Der Alert spielt wie ohne das Feld, statt zu scheitern. (2, 10)
5. Eine Datei ohne Längenangabe (`duration` ist `Infinity`): Das gemeldete Ende zählt, nicht die geplante Anzeigezeit. (9)

## Widersprüche und Lücken zwischen Spec und Code

Der Plan setzt jeweils den Vorschlag um. W1 bis W3 sind in der Spec nachgetragen (4.4, 4.3, 2.3) und stehen hier nur als Begründung.

| Nr. | Befund | Vorschlag, so geplant |
|---|---|---|
| W1 | Spec 4.4 gab der Ausgangsanimation einer Ebene „Mit der Sprachausgabe“ keinen Platz, wenn der Einsatz am Videoende liegt: Nr. 6 ohne Nachricht hat Einsatz und Ende bei 10 s, die Animation wäre entfallen. In PR 1 vom Server aus nicht erreichbar, das Overlay soll danach aber fertig sein | Das Ende liegt zusätzlich frühestens am Einsatz plus der längsten Ausgangsanimation dieser Ebenen. Die Zeiten aus 2.2 (ohne Animation) ändern sich nicht |
| W2 | Die Tabelle in 4.3 nannte keine Zeile für „vor“. Bei Nr. 2 und 3 ohne Vorlesen der Nachricht ist „vor“ die letzte mögliche Stelle | „Vor“: nach dem letzten gesprochenen Teil, ohne Untergrenze durch das Video |
| W3 | 2.3 sagte „immer spätestens an der Obergrenze“, K11 lässt ein hängendes Video 2 s darüber hinaus gelten (52 s feste Dauer, Ansage bei 54 s der Uhr) | Ein laufendes Video endet, sobald es so lange gespielt hat wie die Obergrenze. Nur ein hängendes bekommt die 2 s |
| W4 | Die Spec nennt keinen Fehlercode für Kombinationen, die PR 1 noch ablehnt | `voice_order_unsupported`, entfällt mit PR 2 |
| W5 | `applySceneTrim` lässt die Zeiten der Sprache heute unverändert. Mit „nach dem Video“ hängt der erste Start von der Länge des Ausschnitts ab | Der Plan im Trim-Eintrag trägt den ersten Start (`first_ms`). Die gespeicherte Szene trägt in `scene.tts.start_ms` den früheren der beiden Starts, siehe „Rückweg“ |
| W6 | Der vorhandene Dashboard-Hinweis erscheint ohne Änderung (`order_outdated`), sein Text passt nur grob: „bis dahin starten alle Ebenen mit dem Alert“ sagt nichts über die Stimme | In PR 1 so lassen, **Aufgabe für PR 3:** Text ergänzen |
| W7 | Bei „{message}, sagt {name}“ beginnt die Ansage mit einem Komma („, sagt Testperson“) | So lassen, die Spec verlangt kein Säubern. Beim OBS-Test hinhören |

## Verträge

### Dokument und Szene (`src/shared/types.ts`)

| Name | Felder |
|---|---|
| `VoicePosition` | `"before"`, `"with"`, `"after"` |
| `VoiceOrder`, optional als `AlertDocument.tts.order` | `announcement`, `message`, beide `VoicePosition` |
| `SceneVoicePart` | `url`, `ms`, `at: VoicePosition` |
| `SceneVoicePlan` | `first_ms` (geplanter Start des ersten Teils), `sound_wait_ms` (0 bis 4.000), `wait_ms` (2.000), `last_at: VoicePosition` (letzte mögliche Stelle, 4.3), `min_visible_ms`, `late_ms` (Länge der späten Ebenen, sonst 0), `video: SceneVoiceVideo` oder `null` |
| `SceneVoiceVideo` | `layers: string[]` (alle Ebenen „des Videos“, starten gemeinsam), `ends` (die Ebenen, die das Ende bestimmen: je `id`, `ms` oder `null` bei unbekannter Länge, `by: "clip"` für echtes Ende oder `"time"` für Bild und Wiederholung), `ms` (geplante Länge), `cap_ms` (Obergrenze) |
| `ResolvedScene.voice_order?` | `{ parts: SceneVoicePart[]; plan: SceneVoicePlan }`, `parts` in Abspielreihenfolge |
| `SceneTrim.voice_plan?` | `SceneVoicePlan` der zugeschnittenen Fassung, keine Adressen |

Regeln für Szenen mit `voice_order`: Es gibt kein `after_voice`, kein `end_uncertain`, kein `early_end`. Ebenen „des Videos“ tragen weder `start` noch `end`, andere behalten beides. `scene.tts` trägt den ersten Teil. Fehlt jedes Audio, fehlt der Block, und die Szene ist die eines Alerts ohne `tts.order` und ohne Stimme.

### Rückweg auf die Vorversion

Zusage: Beim Replay eines neuen Ereignisses ist der erste Teil vollständig zu hören, soweit er vor der Grenze Platz hat. Der alte Worker verwirft `voice_plan`, reicht `voice_order` und `tts.start_ms` der ungeschnittenen Szene weiter, setzt aber die kürzeren Zeiten des Zuschnitts. Er erneuert nur `scene.tts.url`. Zwei Regeln genügen, ein Signal des sendenden Workers braucht es nicht:

- **Gespeicherter Start:** `scene.tts.start_ms` ist ohne Zuschnitt `plan.first_ms`, mit Zuschnitt das Kleinere aus `plan.first_ms` und `voice_plan.first_ms`. So endet der Teil in beiden Fassungen vor `audio_end_ms`. Beispiel Video 12 s, Ausschnitt 6 s, Ansage 8 s: Mit Start 12 s bräche die alte Seite bei 16 s ab, mit Start 6 s endet der Teil bei 14 s.
- **Adresse des ersten Teils:** Das neue Overlay spielt ihn aus `scene.tts.url`, nur weitere Teile aus `parts[].url`. `scene.tts.start_ms`, `audio_end_ms` und `visible_ms` sind im neuen Ablauf keine Grenze, maßgeblich sind Plan und tatsächliche Enden.

Eine offene neue Seite lädt nach dem Versionswechsel **nicht** von selbst neu: Sie verbindet sich neu und lädt erst nach fünf Fehlversuchen in Folge. Ein neuer Overlay-Link trennt sie endgültig, die Quelle muss dann ohnehin neu geöffnet werden. **Bekannte Grenze ab PR 2:** Wird nach dem Ereignis der Link erneuert, die neue Seite damit geöffnet und erst dann zurückgegangen, bleibt beim Replay ein zweiter Teil stumm.

### Die Schrittregeln (Spec 2.1, 4.3, 4.4)

Ein Satz Regeln für Plan und Overlay. Zeiten zählen ab Start der Uhr.

1. Teile „vor“ laufen zuerst. Danach startet das Video, ohne Teil „vor“ bei 0.
2. Ein Teil „zum“ beginnt frühestens mit dem Start, ein Teil „nach“ frühestens mit dem Ende des Videos, beide frühestens nach dem vorigen Teil. Der erste Teil wartet außerdem `sound_wait_ms` ab.
3. Einsatz anderer Ebenen: Ende des letzten gesprochenen Teils, bei `last_at: "after"` frühestens das Videoende, bei `"with"` frühestens der Videostart.
4. Ende: das Späteste aus letztem gesprochenem Teil + 2 s, Videostart + geplanter Länge (oder echtem Ende, falls später), Einsatz + `late_ms`, Einsatz + Ausgang der Ebenen „Mit der Sprachausgabe“ (W1) und `min_visible_ms`, höchstens die Grenze.
5. Enden alle Ebenen mit der Stimme (Sprechanzeige ausgenommen), ist das Ende der Einsatz plus deren längste Ausgangsanimation.
6. Bleibt nach dem Einsatz weniger als 1 s bis zur Grenze, entfallen die späten Ebenen wie in #185.
7. Wurde im Overlay kein Teil hörbar, bleiben Ebenen „Mit der Sprachausgabe“ bis zum Schluss, späte Ebenen starten am Einsatz, und das Ende liegt nie vor `scene.visual_ms`.

## Dateien

| Datei | Aufgabe |
|---|---|
| `src/shared/voice-parts.ts` (neu) | `tts.order` lesen, prüfen, entfernen; Ebenen „des Videos“; Anker ableiten |
| `src/shared/voice-parts-run.ts` (neu) | reine, in sich geschlossene Schrittfunktionen für Plan und Overlay |
| `src/shared/voice-parts-plan.ts` (neu) | `SceneVoicePlan` und Zeiten einer Szene |
| `src/shared/speech-parts.ts` (neu) | Sprechtext in Teile trennen, kürzen, prüfen |
| `src/voice-parts.ts` (neu) | Audios unter einer gemeinsamen Frist erzeugen |
| `src/channel/alert-speech.ts` (neu) | Sprache einer Zustellung vorbereiten, alter und neuer Weg |
| `src/shared/types.ts`, `compose.ts`, `media-list.ts`, `scene-trim.ts`, `speech.ts` | Typen, Prüfung, Szene, Frist, Zuschnitt, Helfer freigeben |
| `src/voice.ts` | optionales `signal` in `VoiceOptions` |
| `src/stage.ts` | Wiedergabe, `voice_parts` in `hello.caps` |
| `src/channel/stage.ts`, `scene-media.ts`, `overlay-caps.ts` | Zustellung, Fähigkeit, Token beim Replay |
| `src/channel/admin.ts`, `config-import.ts`, `changes/target.ts` | Ableiten vor dem Prüfen und Schreiben |
| `scripts/test-overlay-voice-parts.mjs` (neu), `scripts/run-tests.mjs` | Prüfstand für die Schrittfolge, eingehängt in `pnpm test` |

## Reihenfolge

1 → 2 → 3, daneben 4 → 5. 6 braucht 2. Danach 7 → 8 → 9 → 10 → 11. Nur 3 und 4/5 können parallel laufen, dann in eigenen Worktrees.

Jede Task folgt demselben Ablauf: Test schreiben, aus dem erwarteten Grund rot sehen, umsetzen, grün sehen, `pnpm typecheck` und `pnpm lint`, committen. Einzeltest: `pnpm build && pnpm exec vitest run --config vitest.worker.config.ts <datei>`, Prüfstand: `node scripts/test-overlay-voice-parts.mjs`. Ab Task 2 gehören `tests/worker/voice-scene-baseline.test.ts`, `tests/worker/scene-baseline.test.ts` und `node scripts/test-overlay-after-voice.mjs` zu jedem Prüflauf.

---

### Task 1: Heutigen Stand festhalten

**Modell:** sonnet

**Files:**
- Create: `tests/fixtures/voice-scene-baseline.ts`, `tests/worker/voice-scene-baseline.test.ts`

**Ausgangslage:** `tests/fixtures/scene-baseline.ts` hält Szene, Frist und Zuschnitt schon für Dokumente **ohne** Ebenen-Anker fest. Es fehlen Alerts mit Ankern aus #185 und der Sprechtext. Der vorhandene Fixture bleibt unverändert.

- [ ] Szenen aufzeichnen, `JSON.stringify(composeAlertScene(input, media))` als Text, Bauart wie im vorhandenen Fixture. Fälle: spätes Video 12 s bei 5 s Stimme (genau, ungenau, fest 7 s); dasselbe mit Sound 1,5 s und 6 s; Titel mit `end: "with_voice"` neben sofortigem Video; alle Ebenen enden mit der Stimme; spätes zugeschnittenes Video 2–7 s; spätes Video neben sofortigem (Startreserve); Stimme 57,5 s; Anker ohne Stimme.
- [ ] Sprechtext aufzeichnen, Ergebnis von `alertSpeech`: Haupttext, „Gesprochener Text“, eigener Text der Regel, KI-Text; je mit und ohne Vorlesen; `{message}` in der Vorlage; 200 Zeichen Nachricht; Kürzung über 400 Bytes; Sperrbegriff in der Nachricht und in der Ansage; leerer Text; neutral.
- [ ] Zustellung aufzeichnen, im echten Kanalpfad wie in `tests/worker/after-voice-stage.test.ts`: das **vollständige** gesendete Paket und das gespeicherte `render`, als Text in ursprünglicher Schlüsselreihenfolge. Fälle ohne `tts.order`: Stimme am Anfang mit Nachricht; Anker aus #185; Zuschnitt an einer Seite mit und einer ohne `trim`; Treffer im Audio-Cache; Google antwortet mit Fehler (`unavailable`); Sperrbegriff in der Vorlage (`policy`); Replay des Falls mit Zuschnitt.
- [ ] Nur flüchtige Werte durch feste Platzhalter ersetzen: `id`, `delivery_id`, `at`, das Medien-Token in `t=` und der zufällige Teil von Medienschlüsseln. Der Hash der Sprachdatei bleibt, er hängt nur an Stimme und Text. Zeiten, Fristen, Texte und `fx` werden nie ersetzt. Zwei Läufe hintereinander ergeben denselben Text.
- [ ] Die Werte einmal mit einem Wegwerf-Skript gegen `0cb10f3` erzeugen und als Literale einfügen. Der Kopfkommentar sagt wie im Vorbild, dass kein Testlauf sie schreibt und niemand sie neu erzeugt.
- [ ] Gegenprobe: Ein testweise geänderter Wert in `VOICE_ORDER_WAIT_MS` macht den Test der Szenen rot, ein um 1 ms geändertes `ttsMs` in `prepareAlertScene` den der Zustellung; Änderungen zurücknehmen. `git diff 0cb10f3 -- src` ist leer. `git diff v0.4.0 0cb10f3` zeigt in `src/stage.ts`, `src/channel/stage.ts`, `src/channel/scene-media.ts`, `src/voice.ts` nichts und in `src/shared` nur `changes.ts`; die Werte gelten also auch für v0.4.0 (K3).
- [ ] Commit: `🧪 test(alerts): Szenen und Sprechtext vor dem neuen Ablauf festhalten`

### Task 2: Format, Prüfung und Ableitung

**Modell:** sonnet · **Abhängig von:** 1

**Files:**
- Create: `src/shared/voice-parts.ts`, `tests/worker/voice-parts.test.ts`
- Modify: `src/shared/types.ts` (`VoicePosition`, `VoiceOrder`, `tts.order`), `src/shared/compose.ts` (`validateComposition`)

**Produces:**
- `voiceOrderIssue(value: unknown): "voice_order" | "voice_order_default" | "voice_order_unsupported" | null`
- `playableVoiceOrder(doc: Pick<AlertDocument, "tts">): VoiceOrder | null`, nur für Werte ohne Befund
- `withoutVoiceOrder(doc: AlertDocument): AlertDocument`
- `isVideoLayer(layer): boolean`: Typ `video` oder vorhandene `media_list`
- `deriveVideoAnchors(doc: unknown): unknown`

**Regeln:**
- `voice_order`: kein Objekt, `null`, fehlende, zusätzliche oder unbekannte Angabe. `voice_order_default`: beide `before` oder beide `with`. `voice_order_unsupported`: jede andere Kombination außer `after`/`after`. Pfad ist immer `tts.order`.
- `deriveVideoAnchors` arbeitet für alle sieben gültigen Kombinationen, auch die noch nicht freigegebenen, damit PR 2 nur die Prüfung lockert. Steht ein Teil auf `before`, bekommen alle Ebenen „des Videos“ `start: "after_voice"`, sonst entfällt `start`. `end` entfällt dort immer. Andere Ebenen bleiben unberührt.
- Ändert sich nichts, kommt **dasselbe Objekt** zurück (`===`), auch ohne `tts.order` und bei unlesbarer Eingabe. Die Eingabe wird nie verändert. Die Aufrufer erkennen daran, dass ein Bestandsdokument unverändert geschrieben wird.

- [ ] Rote Tests: alle neun Kombinationen mit ihrem Code; `{}`, `null`, `"after"`, `{announcement:"after"}`, ein drittes Feld, `"later"`; Ableitung mit Video, zwei Videos, Bild-Ebene mit Medienliste, Bild ohne Liste (unberührt), Text mit `start` (unberührt); falsches `start` und `end: "with_voice"` am Video entfallen; Identität bei Dokument ohne Feld; zweimal ableiten ergibt dasselbe Objekt; `playableVoiceOrder` ist bei `before`/`after` `null` (Review Focus 4).
- [ ] Umsetzen, prüfen, Commit: `✨ feat(alerts): Zeitpunkte der Sprachausgabe im Dokument prüfen und ableiten`

### Task 3: Ableiten beim Speichern, Importieren und Zurückholen

**Modell:** opus · **Abhängig von:** 2

**Files:**
- Modify: `src/channel/admin.ts` (`createAlert`, `updateAlert`), `src/channel/config-import.ts` (`applyImport`, direkt nach `remapDocMedia`), `src/channel/changes/target.ts` (`planAlert`, `storedDocument`)
- Test: `tests/worker/voice-parts-save.test.ts` (neu), Ergänzung in `config-transfer.test.ts` und `changes-apply.test.ts`

**Vertrag:** Reihenfolge überall: Medien anpassen, ableiten, prüfen, das abgeleitete Dokument schreiben. Es gibt genau diese vier Schreibwege; `apply.ts` schreibt nur, was `target.ts` liefert, und Duplizieren läuft über das Anlegen.

- `storedDocument` liefert ohne Änderung weiter den **gespeicherten Text**, nicht neu serialisiertes JSON. Nur wenn Reparatur oder Ableitung etwas ändern, wird neu geschrieben. Die Funktion hält weiterhin nur ihre Argumente fest.
- Bei `goal.same` wird nichts geschrieben, auch wenn der Anker abweicht. Er wirkt beim Abspielen nicht.
- Die Antwort von `createAlert` und `updateAlert` zeigt das abgeleitete Dokument.

- [ ] Rote Tests (K12), je für Anlegen, Ändern, Import und Zurückholen: Dokument mit `after`/`after`, `start: "after_voice"` und `end: "with_voice"` am Video wird angenommen, gespeichert ist es ohne beide. Eine unbeteiligte Textebene behält `start`.
- [ ] Zurückholen, wenn die Medienliste ganz entfällt und wenn aus dem Video ein Bild wird; Import mit `allow_missing=1` und fehlendem Video.
- [ ] Bestand: Ein Alert ohne `tts.order`, dessen gespeicherter Text ungewöhnliche Leerzeichen und Schlüsselreihenfolge hat, steht nach Löschen und Zurückholen zeichengleich da.
- [ ] Fehler: `before`/`after` ergibt bei Speichern und Import 400 mit `tts.order` und `voice_order_unsupported`, beim Zurückholen „nicht möglich“; der Kanal bleibt unverändert.
- [ ] Verlauf: Der Eintrag entsteht in derselben Transaktion, sein `after_print` gehört zum abgeleiteten Stand.
- [ ] Export, Import und erneuter Export ergeben dasselbe Feld.
- [ ] Commit: `✨ feat(alerts): Anker am Video beim Speichern ableiten`

### Task 4: Sprechtext in Teile trennen

**Modell:** opus · **Abhängig von:** 2

**Files:**
- Create: `src/shared/speech-parts.ts`, `tests/worker/speech-parts.test.ts`
- Modify: `src/shared/speech.ts` (nur Wahl der Vorlage und `renderTemplate` als Helfer freigeben, Verhalten gleich)

**Produces:** `alertSpeechParts(input: AlertSpeechInput, order: VoiceOrder): SpeechPartsResult`
- `null`: wie bei `alertSpeech` (aus, neutral, weder Haupttext noch „Gesprochener Text“)
- `{ ok: false, reason: "policy" }`: Ansage fällt durch
- `{ ok: true, parts: Array<{ at: VoicePosition; text: string }>, text: string, last_at: VoicePosition }`: `parts` darf leer sein, `text` ist alles in Abspielreihenfolge, mit Leerzeichen verbunden, für `render.tts_text`

**Regeln:**
- Ansage: Vorlage nach heutiger Rangfolge, `message` und `args` leer; KI-Text wörtlich. Nachricht: nur der Platzhalter `message`, wenn `readUserText ?? doc.tts.read_user_text` gilt.
- Reihenfolge: säubern, Ansage auf 200 Zeichen und 400 Bytes kürzen, Nachricht auf den Rest abzüglich eines Leerzeichens, wie heute an Wortgrenze bei der Bytegrenze. Bleibt nichts übrig, entfällt sie.
- Prüfung: jeder Teil einzeln, dann beide mit Leerzeichen **in Abspielreihenfolge**: Bei Nr. 4, 7 und 8 steht die Nachricht vorn, sonst die Ansage. Das Budget bekommt trotzdem immer zuerst die Ansage. Ohne Leerzeichen sähe die Domainprüfung in „Danke.Hallo“ eine Adresse.
- Eine gestrichene Nachricht erzeugt keinen Eintrag, wie heute beim zweiten Versuch ohne Zuschauertext.
- Gleiche Stelle ergibt einen Teil, verschiedene ergeben zwei, sortiert vor, zum, nach. `last_at`: die spätere der beiden Stellen, ohne Vorlesen nur die der Ansage.

- [ ] Rote Tests: „{name} schreibt: {message}“ wird „Testperson schreibt: Hallo“; Vorlage „{message}“ spricht nur „Hallo“; „{message}, sagt {name}“ mit 200 × „a“ ergibt „, sagt Testperson “ und 182 × „a“, zusammen 200 Zeichen (K8); KI-Text mit `{message}` bleibt wörtlich; Ansage mit 200 Zeichen verdrängt die Nachricht; Emoji-Text über 400 Bytes zerschneidet kein Zeichen.
- [ ] K10: Sperrbegriff in der Nachricht; Sperrbegriff „foo bar“ mit Ansage „… foo“ und Nachricht „bar …“ bei Nr. 9; derselbe bei Nr. 4, 7 und 8 mit Nachricht „foo“ und Ansage „bar“: Nachricht entfällt, mit vertauschten Texten bleibt sie; Sperrbegriff in der Ansage; leere Ansage und leere Nachricht (`parts` leer, kein Fehler); Review Focus 1.
- [ ] Trennung für alle sieben Kombinationen: Zahl, Reihenfolge und `at` der Teile, `last_at` mit und ohne Vorlesen und bei leerer Nachricht. `text` beginnt bei Nr. 4, 7 und 8 mit der Nachricht, auch wenn sie gekürzt wurde.
- [ ] Commit: `✨ feat(voice): Ansage und Nachricht getrennt vorbereiten`

### Task 5: Audios unter einer Frist

**Modell:** sonnet · **Abhängig von:** 4

**Files:**
- Create: `src/voice-parts.ts`, `tests/worker/voice-parts-speak.test.ts`
- Modify: `src/voice.ts` (`VoiceOptions.signal?: AbortSignal`)

**Produces:** `speakParts(options: Omit<VoiceOptions, "text" | "timeoutMs" | "signal"> & { texts: string[]; timeoutMs: number }): Promise<Array<{ url: string; ms: number; cache_hit: boolean } | null>>`, gleiche Länge und Reihenfolge wie `texts`.

**Regeln:** Alle starten gleichzeitig. Die Frist ist `min(4.000, timeoutMs)` und umfasst Anmeldung, Google sowie Lesen und Schreiben in R2. Beim Ablauf kommt zurück, was fertig ist, der Rest ist `null`. Der Zeitgeber wird immer aufgeräumt.

- `signal` trägt die gemeinsame Frist in `speak`. Geprüft wird es nach `head` (vor der Anmeldung) und nach der Anmeldung (vor der Synthese). Zusätzlich zum heutigen Zeitlimit bricht es die Synthese samt Lesen der Antwort ab.
- Eine laufende Anmeldung bricht es nicht ab: Gleichzeitige Aufrufe teilen sie, sie hat ihr eigenes Limit von 2 s, und das Token wird weiterverwendet.
- **Ausnahme beim Schreiben:** Ein vollständig empfangenes Audio wird auch nach Ablauf noch in R2 abgelegt. Es ist schon bezahlt, ein Alert mit demselben Text trifft dann den Cache, und `speakParts` wartet nicht darauf. Endet die Instanz vorher, fehlt nur der Cache-Eintrag. Für diesen Alert zählt das Audio nicht mehr.
- Ohne `signal` verhält sich `speak` in jedem Schritt wie heute.

- [ ] Rote Tests mit falscher Uhr: `head` hängt bei Text 1, Text 2 ist nach 200 ms fertig: Ergebnis nach genau 4.000 ms `[null, Audio 2]`; `put` hängt ebenso; `timeoutMs: 1.500` endet nach 1.500 ms; `head` antwortet nach 5 s: weder Anmeldung noch Synthese; **Anmeldung kehrt erst nach Ablauf zurück** (Frist 1.000 ms, gemeinsame Anmeldung schon früher von einem anderen Aufruf begonnen, Antwort nach 1.500 ms): keine Synthese, kein `put`; Synthese beim Ablauf noch offen: Abruf abgebrochen, kein `put`; Audio kurz vor Ablauf empfangen, `put` hängt: Ergebnis pünktlich `null`, genau ein `put`; ein Text ergibt eine Anfrage, zwei ergeben zwei gleichzeitige, warmer Cache keine (K9); leere Liste ergibt sofort `[]`.
- [ ] `tests/worker/voice.test.ts` bleibt unverändert grün, dazu ein Test: ohne `signal` dieselben Aufrufe in derselben Reihenfolge wie heute. Commit: `✨ feat(voice): gemeinsame Frist für alle Audios eines Alerts`

### Task 6: Schrittfunktionen, Plan und Szene

**Modell:** opus · **Abhängig von:** 2

**Files:**
- Create: `src/shared/voice-parts-run.ts`, `src/shared/voice-parts-plan.ts`, `tests/worker/voice-parts-plan.test.ts`
- Modify: `src/shared/types.ts` (Szenentypen), `src/shared/compose.ts` (`ResolveSceneOptions.voice?: { parts: SceneVoicePart[]; last_at: VoicePosition } | null`, `resolveScene`), `src/shared/media-list.ts` (`sceneDeadlineMs`), `src/channel/scene-media.ts` (`AlertSceneInput.voice?`, durchreichen)

**Produces, beide in sich geschlossen:**
- `voicePartsNext(state): { startVideoMs: number | null; speak: { index: number; atMs: number } | null; anchorMs: number | null }`. `state` trägt `plan`, je Teil `at`, `state` (`waiting`, `speaking`, `done`), `endedMs`, `heard`, dazu `videoStartedMs` und `videoEndedMs`. `null` heißt „steht noch nicht fest“. Setzt die Schrittregeln 1 bis 3 um.
- `voicePartsEnd(input): { endMs: number; playLate: boolean }` mit `spokenEndMs` oder `null`, `videoEndMs`, `anchorMs`, `lateMs`, `hasLate`, `minVisibleMs`, `visualMs`, `leaveExitMs`, `allLeave`, `limitMs`. Setzt 4 bis 7 um.
- In `voice-parts-plan.ts`: `voicePartsTiming(input)` liefert `SceneVoicePlan`, `visible_ms`, `start_wait_ms?`, `audio_end_ms?`. Es spielt den Ablauf mit `voicePartsNext` und geplanten Enden durch, damit es keine zweite Rechnung gibt.

**Regeln für „das Video“ (Spec 2.3):**
- Zuerst `start` und `end` von allen Ebenen „des Videos“ nehmen; beim Abspielen zählt allein `tts.order`. Das ist jede Video-Ebene der Szene und die Ebene aus `MediaChoice.layer_id`, auch als Bild.
- Zeigt die Szene die gewählte Ebene, bestimmt sie allein das Ende, sonst alle Video-Ebenen. `cap_ms` ist bei fester Dauer `min_ms`, sonst `max_ms`.
- Bild: `by: "time"`, `ms = min_ms`. Wiederholung: `by: "time"`, `max(min_ms, Länge)`. Sonst `by: "clip"` mit der Länge, unbekannt `null`, geplant mit `min_ms`. Alles höchstens `cap_ms`. Längen kommen wie heute aus `clipLengths`, sonst aus `mediaDurations`.
- `late_ms` und `min_visible_ms` kommen aus dem vorhandenen `voiceOrderLengths` für das bereinigte Dokument; liefert es `null`, ist `min_visible_ms = visualMs`.
- Startreserve: die heutige Regel, zusätzlich immer, wenn kein Teil „vor“ steht und eine Ebene vom Typ `video` dabei ist. `audio_end_ms` steht wie in #185 ohne genaue Dauer und gleicht `visible_ms`.
- `sceneDeadlineMs` ist mit `voice_order` immer 60.000.

- [ ] Rote Tests, Video 10 s, Ansage 3 s, Nachricht 5 s: alle neun Zeilen aus 2.2 mit und ohne Nachricht gegen `voicePartsTiming` (Teile gleicher Stelle als ein Audio mit 8 s), Startzeiten und `visible_ms` genau wie dort. Nr. 1 und 5 prüfen nur die Rechnung, sie kommen nie als Block vor.
- [ ] K7: Sound 1,5 s bei Nr. 2, 4, 6 ergibt den ersten Start bei 1,5 s, Sound 6 s bei 4 s. Startfall mit 3 s Video und 6 s Sound: 4 s.
- [ ] K6 als Plan: Einsatz im Startfall 18 und 13 s, Nr. 6 bei 15 und 10 s. Dazu W1 (Nr. 6 ohne Nachricht, Ausgang 500 ms: Ende 10,5 s) und W2 (Nr. 2 ohne Vorlesen: Einsatz 3 s).
- [ ] K16: Liste mit gewähltem Bild (`min_ms` 6.000: Ende 6 s) neben längerem Video; Liste mit gewähltem Video; zwei Videos 3 und 10 s; Wiederholung 2 s bei `min_ms` 6.000 (6 s); unbekannte Länge; Datei 20 s bei fester Dauer 8 s (8 s); Bild ohne Liste und gar kein Medium (`video: null`, Stimme bei 0); Video im Zustand unsichtbar oder Medium fehlt.
- [ ] Falscher Anker am Video ändert die Szene nicht. Ohne Teile gleicht die Szene Zeichen für Zeichen der desselben Dokuments ohne `tts.order` und ohne Stimme.
- [ ] Grenze: feste Dauer 52 s und 4 s Ansage planen `visible_ms` 56.000 und Frist 60.000.
- [ ] Commit: `✨ feat(alerts): Szene mit Teilen der Sprachausgabe planen`

### Task 7: Zuschnitt

**Modell:** sonnet · **Abhängig von:** 6

**Files:**
- Modify: `src/shared/scene-trim.ts`, `src/channel/scene-media.ts` (gespeicherter Start)
- Test: `tests/worker/voice-parts-trim.test.ts` (neu)

**Regeln:** `sceneTrimFromScene` schreibt `voice_plan` nur bei Szenen mit Block. `applySceneTrim` nimmt `parts` aus der Szene, `plan` aus dem Eintrag und setzt `tts.start_ms = voice_plan.first_ms`. `composeAlertScene` legt in der ungeschnittenen Szene den früheren Start ab (W5, „Rückweg“). Hat die Szene einen Block, der Eintrag aber keinen Plan, entfallen Block, `start` und `end`; nie mischen. `parseSceneTrim` prüft den Plan streng und verwirft einen defekten Eintrag ganz, wie heute.

- [ ] Rote Tests: Video 12 s, Ausschnitt 2–8 s, Startfall: `first_ms` ist ungeschnitten 12 s, im Trim-Eintrag 6 s, `tts.start_ms` in beiden Fassungen 6 s. Rückweg als Rechnung, mit genauer und ohne genaue Dauer: gespeicherter Start + 8 s Ansage liegt nicht nach `visible_ms` und `audio_end_ms` beider Fassungen. `applySceneTrim(scene, trim)` gleicht der direkt aufgelösten Szene, auch nach `JSON.parse(JSON.stringify())`. Der Eintrag enthält kein „/media/“. Je ein defekter Plan: fehlendes Feld, negative Zeit, unbekannte Stelle.
- [ ] Commit: `✨ feat(alerts): Ablauf der Sprachausgabe mit Zuschnitt`

### Task 8: Overlay, regulärer Ablauf

**Modell:** opus · **Abhängig von:** 7

**Files:**
- Modify: `src/stage.ts` (`overlayScript`, `renderScene` für `holdLate`, `createLayerEffectFactory` bei leerem Fenster)
- Create: `scripts/test-overlay-voice-parts.mjs`; Modify: `scripts/run-tests.mjs`, bei Bedarf `scripts/overlay-harness.mjs`

**Vertrag:**
- `playAlert` nimmt bei `voice_order` mit mindestens einem Teil den neuen Weg `playVoiceParts`, sonst unverändert den alten. Fehlt `voice_order`, ändert sich kein Aufruf und kein Zeitgeber.
- Alle Audios laden beim Empfang, je Teil ein Element, der erste aus `scene.tts.url`. Wiederverwendet wird `loadVoice` mit Adresse als Parameter.
- **Eigentum:** Heute überschreibt `loadVoice` `playing.tts`, und `teardown` hält nur dieses Element an. Im neuen Weg führt der aktive Alert eine Liste **aller** Sprachelemente. Ist ein Teil erledigt, wird sein Element angehalten. `teardown` hält alle an, ob Ende, Stopp, Ablösung oder Frist. Danach startet keines mehr, auch nicht aus einem offenen `play()` oder späten `canplay`.
- Die Sprechanzeige ist sichtbar, solange ein Teil spricht.
- Wartet das Video auf einen Teil „vor“, sind seine Ebenen unsichtbar, die Videos stumm, angehalten und ohne `autoplay`. Dann startet alles gemeinsam von vorn mit seinem Ton. Solche Videos halten die Startreserve nicht auf.
- Ende eines `clip`: `ended`, bei Zuschnitt `aw-clip-end`, oder gespielte Zeit im Ausschnitt gleich `cap_ms` (W3; an der Obergrenze Abspielkopf prüfen, bei Rückstand um den Rest neu stellen). Ende von `time`: `ms` nach dem Start.
- Nach dem Ende bleibt das letzte Bild bis zum Schluss stehen, stumm und angehalten. Eine Wiederholung läuft stumm weiter, ein Bild bleibt.
- Das Ende des Alerts steht fest, sobald alle Teile erledigt sind, der Einsatz erreicht ist oder keine Ebene ihn braucht und die Länge des Videos bekannt ist (gespeichert oder aus der Datei). Dann werden die Ausgänge geplant, also nicht erst am Videoende. Sonst wartet es auf das gemeldete Ende.
- `leaveExitMs` sind im Overlay wie in #185 nur die wirklich gespielten Ausgänge, damit eine leere Bühne nicht stehen bleibt.
- Grenze ist wie in #185 `deadline − 2.000 − verbrauchte Startreserve`. Dort endet alles, `done` meldet `ok`.

Der Prüfstand baut Szenen mit `composeAlertScene` und `voice`, schickt sie durch Speichern und Lesen und spielt sie mit gestellter Uhr. Getrennte Teile (3 s und 5 s) prüfen, was erst PR 2 zustellt.

- [ ] Rote Tests: die sieben Kombinationen aus 2.2 mit und ohne Nachricht (Start jedes Teils, Start des Videos, Ende); Nr. 9 zusätzlich mit einem gemeinsamen Audio von 8 s (10–18, Ende 20) (K1).
- [ ] K2: Titel ab 0 sichtbar bis 20 s; Video erst nach 1,2 s bereit: Titel und Video bei 1,2 s, alle Zeiten entsprechend später; nie bereit: Bühne bei 2 s sichtbar.
- [ ] K4: Ende bei 9 s ergibt Teile 9–12 und 12–17, Ende 19. Ohne gespeicherte Länge und Ende bei 10 s: wie 2.2.
- [ ] K6 und K7 im Overlay, dazu eine Ebene „Mit der Sprachausgabe“, die am Einsatz ihren Ausgang beginnt.
- [ ] K16: letztes Bild bis zum Schluss sichtbar, kein `play` und kein Ton nach dem Ende; Wiederholung bleibt an und wird stumm; Liste mit Bild; Zuschnitt über `aw-clip-end`; zwei Videos; Obergrenze bei fester Dauer 8 s mit Abspielkopf bei 8,0 und bei 7,5 s (Teil bei 8,0 und 8,5 s).
- [ ] Rückweg: Szene mit ungeschnittenem Block, aber Ausschnitt an der Video-Ebene, und veraltetem Token nur in `parts[0].url`: Der erste Teil beginnt am Ende des Ausschnitts und ist ganz zu hören.
- [ ] `node scripts/test-overlay-after-voice.mjs` und `test-overlay-bundle.mjs` bleiben ohne Anpassung grün. Commit: `✨ feat(overlay): Ansage und Nachricht vor, zum oder nach dem Video spielen`

### Task 9: Overlay, Störungen und Grenze

**Modell:** opus · **Abhängig von:** 8

**Files:** `src/stage.ts`, `scripts/test-overlay-voice-parts.mjs`

**Vertrag (Spec 4.5):**
- Sofort zu Ende: `error`, abgelehntes `play()`, leerer Ausschnitt. Bestimmen mehrere Videos das Ende, zählt nur das gestörte als zu Ende.
- 2 s nach Start der Uhr noch kein `playing`: zu Ende. Nach einem Teil „vor“ höchstens 2 s auf Bereitschaft warten, dann zu Ende, „zum“ spricht ab da.
- Hängen: 2 s nach dem erwarteten Ende, gezählt ab dem ersten `playing`. Gerechnet wird mit der **wirksamen** Länge: dem Ausschnitt innerhalb der geladenen Datei, ohne Ausschnitt der ganzen Datei, sonst `ms`, sonst `cap_ms`, immer höchstens `cap_ms`.
- Ein Teil gilt als erledigt, wenn er einen Fehler meldet, nicht binnen 2 s nach seinem Start zu hören ist oder 2 s über seine Länge hängt. Ein Fehler vor seinem Einsatz zählt, sobald er an der Reihe ist.
- Folgt noch ein Teil „nach“, bleibt ein Video, das nie lief, verborgen, stumm und angehalten, auch wenn es später lädt. Eines, das mittendrin hängt, bleibt als Standbild stehen, stumm. Folgt nichts, darf es nachkommen.
- `teardown` löst Zeitgeber und Zuhörer aller Teile und Videos und hält alle Sprachelemente an (Task 8).
- Erst am Ende dieser Task meldet `hello.caps` zusätzlich `voice_parts`.

- [ ] Rote Tests K5: Fehler bei 1 s: Teile 1–4, 4–9, Ende 11; nie begonnen: 2–5, 5–10, Ende 12; hängt bei 5 s: erster Teil bei 12 s, Ende 22.
- [ ] Hängen mit wirksamer Länge: Datei 60 s, Ausschnitt 6 s, hängt nach dem Start: Ansage bei 8 s. Datei 20 s mit bekannter Länge, feste Dauer 8 s, hängt nach dem Start: Ansage bei 10 s.
- [ ] K11: feste Dauer 52 s, Video ohne bekannte Länge, Startreserve ganz verbraucht, `playing` bei 2 s nach dem Empfang, dann nichts: Ansage 56 s nach dem Empfang, abgeschnitten bei 58 s, `done` mit `ok`, kein `timeout`.
- [ ] Beide Audios fehlen im Startfall: Titel bis 10 s, Ende 10, Ebenen „Mit der Sprachausgabe“ bleiben (K2). Nur der erste Teil fehlt: der zweite beginnt sofort. Ein Teil beginnt nie und einer hängt: je 2 s Verzögerung.
- [ ] Video lädt nach dem Ausfall doch noch: im Startfall bleibt es verborgen und stumm, in einer Szene ohne Teil „nach“ (Nr. 2) erscheint es.
- [ ] Review Focus 2 (1,5 s Stocken: Teil am echten Ende bei 11,5 s), 5 (`duration: Infinity`) und 3: Stopp und nächster Alert, je vor dem ersten Teil, während des ersten bei geladenem zweiten, dazwischen und während des zweiten. Danach sind **alle** Sprachelemente des alten Alerts angehalten (`paused`), keines meldet später noch `play`, auch wenn es erst dann fertig lädt. Dazu wie im Bestand kein Zeitgeber und kein Zuhörer übrig. Dieselbe Prüfung nach regulärem Ende und an der Grenze von 58 s.
- [ ] Commit: `✨ feat(overlay): Störungen im Ablauf der Sprachausgabe abfangen`

### Task 10: Zustellung, Fähigkeit und Replay

**Modell:** opus · **Abhängig von:** 3, 5, 9

**Files:**
- Create: `src/channel/alert-speech.ts`, `tests/worker/voice-parts-stage.test.ts`
- Modify: `src/channel/stage.ts` (`prepareAlertScene`, `buildAndSendReservedAlert`, `refreshSceneMediaCredentials`), `src/channel/overlay-caps.ts`

**Produces:**
- `prepareAlertSpeech(input): Promise<{ ttsUrl; ttsMs; voice; issue; text; voiceName; cacheHit }>`. Der alte Weg zieht unverändert aus `prepareAlertScene` um, samt Bedingungen für Token und Zeitbudget; die vollständigen Pakete aus Task 1 sichern das ab.
- `supportsVoiceParts(socket)`; `KNOWN_OVERLAY_CAPS` um `voice_parts` ergänzt.

**Regeln:**
- Fähigkeit am Besitzer-Socket **vor** der Synthese lesen, weil sie den Text bestimmt. Die spätere Besitzerprüfung stellt sicher, dass es dieselbe Verbindung ist. Bei einem Wechsel wird wie heute neu eingereiht und neu gebaut.
- Neuer Weg nur mit `voice_parts` und `playableVoiceOrder`. Sonst `withoutVoiceOrder` und der alte Weg: ein Audio am Anfang.
- `issue` ist `policy`, wenn die Ansage durchfällt, `unavailable`, wenn ein Audio fehlt, `unconfigured` wie heute, sonst `null`; `parts` leer ergibt `null` ohne Anfrage. `cache_hit` nur `true`, wenn alle Teile aus dem Cache kamen. Fehlt jedes Audio, ist `voice` `null`. Den fehlenden Teil beim Namen zu nennen, gehört zu PR 2.
- `refreshSceneMediaCredentials` erneuert auch `voice_order.parts[].url`. `sanitizeSceneUrls` in `admin.ts` läuft schon über alle Felder, braucht also nur einen Test.
- `overlayOrderOutdated` meldet auch einen Besitzer ohne `voice_parts`, solange ein lesbarer Alert ein Objekt in `tts.order` hat. Kein neues Statusfeld: Das vorhandene Dashboard zeigt seinen Hinweis damit ohne Änderung (W6).

- [ ] Rote Tests: Startfall mit Nachricht: genau eine Anfrage an Google mit „Ansage Nachricht“, Block mit einem Teil `after`, `tts_text` mit beiden, Frist 60.000; ohne Nachricht nur die Ansage; Ereignis ohne Zuschauertext (Follow, Geschenk); neutral und Sprachausgabe aus ohne Block.
- [ ] Google antwortet nach 5 s: Der Alert geht nach höchstens 4,5 s ohne Block hinaus, das Event-Log nennt `unavailable`. Leerer Text: kein Eintrag, keine Anfrage. Sperrbegriff in der Ansage: `policy`.
- [ ] K13: Seite mit `trim` und `after_voice`, ohne `voice_parts`: Szene und Sprechtext gleichen dem Dokument ohne `tts.order`, `order_outdated` ist `true`; mit der Fähigkeit `false`; das Wort `order` in einem Alert-Text zählt nicht.
- [ ] K14: Zustellung, Overlay-Link wechseln, Replay: Jede Adresse der Szene trägt das neue Token, mit und ohne Zuschnitt, auch mit zwei nachgebauten Teilen (`setStoredSceneForTest`). Das Event-Log zeigt keine Adresse mit `t=`.
- [ ] K17: derselbe Ablauf über den Ersatz-Alert von Topfi. Alert-Test (`force_alert_id`) ebenso.
- [ ] Review Focus 4: `before`/`after` direkt in der Datenbank spielt den alten Weg.
- [ ] `src/channel/stage.ts` ist danach nicht länger als vorher (938 Zeilen). Commit: `✨ feat(alerts): Sprachausgabe nach dem Video zustellen`

### Task 11: Echte Medien, Doku, Abschluss

**Modell:** sonnet · **Abhängig von:** 10

**Files:**
- Create: `tests/e2e/stimme-nach-video.spec.ts`
- Modify: `docs/designs/alertwerk-spec.md` (7.1 Feld und Ableitung, 7.3 Teile, Budget, Prüfung und Frist, 7.4 Ablauf, Ende und Frist, 7.5 Wiedergabe und Störungen, 7.6 Block, `voice_plan`, `voice_parts`, `order_outdated`; Abschnitt 9: Der Import leitet den Anker ab), `AGENTS.md` (Landkarte: neue Module)

- [ ] E2E nach dem Vorbild von `alert-ablauf.spec.ts`, mit aufgenommenem WebM und Ton: Startfall. Die Stimme beginnt erst, wenn das Video steht; das letzte Bild und der Text sind bis zum Schluss sichtbar; `done` meldet `ok`; `hello` nennt `voice_parts`. Zweiter Test: Videodatei fehlt (404), die Stimme kommt trotzdem.
- [ ] Rückweg einmal von Hand prüfen (K15), nicht in der CI, in einer Wegwerfkopie der Vorversion: `git worktree add <scratch>/vorher v0.4.0`. Ist inzwischen eine neuere Version veröffentlicht, zuerst `git diff v0.4.0 <Vorversion>` für `src/stage.ts`, `src/channel/stage.ts`, `src/voice.ts` und `src/shared` ansehen; gibt es dort Unterschiede am Ablauf, auch mit ihr prüfen.
  - Dokument: Speichern, Export und Import über die Wege der Vorversion nehmen es an und erhalten das Feld.
  - **Replay durch den alten Worker:** `render` (Szene, Frist, Trim) eines in Task 10 zugestellten Ereignisses in den Kanal der Kopie schreiben und dort wiederholen. Einmal ohne und einmal mit Zuschnitt (Video 12 s, Ausschnitt 6 s, Ansage 8 s), je mit genauer und ohne genaue Dauer, dazu einmal nach einem neuen Overlay-Link. Das tatsächlich gesendete Paket festhalten.
  - Jedes Paket im Prüfstand spielen, mit `entry` auf das alte `stage.ts` und mit dem neuen: Der erste Teil ist von Anfang bis Ende zu hören, `done` meldet `ok`.
  - Ergebnis und bekannte Grenze in die PR-Beschreibung, Worktree entfernen.
- [ ] Gates: `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm e2e`, `grep -rnE '[0-9]{6,}' src tests wrangler.jsonc .dev.vars.example`.
- [ ] `git diff --stat main` zeigt nichts unter `src/dashboard` und keine Änderung an den Fixtures aus Task 1.
- [ ] Commit: `📝 docs(alerts): Ablauf der Sprachausgabe beschreiben`. Danach Zweitmeinung nach den Projektregeln, PR öffnen, nicht mergen.

---

## OBS-Test nach PR 1 (Nutzer)

Voraussetzung: PR 1 ist gemergt und als Release auf der Produktion. Beides macht der Nutzer, außerhalb eines Streams. Geändert wird nur ein einzelner Alert, der eigene Kanal reicht also.

Am Code geprüft (`0cb10f3`): `GET /api/c/<Kanal>/alerts` liefert je Alert `id`, `record_id`, `name`, `doc`, `revision`. `PUT /api/c/<Kanal>/alerts/<id>` verlangt `name`, `doc`, `expected_revision` und `expected_record_id`. Es genügt die Anmeldung im Dashboard: Der Browser schickt Session-Cookie und passenden `Origin` selbst mit. `Content-Type: application/json` ist Pflicht, ein CSRF-Token gibt es nicht.

1. Im Dashboard einen eigenen Test-Alert anlegen: Video-Ebene mit sofortigem Start, Haupttext, „Text vorlesen (Google)“ und „Nachricht des Zuschauers vorlesen“ an. Speichern, den Editor schließen.
2. Im selben Tab die Browser-Konsole öffnen (F12), im Block den Namen eintragen und ihn einfügen:

   ```js
   const alertsUrl = `/api/c/${location.pathname.split("/")[2]}/alerts`;
   async function setOrder(order) {
     const { alerts } = await (await fetch(alertsUrl)).json();
     const found = alerts.find((entry) => entry.name === "<Alert-Name>");
     if (!found) return "Alert nicht gefunden";
     if (order) found.doc.tts.order = order; else delete found.doc.tts.order;
     const response = await fetch(`${alertsUrl}/${found.id}`, {
       method: "PUT", headers: { "Content-Type": "application/json" },
       body: JSON.stringify({ name: found.name, doc: found.doc,
         expected_revision: found.revision, expected_record_id: found.record_id })
     });
     const result = await response.json();
     return [response.status, result.error ?? result.doc.tts.order, result.fields];
   }
   ```

3. `await setOrder({ announcement: "after", message: "after" })` muss `200` und das Feld zeigen. Sonst ist nichts geändert: `400` nennt das Feld, bei `401` neu anmelden, bei `403` Adresse und Rolle prüfen, bei `409` wurde der Alert zwischenzeitlich geändert, dann den Aufruf wiederholen.
4. Dashboard neu laden, damit der Editor nicht mit der alten Revision arbeitet. Die Ansicht „Verbindung“ zeigt den Hinweis auf die alte Overlay-Seite, falls OBS seit dem Release nicht neu geladen hat. Browserquelle in OBS neu laden, der Hinweis verschwindet.
5. Alert öffnen, als Vorschauereignis die Sub-Nachricht wählen (sie hat einen Zuschauertext) und „Testen“. **Die Vorschau im Editor zeigt bis PR 3 noch die Stimme am Anfang**, maßgeblich ist OBS.
6. Prüfen: Text steht ab dem ersten Bild; das Video läuft mit Ton ganz durch; erst danach Ansage, dann Nachricht; letztes Bild und Text bleiben, bis die Stimme fertig ist; rund 2 s später ist alles weg. Dann mit einem Ereignis ohne Nachricht (Follow) und einmal aus dem Event-Log wiederholen.
7. Zurück: Block aus Schritt 2 erneut einfügen (das Neuladen hat ihn verworfen), `await setOrder(null)` muss `200` und `undefined` zeigen. Dashboard neu laden. Der Änderungsverlauf enthält danach zwei Einträge.

Beginnt PR 2 erst nach diesem Test, lassen sich Abweichungen im Overlay noch vor dem nächsten Neuladen beheben.

## Abdeckung der Abnahmekriterien

| K | Wo | Rest |
|---|---|---|
| 1 | 6 (Rechnung), 8 (Overlay) | Zustellung der übrigen sechs Kombinationen: PR 2 |
| 2 | 8, 9, 11 | |
| 3 | 1 (Szene, Sprechtext, vollständige Zustellung), geprüft in jeder Task; 3 (Speichern) | |
| 4, 5 | 8, 9 | |
| 6, 7 | 6, 8 | über den Server mit Nr. 2, 4, 6: PR 2 |
| 8 | 4 | |
| 9 | 5, 10 (ein Audio) | zwei Audios in der Zustellung: PR 2 |
| 10 | 4, 10 | |
| 11 | 6 (Plan), 9 | |
| 12 | 3 | übrige Kombinationen: PR 2, die Ableitung kann sie schon |
| 13 | 10, Hinweis über das vorhandene Dashboard | Text des Hinweises: PR 3 |
| 14 | 10 | |
| 15 | 7, 8 (Rückweg als Test); 11, von Hand durch Worker und Overlay der Vorversion | zweiter Teil nach neuem Link: bekannte Grenze |
| 16 | 6, 8, 11 | |
| 17 | 10 | |
| 18 | | PR 3. Vorbereitet: Plan und Overlay nutzen dieselben Schrittfunktionen |

## Ausblick

- **PR 2:** `voice_order_unsupported` entfernen, zwei Audios zustellen, im Event-Log den fehlenden Teil nennen. Overlay und Szenenformat bleiben, OBS muss nicht erneut geladen werden.
- **PR 3:** Editor, Zeitleiste und Vorschau, nicht mehr blockiert, aber mit der laufenden Arbeit am Dashboard abzustimmen, dazu der Text des Hinweises (W6). Der Editor übergibt heute nur `sampleVoiceMs` und ignoriert `tts.order`; `resolveScene` nimmt mit `voice` schon Beispielteile an.
