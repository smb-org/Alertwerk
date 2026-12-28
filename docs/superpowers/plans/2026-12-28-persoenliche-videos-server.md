# Persönliche Videos, PR 1 (Server): Umsetzungsplan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eine Sub-Regel mit Personentabelle lässt sich über die API anlegen, greift nur für diese Personen und spielt den Alert der Regel mit dem Video der Person. Kein Weg (Löschen, Export, Import, Zurückholen) verliert oder verfälscht die Tabelle. Issue #277, Umfang: Punkt 1 im Abschnitt „Aufteilung in PRs“ der Spec.

Grundlage ist [persoenliche-videos.md](../../designs/persoenliche-videos.md), im Folgenden „Spec“. Der Plan wiederholt sie nicht, er verweist auf ihre Abschnitte und legt nur fest, was dort offen bleibt: Namen, Verträge, Reihenfolge. Er enthält bewusst keinen Code. Maßgeblich ist der Name, nicht die Zeile. Ausgangsstand ist `047e07c` (`origin/main`), Branch `feat/persoenliche-videos`.

## Was dieser PR nicht enthält

`GET /users/lookup`, der Abschnitt im Regel-Editor, Videoauswahl, Vorlage, Hinweise, die Auswahl „Person“ im Test, Texte im Event-Log, Sprung aus „Benutzt von“, die Nachträge in `alertwerk-spec.md` und `docs/api/`, E2E. Das ist PR 2. Kein Eingriff in `src/topfi.ts`, `src/channel/topfi.ts` und `src/stage.ts`.

## Am Code geprüft

Jede Aussage der Spec, auf die sich ein Task stützt, ist gegen `047e07c` geprüft. Sieben Stellen wichen ab und sind in der Spec berichtigt:

| Nr. | Spec sagte | Code | Folge |
|---|---|---|---|
| A1 | Der Prüfer wird aus `validConditionValue` aufgerufen | Die Funktion gibt nur wahr oder falsch zurück | Aufruf aus der Bedingungsschleife von `validateRule` (Task 1) |
| A2 | Formregeln aus `src/channel/helpers.ts` | `src/shared/` importiert nichts aus `src/channel/` | Der Prüfer hat die Regeln selbst, ein Test hält beide gleich (Task 1) |
| A3 | PR 1 ist ohne Oberfläche gefahrlos | `ConditionEditor.tsx` bietet jeden Operator aus dem Katalog an, unbekannte als „ist“ | Kleiner Schutz im Dashboard gehört in PR 1 (Task 2) |
| A4 | `force_person_id` geht wie `force_media_id` | `force_media_id` läuft über `resolveAlertTest`, nicht über `evaluate` | Eigener Weg mit Option an `evaluate` (Task 3) |
| A5 | „Zuletzt gespielt“ als Objekt, der älteste fällt heraus | Ziffernschlüssel ordnet JavaScript nach Zahlenwert | Liste von Paaren (Task 4) |
| A6 | `playedMedia` liest die Wahl ohne Änderung | Es reicht nur `media_id`, `name`, `kind` weiter | `personal` kommt dazu (Task 4) |
| A7 | Widget-Branch: 17 Commits; Konflikt in `target.ts`, `apply.ts`, `steps.ts`; Inventur der Routen | 23 Commits; `TargetState.provideMedia` gibt es schon; PR 1 hat keine neue Route | siehe „Rebase auf die Widgets“ |

Bestätigt und tragend: `plan = { ...decision.plan, … }` an beiden Stellen in `ingest.ts`, ein Feld im Plan von `evaluate` kommt also ohne Zutun in `event.plan`. `evaluateEvent` (`src/channel/evaluation.ts`) ist der einzige Aufruf von `evaluate` für Ereignisse. Testoptionen stehen in `event.opts` und werden bei wartender Auswertung von dort gelesen. `addConditionValues` lässt das Soll an `twitch.user_id` weg. Medien-IDs sind `AUTOINCREMENT` und werden nie neu vergeben, der Papierkorb ist ein Merkmal an derselben Zeile; Regelstände im Verlauf brauchen deshalb keine Medien in `ElementRefs`. `replayEvent` kopiert `render` ganz. `applyMediaChoice` ohne Wahl entfernt nur die Listen-Ebene.

## Verträge

### `src/shared/personal-media.ts` (neu, Task 1)

In sich geschlossen, für Server und Dashboard. Importiert nur aus `src/shared/`.

- Konstanten: Name des Operators, Liste der Regeltypen (`alertwerk.sub`), 100 Personen, 10 Videos.
- **Erkennen:** ob eine Bedingung die Tabelle ist (nur am Operator, nicht am Feld).
- **Lesen:** die Zeilen der ersten Tabelle einer Regel, duldsam. Eingabe sind beliebige `conditions`; unlesbare Zeilen und IDs fallen weg, nichts wirft. Alle Stellen außerhalb des Prüfers lesen die Tabelle nur hierüber (Auswertung, Verweise, „Benutzt von“, Import, Zurückholen).
- **Prüfen einer Bedingung:** Wert und Pfad hinein, höchstens ein Fehler heraus, mit den Codes der Tabelle in Spec „Validierung“. Wert kein Objekt oder `people` keine Liste: Code `value` am Wert.
- **Prüfen der Regel:** `multiple_personal_media` an `conditions.all`; `personal_media_unsupported_type` an `conditions.all[i].op`, wenn der Regeltyp nicht in der Liste steht oder `is_legacy_fallback` gesetzt ist.
- **Ziel-Ebene:** Alert-Dokument hinein, `{ layer_id, via: "list" | "layer" }` oder `null` heraus, nach der Tabelle in Spec „Ziel-Ebene“. `via: "list"` nur, wenn die Listen-Ebene vom Typ `video` ist; eine Liste an einer Bild-Ebene ergibt `null`, auch wenn daneben Video-Ebenen liegen. Fläche ist `w × h`, „oberste“ das größte `z`.
- **Video einer Ebene ersetzen:** Kopie des Dokuments, in der nur `media_id` dieser Ebene anders ist.

