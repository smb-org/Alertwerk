# Ablauf der Sprachausgabe, Lieferschritt 2: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Alle sieben Kombinationen von `tts.order` lassen sich speichern und laufen im Stream ab, bei verschiedenen Stellen mit zwei Audios. Fehlt eines davon, nennt das Event-Log den Teil. Ein hängender Audio-Speicher hält die Bühne nicht mehr auf.

**Spec:** [docs/designs/sprachausgabe-ablauf.md](../../designs/sprachausgabe-ablauf.md), freigegeben. „Spec 4.2“ meint ihre Abschnitte, „K9“ ihr Abnahmekriterium 9, „Nr. 3“ die Zeile der Tabelle in 2.2. Vorgänger: [Plan für PR 1](2026-12-26-sprachausgabe-ablauf.md).

Der Plan enthält bewusst keinen Code. Maßgeblich ist der Name, nicht die Zeile. Ausgangsstand ist `ff7a602`, gleich `v0.6.0`. Dieser Stand ist auch der Rückweg („Vorversion“).

## Ausgangslage

PR 1 hat fast alles vorbereitet. In einer Wegwerfkopie wurde allein die Sperre in `voiceOrderIssue` entfernt:

- Alle sechs neuen Kombinationen gehen mit zwei Audios durch die echte Zustellung, ihr Replay ebenso.
- In den sieben betroffenen Testdateien scheitern genau 11 Tests. Alle elf prüfen die Sperre.

| Bereich | Stand | Zu tun |
|---|---|---|
| Ableitung, Trennung, Budget, Prüfung, `last_at` | alle sieben Kombinationen, getestet | nichts |
| `speakParts`, `speakOrdered` | zwei Audios, eine Frist, Ausfall eines Teils, getestet | nur der Grund im Event-Log (Task 2) |
| Ein Audio am Anfang (`speakAtStart`) | Lesen und Schreiben in R2 ohne Zeitgrenze | Task 1 |
| Erneute Zustellung vor `started` | alte TTS-Diagnose bleibt stehen | Task 2 |
| Plan, Zuschnitt, Token beim Replay | beliebig viele Teile, getestet | nichts |
| Overlay | alle Kombinationen und Störungen im Prüfstand getestet | nichts |
| Fähigkeit wechselt während der Synthese | der Block wird entfernt, übrig bleibt der erste Teil | Task 3 |
| Zwei Audios im echten Kanalpfad und im Browser | ungetestet | Tasks 4 und 5 |

**Overlay und Szenenformat bleiben gleich, OBS muss nicht neu geladen werden.** `playVoiceParts` arbeitet über `parts` beliebiger Länge und Stelle, das erste Audio kommt aus `scene.tts.url`, weitere aus `parts[].url`. Eine Seite aus `v0.6.0` meldet `voice_parts` schon.

## Global Constraints

- Ein PR zu Issue #208, Branch `feat/sprachausgabe-reihenfolgen`, „Teil von #208“. `Closes #208` steht erst in PR 3. **Agenten mergen nie und veröffentlichen kein Release.**
- **Nicht ändern:** `src/dashboard/`, `src/stage.ts`, `src/shared/voice-parts-run.ts`, `src/shared/voice-parts-plan.ts`, `src/shared/scene-trim.ts`, `src/shared/types.ts`, `src/channel/admin.ts`. Zeigt ein Test, dass das nicht reicht, anhalten und melden: Eine Änderung am Overlay kostet ein Neuladen in OBS.
- Kein Schemawechsel, keine Migration, keine neue Fähigkeit, keine neue Abhängigkeit.
- Alerts ohne `tts.order` und „nach, nach“ bleiben im Normalfall unverändert; nur bei Störungen ändern sie sich nach E7 und E8. `tests/fixtures/voice-scene-baseline.ts` und `scene-baseline.ts` werden nicht angefasst.
- Keine Ziffernfolgen ab sechs Stellen, keine Secrets, keine echten IDs.

## Entscheidungen

| Nr. | Frage | Entscheidung und Grund |
|---|---|---|
| E1 | Wie nennt das Event-Log den fehlenden Teil? | Eigene Gründe am Eintrag `tts`: `announcement_unavailable` und `message_unavailable`. `unavailable` heißt weiter: nichts ist zu hören. Der Grund erscheint ohne Änderung am Dashboard, bis PR 3 als „Weitere Information (message_unavailable)“. Ein Zusatzfeld neben `unavailable` wäre bis dahin unsichtbar und müsste durch `admin.ts` |
| E2 | Die Fähigkeit entfällt auf derselben Verbindung während der Synthese | Wie bei einem Besitzerwechsel neu einreihen und neu bauen, dann mit einem Audio am Anfang (Spec 6). Gilt für jede Szene mit Block, auch „nach, nach“. Eine echte Seite meldet `hello` nur einmal je Verbindung und immer gleich, der Fall ist also selten und der zusätzliche Aufwand vertretbar |
| E3 | Fähigkeit kommt während der Synthese hinzu | nichts tun: Die Szene ohne Block ist vollständig |
| E4 | Replay an eine Seite ohne `voice_parts` | bleibt: nur der erste Teil (Spec 6). Ein Replay erzeugt nichts neu, der Hinweis zum Neuladen erscheint |
| E5 | Replay eines Ereignisses, bei dem ein Teil fehlte | bleibt: gespielt wird die gespeicherte Szene ohne den Teil. Der Grund steht am Original |
| E6 | `voice_order_unsupported` | entfällt ganz, auch im Typ. `voice_order` und `voice_order_default` bleiben. `playableVoiceOrder` bleibt der Schutz gegen ungültige gespeicherte Werte |
| E7 | R2 hängt beim einzelnen Audio am Anfang | Auch dieses Audio entsteht unter der gemeinsamen Frist von `speakParts`, bei **allen** Alerts. Der Fehler besteht schon in `v0.6.0` und kann die Bühne blockieren; E2 führt zusätzlich auf diesen Weg. Eine Sonderregel nur für Alerts mit gespeichertem `tts.order` wäre mehr Code für weniger Schutz. Einzige Änderung: Dauern Synthese und Schreiben zusammen über 4 s, bleibt der Alert stumm mit `unavailable`, das Audio liegt danach meist im Cache |
| E8 | Alte TTS-Diagnose nach erneuter Zustellung | Mit der neu gebauten Szene wird auch die Diagnose ersetzt, bei allen Alerts. Der Fehler ist älter, aber erst die Namen aus E1 machen ihn irreführend |
| E9 | Eigene Frist im Topfi-Ersatzpfad | nicht in PR 2, eigenes Issue (siehe „Nicht in diesem PR“) |
| E10 | Ältester Rückrollstand | `v0.6.0` nach PR 2, der Stand von PR 2 nach PR 3. Kein Zwischenrelease |

### Zwei Anfragen an den Sprachdienst

Am Code geprüft. Für zwei Audios ist keine Änderung nötig:

- **Budget des Ticks:** höchstens 40 Anfragen, 6 gleichzeitig, 8 s. Die Sprache braucht zwei statt einer. Ist das Budget erschöpft, fehlt der betroffene Teil. Wartet ein Teil auf eine freie Verbindung, zählt das in die Frist; nach ihrem Ablauf geht seine Anfrage nicht mehr hinaus. Über den echten Alarm-Tick mit 1,5 s Rest und einer Synthese von 3 s ging der Alert in der Probe nach 1,5 s mit dem anderen Teil hinaus.
- **Frist:** beide Teile unter gemeinsam 4 s, höchstens bis zum Ende des Ticks (Ausnahme: Ersatz-Alert von Topfi, E9). Mit 3 s KI-Begrüßung davor bleibt Platz.
- **Anmeldung:** Gleichzeitige Aufrufe teilen eine Google-Anmeldung. Das Medien-Token gilt für beide Adressen und wird beim Replay in allen erneuert.
- **Cache:** je Teil ein Schlüssel. Eine gleiche Ansage trifft auch bei neuer Nachricht. Wer die Kombination ändert, erzeugt einmal neu.
- **Kontingent:** Alertwerk zählt keine Zeichen. Es bleiben zusammen höchstens 200 je Alert. `tts/` zählt nicht zum Medienkontingent.