### Plan und `render` je Ereignis (Tasks 3 bis 5)

- `plan.personal_media = { user_id, media_ids, preload?, choice? }` wie in Spec „Je Ereignis“. `evaluate` setzt `user_id` und `media_ids`, sonst niemand. `preload` schreibt nur das Vorladen, `choice` nur die Auswahl.
- `render.media_choice` bekommt `personal: true`. `render.personal_media_issue` ist `"no_layer"` oder `"no_video"` und fehlt, sobald ein persönliches Video gewählt ist. Reihenfolge: erst die Ebene prüfen, dann die Videos.
- Wer `plan` oder `render` schreibt, liest die Spalte in derselben Transaktion neu und ändert nur seine Schlüssel. Parallel laufende Aktionen schreiben dieselben Spalten.

### `src/channel/personal-media.ts` (neu, Tasks 4 und 5)

Freie Funktionen, Kontext ist `MediaChoiceContext`, ergänzt um `readKv` und `writeKv`.

- **Stand lesen:** Plan und Alert-ID hinein. Heraus: nichts (kein `personal_media` oder kein Alert), ein Grund (`no_layer`, `no_video`) oder Person, Ziel-Ebene und die vorhandenen Videos in der Reihenfolge der Zeile. Vorhanden heißt: Art `video`, nicht im Papierkorb. Auswahl und Vorladen nutzen dieselbe Funktion.
- **Zuletzt gespielt:** lesen und merken, `kv`-Schlüssel `personal_media_last`, Form nach A5, höchstens 500 Paare. Unlesbarer Inhalt gilt als leer.
- **Wählen:** die Schritte 1 bis 5 in Spec „Auswahl“. Ergebnis für `chooseMedia`: entweder „Liste gilt“ oder die Wahl samt Ziel-Ebene. Die Wahl schreibt „zuletzt gespielt“ nicht.
- **Als gespielt merken:** erst im synchronen Abschnitt von `buildAndSendReservedAlert`, zusammen mit dem Schreiben von `render`, und nur, wenn die Szene die Ziel-Ebene enthält. Ein Video, das niemand sieht, zählt nicht für die Abwechslung. Während `prep` läuft kein Vorladen (`prefetchTarget`), und das nächste folgt erst nach diesem Schreiben; ein Vorschlag sieht also nie einen veralteten Stand.
- **Vorschlagen:** für das Vorladen, siehe Task 5.

`chooseMedia` gibt zusätzlich zur `choice` ein `replace` (`layer_id`, `media_id`) zurück. Genau eines von beiden ist bei einem persönlichen Video gesetzt: `choice` bei `via: "list"`, `replace` bei `via: "layer"` (Spec „Szene, Dauer, Zuschnitt, Stimme“). Bei einem persönlichen Video liest und schreibt `chooseMedia` weder `media_last_id` noch `media_next_id` und entfernt `plan.media_choice`.

### Test (Task 3)

- `POST …/test` nimmt `force_person_id` (Zeichenkette in Form einer Twitch-ID), nur zusammen mit `force_rule_id`, sonst `400 invalid_test_event`.
- `IngestOptions.forcePersonId`; `ingest` prüft sie gegen die Tabelle der gespeicherten Regel und meldet `force_person_mismatch`. Die Route antwortet `400 validation_failed`, Feld `force_person_id`, Code `not_in_table`.
- `EvaluateOptions.forcePersonId`: Bei erzwungener Regel mit übersprungenen Bedingungen trägt `evaluate` die Zeile dieser Person ein. Ohne die Option bleibt `plan.personal_media` weg.

### Verweise (Task 6)

- `ruleReferences` zählt die Medien der Tabelle unter `media`. `validateRuleReferences` meldet an `conditions.all[i].value.people[j].media_ids[k]` den Code `media_reference` (fehlt oder im Papierkorb) oder `media_kind` (kein Video).
- `src/channel/media-references.ts` (neu): die bisherige Methode `mediaReferences` als freie Funktion mit `sql` und `readKv`. Neu ist die Art `rule`: je Medium und Regel ein Eintrag `{ kind: "rule", id, name, people }`, `people` sind die Anzeigenamen der Zeilen mit diesem Medium in Tabellenreihenfolge.
- Detail eines Ereignisses (`GET /events/:seq`): `playback.media_choice.personal` und `playback.personal_media_issue`.

### Import und Zurückholen (Tasks 7 und 8)

- Import, in dieser Reihenfolge: erst `validateRule` auf dem unveränderten Entwurf, dann schreibt ein Helfer in `config-transfer.ts` die Medien-IDs der geprüften Tabelle über `mediaMap` um und gibt die Quell-IDs zurück, zuletzt die Verweisprüfung im Ziel. Der Helfer läuft nur für Regeln ohne Fehler und bereinigt nichts, was der Prüfer abgelehnt hätte. Nicht zugeordnete IDs entfallen aus der Zeile, die Person bleibt. Die Quell-IDs zählen zu `referencedMedia`; Nachfrage und Bestätigung laufen wie bei Alerts.
- Zurückholen: `RuleTargets` bekommt die Frage `provideMedia(id)` (Art des Mediums danach oder `null`). `recordAnswers` hält die Antwort fest, `connectRule` streicht jede ID, deren Antwort nicht `video` ist, und meldet `media_missing` mit dem letzten bekannten Namen. Die Bedingung bleibt immer, auch leer; die Regel bleibt eingeschaltet.

## Grenzfälle, die die Spec nicht ausschreibt

| Fall | Verhalten |
|---|---|
| Zeile mit leerem `media_ids` | Bedingung trifft zu, Plan trägt die leere Liste, `no_video` |
| Variante ohne Alert, Topfi übernimmt | `chooseMedia` läuft nicht, `render` bleibt ohne Grund |
| Zustellwiederholung, Video der `choice` inzwischen gelöscht | neue Wahl nach Schritt 3 und 4 |
| Zustellwiederholung, Alert hat inzwischen eine Liste bekommen oder verloren | `choice.media_id` bleibt, `via` und Ebene neu bestimmt |
| `preload` zeigt auf ein gelöschtes Video | zählt nicht; das Vorladen schlägt neu vor |
| Test mit `force_person_id` und Regel ohne Tabelle | `force_person_mismatch` |
| Test mit `force_person_id`, Auswertung wartet auf entfernte Werte | Option kommt aus `event.opts`, Ergebnis gleich |
| Ziel-Ebene ist im Zustand der Szene nicht sichtbar (etwa `neutral`) | Wahl bleibt im Plan, `render.media_choice` entfällt wie heute über die Ebenen-ID |
| Medien-ID zweimal in `referencedMedia` (Alert und Tabelle) | einmal in `missing_media` |
| Import: Video im Zielkanal hat denselben Namen, ist aber ein Bild | kein Treffer (Zuordnung nach Name, Art und Größe), das Video fehlt (`409`); `400 media_kind` nur, wenn die Datei das Medium selbst als Bild führt |
| Zurückholen: geschützter Stand, ID gestrichen | Vorschau und geschriebene Regel sind gleich, auch nach erneutem Lesen aus dem Verlauf |

## Global Constraints

- Ein PR, `Refs #277` (das Issue schließt erst PR 2). **Agenten mergen nie, pushen nicht auf `main` und veröffentlichen kein Release.**
- Keine Migration, `SCHEMA_VERSION` und `SCHEMA_TOLERATED_VERSION` bleiben 17. Kein neues `hello.caps`, keine neue Route, keine neue öffentliche Methode des `ChannelObject`. Trifft das in einem Task doch nicht zu: stoppen und melden, denn dann gehört die Inventur in `tests/worker/changes-coverage.test.ts` dazu.
- Neue Logik steht in den neuen Modulen. In der Kette (`stage.ts`, `ingest.ts`, `evaluation.ts`, `admin.ts`) nur dünne Aufrufe. Keine Datei unter `src/channel*` erreicht 2.000 Zeilen; `admin.ts` (1.854, nach dem Rebase auf die Widgets rund 1.890) muss in diesem PR schrumpfen.
- Neue `…ForTest`-Methoden nur in `src/channel/test-hooks.ts`.
- Auswertung im Webhook-Pfad synchron und ohne Netzwerk. Die Tabelle steht nie in der Entscheidungsspur.
- Regeln ohne Tabelle verhalten sich wie zuvor. Jeder Task lässt die vorhandenen Tests unverändert grün; muss ein vorhandener Test angepasst werden, steht der Grund im Commit.
- Neue Tests stehen in neuen Dateien `tests/worker/personal-media-*.test.ts`, nicht in den großen Sammeldateien. Vorbilder für Aufbau und Helfer stehen je Task dabei.
- Das Repo ist öffentlich: erfundene Namen (`person_a`), kurze IDs (`1001`), keine Ziffernfolgen ab sechs Stellen.
- Je Task: Tests schreiben und rot sehen, umsetzen, grün, `pnpm typecheck`, `pnpm lint`, Commit. `pnpm typecheck` ist nach jedem Task grün.

## Reihenfolge und Modelle

| Task | Inhalt | Modell | Braucht | Parallel möglich mit |
|---|---|---|---|---|
| 1 | Vokabular, Prüfer, Ziel-Ebene | Sonnet | – | – |
| 2 | Schutz im Dashboard | Sonnet | 1 | 3 bis 8 |
| 3 | Auswertung, Plan, Test mit Person | Sonnet | 1 | 2 |
| 4 | Auswahl und Szene | **Opus** | 3 | 2 |
| 5 | Vorladen | **Opus** | 4 | 2, 6, 7, 8 |
| 6 | Verweise, Löschschutz, „Benutzt von“ | Sonnet | 1, 4 | 2, 5 |
| 7 | Export und Import | Sonnet | 6 | 2, 5, 8 |
| 8 | Zurückholen | **Opus** | 6 | 2, 5, 7 |
| 9 | Doku | Sonnet | 1 bis 8 | – |
| 10 | Abschluss | Opus, Codex Sol | 9 | – |