## Review Focus

1. Die Ansage steht **vor** dem Video und ihr Audio fehlt (Nr. 3): Das Video startet sofort, die Nachricht folgt nach ihm. (4)
2. Es gibt nur einen Teil und er fehlt: Der Grund ist `unavailable`, nicht der Name des Teils. (2)
3. Bei Nr. 4, 7 und 8 spricht die Nachricht zuerst: Der Grund nennt trotzdem den richtigen Teil. (2)
4. Alte Seite und ein Teil „vor“ (Nr. 3): ein Audio mit beiden Texten, danach das Video, über den gespeicherten Anker. (4)

## Reihenfolge

1 → 2 → 3 → 4 → 5, nacheinander: 1 bis 4 ändern dieselbe Testdatei. 1 muss vor 3 fertig sein, weil der Neubau auf ein Audio am Anfang führt. Je Task: Test rot sehen, umsetzen, grün, `pnpm typecheck`, `pnpm lint`, Commit. Einzeltest: `pnpm build && pnpm exec vitest run --config vitest.worker.config.ts <datei>`. Zu jedem Prüflauf gehören `voice-scene-baseline.test.ts`, `scene-baseline.test.ts` und `node scripts/test-overlay-voice-parts.mjs`.

### Task 1: Ein Audio am Anfang unter der gemeinsamen Frist

**Modell:** sonnet · **Dateien:** `src/channel/alert-speech.ts` (`speakAtStart`), `tests/worker/voice-parts-stage.test.ts`

**Vertrag (E7):** Auch das einzelne Audio kommt über `speakParts`, mit höchstens 4 s und nie über die übergebene Frist hinaus, einschließlich R2. Text, Zahl und Reihenfolge der Aufrufe, Adresse, Länge, `cache_hit` und Gründe bleiben im Normalfall gleich. `speak` selbst und die Hörprobe in `admin.ts` ändern sich nicht.

- [x] Rote Tests, je mit hängendem `head` und hängendem `put`: Alert ohne `tts.order` und Alert mit Reihenfolge an einer Seite ohne `voice_parts`: kein Audio, `unavailable`, Rückkehr zur Frist. Im Kanalpfad: Der Alert geht hinaus, die Bühne wird frei, der **nächste** Alert wird zugestellt.
- [x] `voice-scene-baseline.test.ts`, `voice.test.ts`, `after-voice-stage.test.ts`, `channel.test.ts` und `topfi.test.ts` bleiben ohne Anpassung grün; mit dieser Änderung in der Wegwerfkopie waren sie es.
- [x] Commit: `🐛 fix(voice): Alert nicht mehr auf hängenden Audio-Speicher warten lassen`

### Task 2: Fehlenden Teil benennen, alte Diagnose ersetzen

**Modell:** sonnet · **Dateien:** `src/channel/alert-speech.ts`, `src/channel/stage.ts` (Speichern in `buildAndSendReservedAlert`), `tests/worker/voice-parts-stage.test.ts` 

Kommt vor der Freigabe, damit keine Zwischenfassung einen unbenannten Ausfall meldet.

**Vertrag:** `AlertSpeech.issue` kennt zusätzlich die Gründe aus E1. Sind zwei Teile verlangt und genau einer fehlt, nennt `issue` ihn; die Zuordnung folgt aus seiner Stelle und `tts.order`. In allen anderen Fällen bleibt der Grund wie heute. `text` nennt weiter beide Teile, `last_at` bleibt die eingestellte Stelle, `cacheHit` ist dann `false`.

**Vertrag (E8):** Speichert die Zustellung eine neu gebaute Szene, entfallen vorher die TTS-Diagnosen früherer Versuche: Einträge vom Typ `tts` ohne Aktionsnummer, dieselbe Abgrenzung wie im Event-Detail. Alle anderen Einträge bleiben samt Reihenfolge. Ein Replay baut nichts neu und ist nicht betroffen.