Einfachster Ablauf: 1 → 2 → 3 → 4 → 5 → 6 → 7 → 8 → 9 → 10 nacheinander im selben Worktree. Parallel heißt: je eigener Worktree, die Dateien der genannten Tasks überschneiden sich nicht; lohnend ist das nur für 5 neben 6 und für 7 neben 8. `src/rules.ts` gehört nacheinander den Tasks 1 und 3, `src/channel/personal-media.ts` nacheinander 4 und 5, und alle Änderungen an `admin.ts` stehen in Task 6. Task 6 braucht Task 4 nur für das Detail im Event-Log (`playedMedia`). Zwei Tasks im selben Worktree laufen nie gleichzeitig.

Opus bei 4, 5 und 8, weil ein Fehler dort leise ist: ein falsch gezähltes Ende der Szene, ein Alarm in Dauerschleife durch einen unruhigen Vorlade-Schlüssel, eine Vorschau, die beim Schreiben anders auflöst.

### Task 1: Vokabular, Prüfer, Ziel-Ebene

**Files:** `src/shared/personal-media.ts` (neu), `src/shared/types.ts` (`ConditionOperator`), `src/shared/catalog.ts`, `src/rules.ts` (nur `validateRule`). Tests: `tests/worker/personal-media-shared.test.ts` (neu), Vorbild `tests/worker/rules.test.ts`.

Spec: „Vokabular“, „Validierung“, „Ziel-Ebene“. Der Operator steht nur an `twitch.user_id` von `alertwerk.sub` und von `channel.subscription.gift`, nicht an allen ID-Feldern. Bei `alertwerk.sub` gewinnt in `fieldsForRuleEvent` die spätere von zwei Beschreibungen.

- [ ] Tests Katalog: `fieldForCondition` kennt den Operator an genau diesen zwei Feldern und an keinem anderen Feld und Typ.
- [ ] Tests Prüfer über `validateRule`: jede Zeile der Tabelle in Spec „Validierung“ mit Code und Pfad; leere Tabelle und Person ohne Video sind gültig; zwei Tabellen; Geschenk-Regel; `is_legacy_fallback`; „Sonst“ bleibt `fallback_empty`; 13 Bedingungen samt Tabelle gültig, 14 nicht.
- [ ] Test A2: Für eine Reihe von Grenzwerten urteilen die Formregeln des Prüfers wie `isTwitchId`, `isLogin`, `isDisplayName`.
- [ ] Tests Lesen: unlesbare Bedingungen, Zeilen und IDs fallen weg, nichts wirft.
- [ ] Tests Ziel-Ebene: jede Zeile der Tabelle in Spec „Ziel-Ebene“, dazu Liste an Bild-Ebene neben einer Video-Ebene (`null`), Gleichstand der Fläche, keine hörbare Ebene. Ersetzen ändert nur die eine `media_id` und lässt das Eingabedokument unberührt.
- [ ] Umsetzen. Commit: `✨ feat(rules): Operator und Prüfer für Videos je Person`

Fertig, wenn `POST /rules` eine gültige Tabelle speichert und jede ungültige mit Pfad ablehnt. Die Regel greift danach noch nie (kein Zweig in der Auswertung); das ist der sichere Zwischenstand.

### Task 2: Schutz im Dashboard

**Files:** `src/dashboard/rules/ConditionEditor.tsx`, `src/dashboard/rules/ConditionsSection.tsx`, `src/dashboard/labels.ts`, `src/dashboard/rules/rule-summary.ts`, `src/dashboard/rules/rule-conditions.ts`, `src/dashboard/rules/rule-test-fields.ts`. Tests: `tests/dashboard/personal-media-guard.test.tsx` (neu), Vorbild `tests/dashboard/rules-section.test.tsx`.

Anlass ist A3. Kein neuer Abschnitt, keine neue Gestaltung, das ist PR 2.

- [ ] Tests: Der Operator steht an keinem Feld in der Auswahl, bei Sub- und bei Geschenk-Regeln. Eine über die API angelegte Tabelle erscheint als nur lesbare Zeile „Video je Person“ mit der Zahl der Personen, ohne Namen und IDs, ohne rohes JSON und **ohne „Bedingung entfernen“**: Der heutige Nur-Lese-Zweig in `ConditionEditor.tsx` bietet das Entfernen an, und ohne die Bedingung griffe die Regel für alle. Wer die Tabelle bis PR 2 loswerden will, löscht die Regel. Speichern der Regel schickt die Bedingung unverändert zurück (`rulePayload`). Regelzeile und Zusammenfassung zeigen denselben Text.
- [ ] Test: `ruleTestFields` überspringt die Bedingung wie `in_list`.
- [ ] Umsetzen. Commit: `✨ feat(rules): Videos je Person im Regel-Editor nur anzeigen`

Fertig, wenn sich über die Oberfläche keine Tabelle anlegen oder beschädigen lässt und `pnpm e2e` unverändert grün ist.

### Task 3: Auswertung, Plan, Test mit Person

**Files:** `src/rules.ts` (`conditionEvaluation`, `evaluate`, `EvaluateOptions`), `src/shared/types.ts` (`EventPlanSnapshot`, `IngestOptions`), `src/channel/evaluation.ts` (`evaluateEvent`), `src/channel/ingest.ts`, `src/index.ts` (Route `/test`). Tests: `tests/worker/personal-media-rules.test.ts` (neu, Vorbilder `rules.test.ts`, `gift-rules.test.ts`), `tests/worker/personal-media-test-route.test.ts` (neu, Vorbild die Fälle zu `force_media_id` in `index.test.ts`).