- [x] Rote Tests: für alle sechs Kombinationen fällt je einmal die Ansage und einmal die Nachricht aus; beide fehlen; Nachricht leer oder nicht vorgelesen und Ansage fehlt; „nach, nach“ ohne Audio: je `unavailable`.
- [x] Rote Tests im Kanalpfad: Erster Versuch ohne Audio, Overlay fällt nach `send` und vor `started` aus, zweiter Versuch vollständig: keine TTS-Diagnose. Einmal ohne `tts.order`, einmal mit „nach, nach“. Ein Eintrag einer Chat- oder Webhook-Aktion bleibt erhalten.
- [x] Commit: `✨ feat(voice): fehlenden Teil der Sprachausgabe im Event-Log nennen`

### Task 3: Wechsel der Fähigkeit während der Synthese

**Modell:** opus · **Dateien:** `src/channel/stage.ts` (`buildAndSendReservedAlert`), `tests/worker/voice-parts-stage.test.ts`

**Vertrag:** Nach der Synthese, zusammen mit der Prüfung des Besitzers und vor dem synchronen Abschnitt bis `send`: Hat die Vorbereitung Sprachteile geliefert und kennt die Seite `voice_parts` nicht mehr, geht das Ereignis auf dem vorhandenen Weg zurück in die Warteschlange, mit dem Grund `owner_changed`. Es bekommt keinen Eintrag `tts` und keine gespeicherte Szene, die Medienwahl bleibt. Der nächste Versuch liest die Fähigkeit neu. Die Frist der Warteschlange von 120 s begrenzt Wiederholungen. `sceneForPage` bleibt für das Replay.

- [x] Rote Tests mit „nach, nach“ (zwei Audios folgen in Task 4): Fähigkeit entfällt während der Synthese, das Ereignis steht wieder auf `queued`, der nächste Versuch sendet genau einen Alert mit **einem** Audio und beiden Texten am Anfang. Dasselbe über den Ersatz-Alert von Topfi.
- [x] Der vorhandene Test „never gets the block …“ erwartet bisher den entfernten Block. Er wird geteilt: Neubau hier, Replay unverändert (E4).
- [x] Unverändert: Fähigkeit kommt hinzu; Alert ohne `tts.order`; stummer Alert; je genau eine Zustellung ohne erneutes Einreihen.
- [x] Commit: `🐛 fix(alerts): Alert neu bauen, wenn die Overlay-Seite wechselt`

### Task 4: Kombinationen freigeben und zustellen

**Modell:** opus · **Dateien:** `src/shared/voice-parts.ts`; `src/channel/base.ts` und `src/channel/test-hooks.ts` nur für die Test-Antwort (unten); Tests `voice-parts.test.ts`, `voice-parts-save.test.ts`, `voice-parts-stage.test.ts`, `voice-parts-speak.test.ts`, `overlay-caps.test.ts`

**Vertrag:** `voiceOrderIssue` liefert für alle sieben Kombinationen `null` (E6). Speichern, Import, Zurückholen und Zustellung brauchen keine weitere Änderung.

**Test-Antworten:** Zwei Anfragen starten gleichzeitig, ihre Reihenfolge ist nicht zugesichert. Tests ordnen Antworten deshalb über den gesprochenen Text zu, nicht über die Reihenfolge der Fixtures. Dafür bekommt die Test-Antwort ein optionales Merkmal „Anfrage enthält diesen Text“; ohne das Merkmal gilt die Auswahl wie heute.