Spec: „Greifen“, „Verschenkte Subs“, „Varianten und Topfi“, „Test“. Verträge oben unter „Plan“ und „Test“.

- [ ] Tests `evaluate`: Person in der Tabelle trifft, sonst `miss` und die nächste Regel greift; anonymes Geschenk ohne und mit gesetzter ID trifft nie; gesperrte Person trifft (`blocked`); weitere Bedingung muss zusätzlich zutreffen; Pause endet mit `cooldown`, die nächste Regel wird nicht geprüft, und eine Person außerhalb der Tabelle berührt die Pause nicht; jede Variante trägt `plan.personal_media`; Zeile mit leerer Liste trifft.
- [ ] Test Spur: Sie nennt Feld und Operator, aber weder Tabelle noch fremde IDs, auch nicht nach `boundDecisionTrace`.
- [ ] Tests Geschenke: Sub-Regel mit Haken greift für die schenkende Person, ohne Haken wird sie nicht geprüft.
- [ ] Test Rückfall: Eine Bedingung mit unbekanntem Operator trifft nie (hält das Verhalten eines älteren Workers fest).
- [ ] Tests `ingest` und Route: `force_person_id` ohne `force_rule_id`, in falscher Form, mit Person außerhalb der Tabelle, mit Regel ohne Tabelle; gültig trägt der Plan die Zeile dieser Person, das Ereignis behält die künstliche `test-…`-ID. Ohne `force_person_id` hat der Plan einer erzwungenen Regel kein `personal_media`. Mit „Als Geschenk“ (Geschenk-Ereignis, Sub-Regel mit Haken) ebenso.
- [ ] Test wartende Auswertung: echter Sub einer eingetragenen Person, Regel mit Tabelle und einer entfernten Bedingung, deren Wert fehlt. Der Test weist erst `pending_eval` nach, danach trägt der gespeicherte Plan Person und Videos. Ein Test mit `force_rule_id` erreicht diesen Weg nicht, weil er die Bedingungen samt Abfrage überspringt; `force_person_id` ist über den sofortigen Weg abgesichert.
- [ ] Umsetzen. Commit: `✨ feat(rules): Regel greift nur für Personen der Tabelle`

Fertig, wenn ein Sub einer eingetragenen Person die Regel trifft und der gespeicherte Plan Person und Videos trägt. Der Alert spielt noch unverändert.

Konfliktstelle: Der Widget-Branch fügt in `src/index.ts` kurz hinter der Route `/test` drei Zeilen ein. Die Änderung dort bleibt bei einzelnen Zeilen neben `force_media_id`.

### Task 4: Auswahl und Szene (Opus)

**Files:** `src/channel/personal-media.ts` (neu), `src/channel/media-choice.ts` (`MediaChoiceContext`, `chooseMedia`, `playedMedia`), `src/channel/stage.ts` (`mediaChoiceContext`, `buildAndSendReservedAlert`, `prepareAlertScene`). Tests: `tests/worker/personal-media-choice.test.ts`, `tests/worker/personal-media-scene.test.ts` (beide neu; Vorbilder `media-choice.test.ts`, `voice-parts-stage.test.ts`, `media-trim-stage.test.ts`, für Topfi `topfi.test.ts`).

Spec: „Auswahl“, „Szene, Dauer, Zuschnitt, Stimme“, „Zuletzt gespielt“. Verträge oben. In `stage.ts` ändern sich nur drei Stellen: der Kontext bekommt `kv`, die Ebenen-ID fürs Event-Log kommt aus `choice` oder `replace`, und `prepareAlertScene` wendet `replace` auf das gespeicherte Dokument an, bevor `storedDoc` und `doc` daraus entstehen. Mit `replace` geht keine `MediaChoice` an die Szene.

- [ ] Tests Auswahl: zwei Videos, zwei Subs derselben Person ergeben zwei verschiedene; dasselbe, wenn der zweite Sub mit Priorität überholt; ein Video läuft jedes Mal; gelöschtes Video fällt aus der Wahl; alle gelöscht ergibt `no_video` und die Liste des Alerts gilt wie zuvor; Alert ohne Ziel-Ebene ergibt `no_layer`; Zustellwiederholung behält das Video; `preload` gilt nur, wenn es nicht das zuletzt gespielte ist.
- [ ] Tests Unberührtes: `media_last_id` und `media_next_id` des Alerts sind nach einem persönlichen Video unverändert; ein Aktionsergebnis, das zwischen Lesen und Schreiben in `plan` und `render` landet, bleibt erhalten; Replay ändert „zuletzt gespielt“ nicht und spielt die gespeicherte Szene.
- [ ] Tests „zuletzt gespielt“: gilt je Person über zwei Regeln; nach 501 Personen fehlt die älteste; unlesbarer `kv`-Inhalt stört nicht; eine gescheiterte Szene (`scene_build_failed`) zählt nicht.
- [ ] Test Abspielfolge bis zum Overlay, zwei Videos, dieselbe Person: sichtbar A, dann ein Ereignis, dessen Szene die Ziel-Ebene nicht zeigt (gesperrt, Ebene nur in `normal`), dann sichtbar. Das dritte zeigt nicht A.
- [ ] Tests Szene mit Liste und ohne: `exact` mit 2 s, 12 s und 41 s ergibt 2 s, 12 s und 30 s; feste Dauer bleibt; Zuschnitt des ersetzten Videos gilt.
- [ ] Test Szene ohne Liste, zwei Videos (2 s der Person, 12 s daneben), `tts.order` „Ansage davor, Nachricht danach“: `visual_ms` bleibt 12 s, beide Ebenen stehen in `video.ends`.
- [ ] Tests Zustand: gesperrte Person bekommt die Szene `neutral` mit ihrem Video; ist die Ziel-Ebene dort nicht sichtbar, fehlt `render.media_choice`.
- [ ] Test Topfi: Lehnt Topfi ab (`startLocalFallback`), läuft der Ersatz-Alert mit dem Video der Person; übernimmt Topfi, bleibt „zuletzt gespielt“ unverändert.
- [ ] Test öffentlicher Weg: `POST …/test` mit `force_rule_id` und `force_person_id` bis zur Nachricht ans Overlay. Die Szene zeigt ein Video der Person, das Ereignis trägt die künstliche ID, die Topfi-Hülle einer Topfi-Variante enthält die echte ID nicht (auch nicht über `opts`).
- [ ] Umsetzen. Commit: `✨ feat(stage): Alert mit dem Video der Person abspielen`

Fertig, wenn die Abnahmekriterien 2, 3, 4 (ohne Vorladen), 7, 8, 9 und 11 der Spec als Tests grün sind.

### Task 5: Vorladen (Opus)

**Files:** `src/channel/prefetch.ts`, `src/channel/personal-media.ts`. Test: `tests/worker/personal-media-prefetch.test.ts` (neu, Vorbild die Vorlade-Fälle in `media-choice.test.ts`).

Spec: „Vorladen“. Festlegungen dazu:

- Ein Vorschlag entsteht nur, wenn der Stand aus Task 4 Person, Ziel-Ebene und mindestens ein Video liefert und Topfi das Ereignis nicht mehr übernehmen kann. Dann reserviert das Vorladen keinen Eintrag der Medienliste.
- Rang: gültige `choice` des Plans, sonst vorhandener `preload`, sonst neue Wahl ohne das zuletzt gespielte. Nur die neue Wahl schreibt, und nur `preload`.
- Das Video steht an erster Stelle und wird ganz geladen, mit Zuschnitt-Start wie beim Listeneintrag. Die übrigen Medien kommen aus dem Dokument, wie die Szene es spielen wird (`choice` oder `replace` angewandt); das ersetzte Video der Ebene wird nicht geladen.
- `nextPrefetchKey` bleibt rein lesend und wirft nie. Es nennt `choice`, sonst `preload`, sonst wie heute, und prüft die Verfügbarkeit mit derselben Funktion wie der Vorschlag („Stand lesen“): Eine ID, deren Video fehlt oder im Papierkorb liegt, zählt im Schlüssel nicht. Nach einem Versuch ist der Schlüssel stabil: Ein zweiter Aufruf ohne Änderung der Warteschlange ergibt denselben Wert.
- Nur für Ereignisse mit `plan.personal_media` und wirksamem Stand: Kann Topfi noch übernehmen, gibt es keinen Vorschlag und keine Reservierung der Liste; die Medien des Dokuments werden nur angemeldet. **Ereignisse ohne Tabelle laden genau wie heute vor**, auch bei Topfi: Listeneintrag reservieren, erst anmelden, beim lokalen Ersatz ganz laden.

- [ ] Tests: Bei unveränderter Reihenfolge spielt die Auswahl das vorgeladene Video; der Vorschlag schreibt „zuletzt gespielt“ nicht und lässt `media_next_id` unberührt; überholt ein Ereignis derselben Person mit genau diesem Video, wählt die Auswahl neu.
- [ ] Tests Schlüssel, über `prefetchTarget` und nicht nur über `planNextPrefetch`: ein Vorladen je Stand der Warteschlange, kein zweiter Versuch und kein weiterer Alarm ohne Änderung; kaputter Plan wirft nicht. Zuordnung nach der Auswertung entfernt und das vorgeladene, ungeschnittene Video über die Löschroute in den Papierkorb gelegt: bei unverändertem Kopf genau eine weitere Vorlade-Nachricht mit dem Ersatzvideo.
- [ ] Test Bestand: Topfi-Regel ohne Tabelle, Ersatz-Alert mit Medienliste. Der reservierte Eintrag wird angemeldet und nach der Ablehnung gespielt, wie vor diesem PR.
- [ ] Tests: kein Vorschlag, solange Topfi übernehmen kann; kein Vorschlag bei `no_layer` und `no_video`, dort gilt die Liste wie heute; das Video steht auch bei mehr als zehn Medien an erster Stelle.
- [ ] Umsetzen. Commit: `✨ feat(stage): Video der Person vorladen`

### Task 6: Verweise, Löschschutz, „Benutzt von“

**Files:** `src/channel/media-references.ts` (neu), `src/channel/admin.ts`, `src/channel/changes/references.ts`, `src/channel/changes/lookup.ts`. Test: `tests/worker/personal-media-usage.test.ts` (neu, Vorbilder `media-file.test.ts`, `changes-media.test.ts`, `event-log.test.ts`).