- [ ] Prüfung und Speichern (K12): die Tests der Sperre umkehren. Je Kombination Anlegen, Ändern, Import und Zurückholen: angenommen, der Anker am Video ist abgeleitet („vor“ setzt `start`, sonst keiner), `end` am Video entfällt. „Vor, vor“, „zum, zum“ und falsche Formen bleiben abgelehnt, der Kanal unverändert.
- [ ] K1 über den Server: Video 10 s, Ansage 3 s, Nachricht 5 s, alle sechs Kombinationen mit und ohne Nachricht. Teile, Stellen, erster Start und Ende wie in 2.2; zwei Anfragen mit den richtigen Texten, ohne Nachricht eine; Frist 60 s; `scene.tts` trägt den ersten Teil.
- [ ] K7 über den Server: Nr. 2, 4 und 6 mit 1,5 s und 6 s Sound.
- [ ] K9: zweite Zustellung ohne Anfrage und `cache_hit: true`; gleiche Ansage mit neuer Nachricht: eine Anfrage und `false`; Dienstkonto statt Schlüssel: eine Anmeldung, zwei Synthesen.
- [ ] Ausfall: Eine Synthese dauert 5 s. Der Alert geht nach höchstens 4,5 s mit dem anderen Teil hinaus, das Event-Log nennt den fehlenden (`GET /events/<seq>`). Je einmal Ansage und Nachricht, dazu Review Focus 1.
- [ ] Ausfall mit Abbruch vor `started` (E8): erst fehlt die Ansage, beim zweiten Versuch die Nachricht: genau ein Grund, passend zur gespeicherten Szene. Dann gelingt der zweite Versuch: kein Grund, das Replay spielt beide.
- [ ] Budget über den echten Tick (`runAlarmForTest`, nicht `processQueuedAlertForTest`, das das gemeinsame Budget umgeht): kurze Restzeit mit kaltem Dienstkonto und einer langsamen Synthese; erschöpfte Anfragen. Der Alert geht zur Frist mit dem fertigen Teil hinaus, das Event-Log passt, danach startet keine Synthese mehr.
- [ ] K14 mit zwei echt zugestellten Teilen statt der nachgebauten, mit und ohne Zuschnitt. Replay nach dem Ausfall eines Teils: nur der vorhandene, keine neue Anfrage (E5).
- [ ] K13 mit Nr. 3 und Nr. 6 (Review Focus 4). Wechsel der Fähigkeit aus Task 3 mit Nr. 6: Beide Texte kommen in einem Audio an. K17 mit Nr. 3 über den Ersatz-Alert von Topfi, Alert-Test ebenso.
- [ ] Der Test „plays an order that is not released yet …“ prüft künftig einen ungültigen gespeicherten Wert.
- [ ] `voice_order_unsupported` kommt in `src` und `tests` nicht mehr vor. Commit: `✨ feat(alerts): Ansage und Nachricht vor, zum oder nach dem Video zustellen`

### Task 5: Echte Medien, Doku, Abschluss

**Modell:** sonnet · **Dateien:** `tests/e2e/stimme-nach-video.spec.ts`, `docs/designs/alertwerk-spec.md` (7.1, 7.3, 7.6), `docs/designs/sprachausgabe-ablauf.md` (4.2 und 6)

- [ ] E2E in der vorhandenen Datei, zwei verschieden lange Audios und aufgenommenes Video: Nr. 3. Die Ansage spricht vor dem ersten Bild des Videos, das Video startet nach ihr von vorn, die Nachricht beginnt nach seinem Ende, nie sprechen beide zugleich, `done` meldet `ok`. Die Zustellung bleibt nachgestellt, weil der Testserver nicht sprechen kann.
- [ ] Doku: Hinweise auf „bisher nur `after`/`after`“ und den alten Fehlercode entfernen, Gründe aus E1, Neubau aus E2, Frist für jedes Audio (E7) und ersetzte Diagnose (E8) ergänzen. `AGENTS.md` bleibt, es gibt keine neuen Module.
- [ ] Nachweis „OBS nicht neu laden“: das ausgelieferte Overlay-Skript aus `v0.6.0` und aus dem Branch erzeugen und byteweise vergleichen. `git diff v0.6.0 --stat` zeigt keine der gesperrten Dateien.
- [ ] Rückweg einmal von Hand in einer Wegwerfkopie von `v0.6.0`, mit einem in Task 4 gespeicherten Dokument (Nr. 3): spielen, auch mit der Vorlage „{message}, sagt {name}“ und 200 Zeichen Nachricht; erneut speichern; löschen und zurückholen; ganzen Kanal exportieren und importieren, einmal mit und einmal ohne `tts.order` in der Datei; ein Ereignis mit zwei Teilen wiederholen. Erwartung: Tabelle unten. Ergebnis in die PR-Beschreibung.
- [ ] Gates: `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm e2e`, `grep -rnE '[0-9]{6,}' src tests wrangler.jsonc .dev.vars.example` ohne neue Treffer.
- [ ] Commit: `📝 docs(alerts): übrige Reihenfolgen der Sprachausgabe beschreiben`. Danach Zweitmeinung nach den Projektregeln und PR, nicht mergen.

## Rückweg

**Ältester Rückrollstand nach PR 2 ist `v0.6.0`.** Dort gilt für die neuen Kombinationen:

| Situation | Was der Nutzer erlebt |
|---|---|
| Alert mit neuer Kombination im Stream | spielt wie ohne das Feld: ein Audio am Anfang. Mit einem Teil „vor“ startet das Video danach, sonst sofort. Es gilt die alte Kürzung: Steht `{message}` in der Vorlage vor der Ansage, kann eine lange Nachricht die Ansage verdrängen, wie bei jedem Alert ohne das Feld |
| Diesen Alert im Editor speichern | geht nicht, auch bei anderen Änderungen oder nur neuem Namen: „Komposition bitte prüfen: tts.order (voice_order_unsupported).“ Gespeichertes bleibt |
| Import einer Datei mit so einem Alert | wird ganz abgelehnt, ohne Teiländerung, auch bei einem vollständigen Kanalexport. Ohne `tts.order` in der Datei geht er durch |
| Gelöschten Alert dieser Art zurückholen | „nicht möglich“ |
| Replay eines Ereignisses mit zwei Teilen | vollständig, `v0.6.0` erneuert alle Adressen |
| Andere Alerts, Regeln, Löschen, Export | unberührt |

**Vertretbar, dokumentiert statt abgesichert:** Kein Alert verstummt, gespeicherte Daten bleiben. Bis PR 3 entsteht das Feld nur über die Konsole oder einen Import aus einem Kanal, der es schon hat; die Editoren bieten es nicht an. Betroffen ist also, wer es bewusst gesetzt hat. Auswege: wieder auf PR 2 gehen, das Feld mit dem Konsolenblock entfernen oder es vor dem Import aus der Datei nehmen. Die Beschreibung von PR und Release nennt die Grenzen und den ältesten Rückrollstand.

**Folge für PR 3:** Ab dann setzen Nutzer das Feld im Editor. PR 2 geht deshalb als eigenes Release voraus, damit PR 3 auf einen Stand zurückfällt, der alle Kombinationen kennt.

**Unter `v0.6.0` nur im Notfall.** Speichern, Import und Export gehen dort, das Feld wirkt nicht. Das Replay eines Ereignisses mit zwei Teilen hängt an Worker und offener Seite, weil `v0.5.0` den Block weiterreicht, aber nur `scene.tts.url` erneuert:

| Worker | Overlay-Seite in OBS | Replay |
|---|---|---|
| `v0.5.0` | noch aus `v0.6.0` oder neuer, Link seit dem Ereignis gleich | beide Teile |
| `v0.5.0` | noch aus `v0.6.0` oder neuer, Link seitdem erneuert | erster Teil; der zweite scheitert am alten Token, der Alert endet regulär |
| `v0.5.0` | aus `v0.5.0` | nur der erste Teil |

**Offene Dashboard-Tabs** aus `v0.6.0` lehnen nach dem Release die neuen Kombinationen noch ab, weil der Editor selbst prüft. Tab neu laden genügt.

## Mögliche Konflikte