Spec: „Löschen, Mediathek, Alerts“, „Verlauf“. Verträge oben unter „Verweise“. `admin.ts` verliert die Methode `mediaReferences` und ruft an den vier Stellen die freie Funktion; der Task endet mit weniger Zeilen in `admin.ts` als zuvor. Der Widget-Branch ändert `admin.ts` an anderen Stellen (Importblock, Zeilen um 350, 1.100 und ab 1.735); im Importblock eine eigene Zeile anfügen, keine vorhandene umbrechen.

- [ ] Tests Speichern: Tabelle mit unbekannter ID, mit Video im Papierkorb, mit Bild oder Ton wird mit Pfad und Code abgelehnt, bei `POST` und `PUT`; dasselbe über die Regelvorschau (`ruleFromDraft`).
- [ ] Tests Löschschutz: `DELETE /media/:id` für ein zugeordnetes Video antwortet `409 in_use` mit der Regel; nach dem Entfernen der Zeile oder Löschen der Regel gelingt es. Datei ersetzen ändert nichts an der Zuordnung.
- [ ] Tests „Benutzt von“: `GET /media` nennt die Regel einmal mit den Personen; dasselbe Video bei zwei Personen und in zwei Regeln; Video zugleich in einem Alert. Regeln ohne Tabelle und unlesbare Bedingungen stören nicht.
- [ ] Test Verlauf: `ruleReferences` meldet die Medien; mit Kanaldaten einer späteren Schemaversion wird eine Änderung, die ein Video aus der Tabelle nimmt, mit `delete_locked` abgelehnt, eine, die eines ergänzt, nicht.
- [ ] Test Event-Log: Nach einem gespielten persönlichen Video nennt das Detail `personal`, nach `no_layer` und `no_video` den Grund; die Zusammenfassung trägt den Namen des Videos.
- [ ] Test Regel über 64 KiB: `413 body_too_large`.
- [ ] Umsetzen. Commit: `✨ feat(media): Videos aus Personentabellen vor dem Löschen schützen`

### Task 7: Export und Import

**Files:** `src/channel/config-transfer.ts`, `src/channel/config-import.ts`. Test: `tests/worker/personal-media-transfer.test.ts` (neu, Vorbilder `config-transfer.test.ts`, `changes-import.test.ts`).

Spec: „Export“, „Import“. Die Logik steht im Helfer in `config-transfer.ts`. `applyImport` bekommt zwei kleine Stellen: den Aufruf beim Aufbau des Regelentwurfs und die Quell-IDs in `referencedMedia`. Der Widget-Branch fügt in derselben Funktion an mehreren Stellen ein; deshalb dort keine Zeilen verschieben oder umformatieren.

- [ ] Tests: Export enthält die Tabelle unverändert, `EXPORT_VERSION` bleibt 1. Import in einen Kanal mit anderen Medien-IDs schreibt die IDs um; die Regel greift danach und spielt das richtige Video.
- [ ] Tests fehlendes Video: ohne Bestätigung `409 missing_references` mit dem Video in `missing_media`, nichts geschrieben; mit Bestätigung entfällt die ID, die Person bleibt, auch als Zeile ohne Video; mit Bestätigung nur eines von zwei fehlenden bleibt es bei `409`.
- [ ] Tests Reihenfolge: Tabelle mit doppelter oder ungültiger Medien-ID oder unlesbarer Zeile wird mit Feldfehler abgelehnt und nichts geschrieben, auch wenn fehlende Verweise bestätigt sind.
- [ ] Tests: Zuordnung auf ein Bild gleichen Namens bricht mit `media_kind` ab; ein Video, das Alert und Tabelle nennen, steht einmal in `missing_media`; Import ohne Tabellen verhält sich wie zuvor; der Verlaufseintrag des Imports entsteht wie bisher.
- [ ] Umsetzen. Commit: `✨ feat(rules): Videos je Person beim Import zuordnen`

### Task 8: Zurückholen (Opus)

**Files:** `src/channel/changes/repair.ts` (`RuleTargets`, `connectRule`), `src/channel/changes/plan-rules.ts` (`recordAnswers`, Name des Mediums über `lastMediaName`). `target.ts`, `apply.ts` und `steps.ts` bleiben nach heutigem Stand unberührt (`TargetState.provideMedia` gibt es). Zeigt sich, dass eine davon doch geändert werden muss: so klein wie möglich und im Bericht nennen, der Widget-Branch ändert `target.ts` an einem Dutzend Stellen. Test: `tests/worker/personal-media-restore.test.ts` (neu, Vorbilder `changes-import-restore.test.ts`, `changes-plan.test.ts`, Helfer `restore-fixtures.ts`).

Spec: „Zurückholen“. Vertrag oben.

- [ ] Tests: gelöschte Regel mit Tabelle kommt samt Tabelle zurück; liegt ein Video im Papierkorb, kommt es mit zurück und steht als Schritt im Plan; ist das Medium vom Zurückholen ausgeschlossen, entfällt die ID.
- [ ] Test endgültig fehlendes Video: Die ID entfällt, der Plan meldet `media_missing` mit Namen, die Person bleibt, die Bedingung bleibt auch mit leerer Tabelle, die Regel bleibt eingeschaltet.
- [ ] Test Vorschau gleich Ergebnis: geschützter Regelstand mit einem Video im Papierkorb und einem endgültig fehlenden. Die Regel nach dem Anwenden gleicht der Vorschau; die gestrichene ID kehrt nicht zurück.
- [ ] Tests: Zurückholen einer früheren Fassung der Tabelle (Regel besteht noch) ersetzt die Zeilen; Regeln ohne Tabelle lösen wie zuvor auf; `rulePrint` zweier Stände mit gleicher Tabelle ist gleich.
- [ ] Umsetzen. Commit: `✨ feat(changes): Videos je Person beim Zurückholen prüfen`