| Arbeit | Berührung |
|---|---|
| #231 (Platzhalter für Sub-Monate) | voraussichtlich `src/events.ts`, `catalog.ts`, `src/channel/ingest.ts`, Dashboard. Gemeinsam höchstens `alertwerk-spec.md`. Die festgehaltenen Szenen nutzen kein Sub-Ereignis. Die Ansage bekommt die neuen Werte von selbst |
| #230 (Topfi-Test) | nur `tests/worker/topfi.test.ts`, keine |
| #205 (smb) | arbeitet unter `src/channel/`, vor allem an Event-Detail und Admin-API. PR 2 fasst `admin.ts` und `index.ts` nicht an. Möglich sind kleine Konflikte in `stage.ts`, `base.ts` und `test-hooks.ts` |

Vor dem PR auf `main` nachziehen und die Gates wiederholen.

## OBS-Test nach PR 2 (Nutzer)

Voraussetzung: PR 2 ist als Release auf der Produktion, außerhalb eines Streams. **OBS nicht neu laden**, das gehört zum Test. Läuft dort noch eine Seite von vor `v0.6.0`, meldet „Verbindung“ das; dann einmal neu laden.

1. Dashboard neu laden. Test-Alert mit Video, Haupttext, „Text vorlesen (Google)“ und „Nachricht des Zuschauers vorlesen“ nehmen, Editor schließen. Konsolenblock aus dem [Plan für PR 1](2026-12-26-sprachausgabe-ablauf.md#obs-test-nach-pr-1-nutzer) einfügen.
2. Nacheinander setzen, je mit `200` bestätigt, und mit der Sub-Nachricht als Vorschauereignis testen:
   - `{ announcement: "before", message: "after" }`: Ansage, dann Video mit Ton, dann Nachricht.
   - `{ announcement: "with", message: "after" }`: Ansage über dem Video, danach die Nachricht.
   - `{ announcement: "after", message: "before" }`: Nachricht, Video, Ansage.
3. Die erste Kombination auch mit einem Follow testen (Ansage, dann Video) und einmal aus dem Event-Log wiederholen.
4. Prüfen: Text steht von Anfang bis Ende, nie sprechen zwei Teile zugleich, keine auffällige Pause. Die Vorschau im Editor zeigt bis PR 3 noch nicht den echten Ablauf.
5. Zurück: `await setOrder(null)`, Dashboard neu laden. War ein Teil „vor“ eingestellt, steht das Video danach auf „Start: Nach der Sprachausgabe“. Im Editor auf sofort stellen, falls das nicht gewünscht ist.

## Entschieden

- PR 2 kommt als **eigenes Release vor PR 3**, ohne Zwischenrelease für den Rückweg.
- Lesbare Texte für die neuen Gründe (`src/dashboard/labels.ts`) kommen **mit PR 3**, abgestimmt mit smb.

## Nicht in diesem PR

**Vorschlag für ein eigenes Issue: Frist des Ersatz-Alerts von Topfi.** `startLocalFallback` bekommt an zehn Stellen `now + 8_000` statt der Frist des Ticks; `now` ist der Beginn des Topfi-Schritts. Liefen vorher schon Arbeiten im Tick, liegt diese Frist zu spät. HTTP endet trotzdem mit dem Tick, nur das Warten auf R2 kann darüber hinausgehen, nach Task 1 höchstens 4 s je Alert. Es hängt nichts und betrifft alle Alerts gleich, schon in `v0.6.0`. Die Behebung reicht die Frist durch mehrere Methoden in `topfi.ts` und braucht eigene Tests über den Tick, das gehört nicht in dieses Paket.

## Abdeckung und Übergabe an PR 3

Offen aus PR 1 waren K1, K7, K9 und K12 für die übrigen Kombinationen: alle in Task 4. K13, K14 und K17 kommen dort mit zwei echten Audios dazu. K18 bleibt PR 3.

PR 3 übernimmt außerdem: Texte „Ansage nicht verfügbar“ und „Nachricht nicht verfügbar“, Text des Hinweises für alte Overlay-Seiten (W6 im Plan für PR 1), Vorschau und Zeitleiste mit Teilen.