### Task 9: Doku

**Files:** `AGENTS.md`, `docs/designs/persoenliche-videos.md`.

- [ ] `AGENTS.md`, Landkarte: `src/channel/personal-media.ts`, `src/channel/media-references.ts`, `src/shared/personal-media.ts`, je eine Zeile, zeitlos formuliert. Der Widget-Branch ergänzt dieselbe Liste; neue Zeilen ans Ende des jeweiligen Blocks.
- [ ] Spec: Wo die Umsetzung von ihr abweicht, die Spec berichtigen. Keine Nachträge in `alertwerk-spec.md` und `docs/api/`, die kommen mit PR 2.
- [ ] Commit: `📝 docs(rules): Module der persönlichen Videos in der Landkarte`

### Task 10: Abschluss

- [ ] Prüfbefehle aus `AGENTS.md`, alle im Worktree: `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm e2e` grün; `grep -rnE '[0-9]{6,}' src tests wrangler.jsonc .dev.vars.example` findet nichts Neues. Zeilen zählen: `wc -l src/channel.ts src/channel/*.ts src/channel/changes/*.ts`, keine Datei ab 2.000, `admin.ts` unter dem Ausgangswert.
- [ ] Opus-Review über das ganze Diff, mit diesen Fragen: Kann eine Regel mit Tabelle für jemanden greifen, der nicht darin steht (auch nach Import, Zurückholen, Rückfall, Bearbeiten im Dashboard)? Gibt es einen Weg, auf dem ein zugeordnetes Video in den Papierkorb kommt? Schreibt irgendetwas außer der Auswahl „zuletzt gespielt“ oder die Abwechslung der Medienliste? Kann `nextPrefetchKey` nach einem Versuch noch wechseln? Verlässt die echte ID bei einem Test Alertwerk? Steht die Tabelle irgendwo in Spur oder Log?
- [ ] `/codex:review --model gpt-6.2-sol` über den Branch, einmal. Widersprechen sich die beiden Reviews, entscheidet Fable über die strittigen Stellen.
- [ ] PR-Beschreibung vorbereiten (anlegen erst auf Wunsch des Nutzers): `Refs #277`, Hinweis auf die Lücke beim Rückfall (Spec „Migration und alte Seiten“), Hinweis, dass die Oberfläche mit PR 2 kommt.

## Rebase auf die Widgets

Dieser PR entsteht auf `main` und wird nach dem Merge von `feat/widgets-1-fundament` rebased. Erwartete Stellen, Stand 23 Commits:

| Datei | Widgets | Dieser PR | Vorsorge |
|---|---|---|---|
| `src/channel/admin.ts` | Importblock, Routen, rund +34 Zeilen | Importzeile, vier Aufrufe, Methode entfällt, Detail des Ereignisses | eigene Importzeile; nach dem Rebase Zeilen zählen |
| `src/channel/config-import.ts` | +119 Zeilen in `buildExport` und `applyImport` | zwei kleine Stellen in `applyImport` | Logik im Helfer in `config-transfer.ts` |
| `src/channel/config-transfer.ts` | eine Zeile (`EXPORT_KEYS`) | neuer Helfer am Dateiende | – |
| `src/index.ts` | Import und drei Zeilen hinter `/test` | einzelne Zeilen in der Prüfung von `/test` | nichts umbrechen |
| `src/channel/changes/target.ts` | ein Dutzend Stellen | nichts | Task 8 |
| `AGENTS.md` | Landkarte | drei Zeilen | Task 9 |
| `tests/worker/changes-coverage.test.ts`, `schema.ts`, Fixtures, `overlay-caps.ts`, `src/stage.ts` | geändert | nichts | – |

Nach dem Rebase laufen alle Prüfbefehle aus Task 10 noch einmal. Die Fixture `schema-18.json` der Widgets enthält keine Tabelle; das ist richtig so, die Bedingung ist Inhalt, kein Schema.

## Risiken

- **Auswertung in drei Wegen.** `evaluate` läuft sofort, verzögert nach entfernten Werten und in der Regelvorschau. Die Option für den Test muss alle erreichen; Task 3 testet den verzögerten Weg eigens.
- **Topfi und `opts`.** Die echte ID steht bei einem Test in `event.opts` und im Plan. Task 4 hält per Test fest, dass die Topfi-Hülle sie nicht enthält. Enthält sie sie doch, ist das ein Befund für den Nutzer, kein Anlass, `src/topfi.ts` in diesem PR zu ändern.
- **Dashboard zwischen PR 1 und PR 2.** Mit Task 2 zeigt es eine Tabelle nur an. Ein vor dem Deploy geöffneter Tab hat den alten Code und bietet an einer Tabelle noch „Bedingung entfernen“ an. Das braucht eine über die API angelegte Tabelle, einen alten Tab und einen ausdrücklichen Klick, und es gilt heute für jede Bedingung auf eine Person; eine Sperre im Server dafür ist bewusst nicht Teil dieses PRs. „Benutzt von“ nennt die Regel ohne Sprung, weil die Seite die Art `rule` noch nicht kennt.
- **Rückfall.** Wie in der Spec beschrieben; in diesem PR nicht zu schließen.
