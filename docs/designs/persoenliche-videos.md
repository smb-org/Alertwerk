# Persönliche Videos: in der Regel je Person ein eigenes Video

Spec zu Issue #277. Sie ergänzt [alertwerk-spec.md](alertwerk-spec.md) (Abschnitte 2.3, 3.4, 4.1, 5.1, 7.1) und baut auf [medienliste-und-geschenke.md](medienliste-und-geschenke.md) auf.

**(F)** markiert eine Festlegung dieser Spec, die weder vom Nutzer noch im Issue vorgegeben ist.

## Ziel und Nicht-Ziele

Ziel:

- Eine Sub-Regel ordnet Personen ihre Videos zu. Eine neue Person ist eine neue Zeile: Name eintragen, Video wählen, speichern. Kein eigener Alert je Person.
- Der Alert der Regel bestimmt weiter Text, Farben, Stimme und Dauer. Nur das Video wird ausgetauscht.
- Raids und andere Ereignisse mit einer Person kommen später dazu, ohne das Datenmodell zu ändern.

Nicht-Ziele:

- Bilder, GIFs oder Sounds je Person. Teil 1 nimmt nur Videos **(F)**; gespeichert werden nur IDs, weitere Arten brauchen später keine Umstellung.
- Eigener Text, eigene Stimme oder eigener Alert je Person. „Eigener Text“ der Regel gilt für alle Personen gemeinsam.
- Hochladen im Regel-Editor. Der Upload bleibt in der Mediathek.
- Änderungen an `src/topfi.ts`, `src/channel/topfi.ts` und am Overlay (`src/stage.ts`).
- Der Umbau der Testwerte aus #274. Diese Spec benennt nur die Berührung.

## Entscheidungen im Überblick

| Frage | Entscheidung | Grund |
|---|---|---|
| Wo liegt die Zuordnung? | Als eine Bedingung in `rule.conditions.all` mit dem neuen Operator `personal_media` **(F)** | Keine Schemamigration, kein Umbau des Verlaufs; Spur, Markierung „Persönlich“ und die Warnung „Wird nie erreicht“ gelten ohne Zutun; ein älterer Worker lässt die Regel nie greifen statt für alle |
| Wann greift die Regel? | Wenn die ID der Person in der Tabelle steht, geprüft wie jede lokale Bedingung | Die ID steht im Ereignis, kein Netzwerk nötig |
| Welche Ebene wird ersetzt? | Die Video-Ebene mit Medienliste, sonst die hörbare Video-Ebene, sonst die größte **(F)** | Genau eine Wahl je Ereignis; die Regel lässt sich in einem Satz anzeigen |
| Wann wird das Video gewählt? | Direkt vor dem Abspielen, in `chooseMedia`. Das Vorladen macht nur einen Vorschlag **(F)** | Priorität und Topfi ändern die Reihenfolge noch; „nie zweimal hintereinander“ zählt mehr als ein sicher vorgeladenes Video |
| Wo steht „zuletzt gespielt“? | In `kv`, je Person für den ganzen Kanal **(F)** | Keine neue Tabelle; gilt auch über mehrere Regeln hinweg |
| Braucht das Overlay etwas Neues? | Nein | Der Server löst die Szene auf, die Seite bekommt nur eine andere Medien-URL |
| Grenzen | 100 Personen je Regel, 10 Videos je Person **(F)** | siehe [Grenzen](#grenzen) |

## Datenmodell

### Die Bedingung

Die Tabelle ist eine Bedingung auf dem Feld, das die Person des Ereignisses trägt. Bei Subs ist das `twitch.user_id`:

```json
{ "field": "twitch.user_id", "op": "personal_media",
  "value": { "people": [
    { "user_id": "1001", "login": "person_a", "display_name": "Person_A", "media_ids": [12, 15] },
    { "user_id": "1002", "login": "person_b", "display_name": "Person_B", "media_ids": [18] }
  ] } }
```

Warum dort und nicht als eigenes Feld oder eigene Spalte an der Regel:

- **Die Tabelle ist zuerst eine Bedingung.** „Greift nur, wenn die Person in der Tabelle steht“ ist genau das, was `conditionEvaluation` (`src/rules.ts`) für jede Bedingung entscheidet. `evaluate` braucht keinen Sonderweg, die Spur zeigt die Prüfung wie jede andere.
- **Nichts hält die Regel fälschlich für „ohne Bedingung“.** Das Dashboard und der Server lesen an vielen Stellen `conditions.all.length === 0` als „passt immer“ (`conditionsText` in `src/dashboard/rules/rule-line.ts`, `unreachableBecause` in `src/dashboard/rules/gift-rules-ui.ts`). Mit einem Feld neben `all` müsste jede dieser Stellen angepasst werden.
- **Keine Migration.** `conditions` ist schon eine JSON-Spalte, die der Verlauf als Ganzes sichert (`RECORD_KINDS.rule.json` in `src/channel/changes/state.ts`). Eine neue Spalte bräuchte Schemaversion, den ersten Eintrag in `STATE_UPGRADES` (`src/channel/changes/upgrade.ts`), ein Fixture und Änderungen an jedem `INSERT INTO rule`.
- **Sicherer Rückfall.** Ein älterer Worker mit demselben Schema kennt den Operator nicht; `conditionEvaluation` gibt dann `matches: false` zurück. Die Regel greift nie, und die allgemeine Regel darunter übernimmt. Mit einem Feld neben `all` griffe sie für alle.
- **Verweise aus Bedingungen gibt es schon.** `ruleReferences` (`src/channel/changes/references.ts`) liest `list_id` aus `in_list`. Medien kommen dort dazu.

Preis: Die Bedingung zählt zur Grenze von 13 Bedingungen einer Sub-Regel (`validateRule`), und das Dashboard muss sie aus der normalen Bedingungsliste heraushalten (siehe [Oberfläche](#oberfläche)).

### Vokabular

- `ConditionOperator` (`src/shared/types.ts`) bekommt `personal_media`. `src/shared/catalog.ts` bleibt das einzige Vokabular: Der Operator steht dort an `twitch.user_id` von `alertwerk.sub` und von `channel.subscription.gift`, nicht in `operatorsByType.id`. Das zweite braucht der Haken „Gilt auch für verschenkte Subs“, weil `conditionEvaluation` das Feld über den Typ des Ereignisses nachschlägt. Bei `alertwerk.sub` entsteht das Feld in `fieldsForRuleEvent` aus zwei Beschreibungen (`channel.subscribe` und `channel.subscription.message`), die spätere gewinnt; der Operator muss an der wirksamen stehen.
- Die Operator-Auswahl des Dashboards liest `descriptor.operators` aus dem Katalog (`ConditionEditor.tsx`). Der Operator erschiene dort also sofort, als „ist“. Deshalb hält schon PR 1 ihn aus der Auswahl heraus und zeigt eine vorhandene Bedingung nur lesend.
- In welchen Regeltypen die Bedingung gespeichert werden darf, sagt eine Liste in einem neuen Modul `src/shared/personal-media.ts`. Teil 1: nur `alertwerk.sub`. Eine Geschenk-Regel mit der Bedingung wird abgelehnt (`personal_media_unsupported_type`).
- **Später Raids:** Operator im Katalog an `twitch.from_broadcaster_user_id` ergänzen, `channel.raid` in die Liste aufnehmen, Abschnitt im Regel-Editor für den Typ einblenden. Modell, Auswahl und Abspielen bleiben gleich.

### Validierung

Ein eigener Prüfer in `src/shared/personal-media.ts`, aufgerufen aus der Bedingungsschleife von `validateRule` (`src/rules.ts`). `validConditionValue` gibt nur wahr oder falsch zurück und kann keinen Pfad tragen. Fehler tragen den Pfad bis zur Zeile, etwa `conditions.all[2].value.people[4].media_ids`.

| Regel | Code |
|---|---|
| Höchstens eine solche Bedingung je Regel | `multiple_personal_media` |
| Nur in Regeltypen der Liste, nie mit `is_legacy_fallback` | `personal_media_unsupported_type` |
| `value` hat nur `people`, eine Person nur die vier Schlüssel | `unknown_key` |
| 0 bis 100 Personen | `too_many` |
| `user_id`, `login`, `display_name` wie bei Listenmitgliedern (`isTwitchId`, `isLogin`, `isDisplayName` in `src/channel/helpers.ts`). `src/shared/` importiert nichts aus `src/channel/`; der Prüfer hat dieselben Formregeln selbst, ein Test hält beide gleich | `member` |
| Jede `user_id` nur einmal | `duplicate` |
| 0 bis 10 verschiedene Medien-IDs je Person, positive ganze Zahlen | `too_many`, `duplicate`, `reference` |

Dazu kommt die Verweisprüfung in `validateRuleReferences` (`src/channel/changes/lookup.ts`), die beim Speichern, Importieren und Zurückholen läuft: Jede ID muss ein vorhandenes Video sein, das nicht im Papierkorb liegt (`ReferenceLookup.mediaKind`). Sonst `media_reference` oder `media_kind`.

Eine leere Tabelle und eine Person ohne Video sind gültig **(F)**. Beides entsteht, wenn Import oder Zurückholen ein verlorenes Video entfernen, und darf die Regel nicht ungültig machen. Die leere Tabelle greift nie. Der Editor selbst speichert keine Zeile ohne Video.

„Sonst“ kann die Bedingung nicht tragen: `validateRule` lehnt Bedingungen an `is_fallback` schon ab (`fallback_empty`).

### Größe

Eine Zeile braucht meist rund 120 Byte, im äußersten Fall rund 300. 100 Personen sind also 12 bis 30 KiB.

- `POST /rules` und `PUT /rules/:id` nehmen 64 KiB für die ganze Regel an (`src/channel/admin.ts`). Eine volle Tabelle zusammen mit sehr langen übrigen Bedingungen kann darüber liegen. Dann antwortet der Server wie heute mit `413 body_too_large`, und der Editor sagt: „Die Regel ist zu groß. Verteile die Personen auf zwei Regeln.“ Die Grenze bleibt **(F)**.
- Der Import nimmt 8 MiB an (`IMPORT_MAX_BYTES`). Ein Kanal nahe allen Grenzen kann die schon heute überschreiten (100 Alerts zu je 72 KiB); Tabellen verschärfen das um höchstens 30 KiB je Regel. Diese Spec ändert daran nichts.
- Der Verlauf sichert bei jeder Änderung den Stand davor; bei 100 MiB Platz (`CHANGE_STATE_LIMIT_BYTES`) fällt das nicht ins Gewicht.
- In die Entscheidungsspur kommt die Tabelle nicht: `addConditionValues` lässt das Soll bei Feldern mit Personenbezug weg (`isPersonalField`).

### Je Ereignis

- `plan.personal_media: { user_id, media_ids, preload?, choice? }`. `evaluate` trägt Person und Videos beim Treffer ein, aus der Zeile, deren `user_id` der Wert des Feldes ist. Das ist der Stand beim Auswerten: Wer die Tabelle danach ändert, ändert wartende Ereignisse nicht, wie bei den Aktionen im Plan.
- `preload` ist die ID, die das Vorladen vorgeschlagen hat. `choice: { alert_id, layer_id, media_id }` ist die verbindliche Wahl, gesetzt erst vor dem Abspielen.
- `render.media_choice: { media_id, name, kind: "video", personal: true }` ist der Stand für das Event-Log. `summaryWithMedia` (`src/channel/media-choice.ts`) liest ihn ohne Änderung; die Zusammenfassung heißt dann etwa „Sub-Alerts · a-1.mp4“. `playedMedia` reicht heute nur `media_id`, `name` und `kind` weiter und bekommt `personal` dazu, sonst fehlt das Merkmal im Detail des Event-Logs.
- Läuft kein persönliches Video, obwohl die Regel gegriffen hat, steht der Grund in `render` (`personal_media_issue: "no_video" | "no_layer"`). Das Detail im Event-Log zeigt dazu einen Satz.

### Zuletzt gespielt

`kv`-Schlüssel `personal_media_last`: eine Liste von Paaren `[user_id, media_id]`, die zuletzt gespielte Person am Ende, höchstens 500 Einträge, der älteste fällt heraus **(F)**. Ein Objekt taugt dafür nicht: Twitch-IDs sind Ziffernfolgen, und solche Schlüssel ordnet JavaScript nach ihrem Zahlenwert, nicht nach dem Einfügen. Ein verlorener Eintrag kostet höchstens eine Wiederholung. Der Schlüssel gehört weder zu Export noch Verlauf.

### Migration und alte Seiten

- Keine Schemamigration, `SCHEMA_VERSION` bleibt.
- Gespeicherte Regeln und Stände im Verlauf ohne die Bedingung bleiben, wie sie sind.
- Schon geöffnete Overlay-Seiten brauchen kein Neuladen: Die Szene hat dasselbe Format, `hello.caps` bekommt nichts Neues.
- Ein schon geöffnetes Dashboard mit altem Code zeigt die Bedingung als unbekannt und schickt sie beim Speichern unverändert zurück (`rulePayload` in `src/dashboard/rules/rule-draft.ts`).
- Rückfall auf einen älteren Worker mit derselben Schemaversion: Die Regel greift nie, lässt sich dort nicht speichern (`operator`), und ein Export mit der Bedingung lässt sich dort nicht importieren. Ein Worker, dessen `SCHEMA_TOLERATED_VERSION` unter der des Kanals liegt, öffnet den Kanal gar nicht.
- **Lücke beim Rückfall:** Der ältere Worker kennt die Verweise aus Tabellen nicht und lässt ein nur dort zugeordnetes Video löschen. Weil die Schemaversion gleich bleibt, sperrt ihn auch `runsOnNewerSchema` nicht. Das Video liegt dann 30 Tage im Papierkorb; endgültig weg ist es erst danach oder wenn Besitzer oder Super-Admin den Papierkorb von Hand leeren. Der Schaden braucht also einen Rückfall, in dieser Zeit das Löschen genau eines zugeordneten Videos und 30 Tage ohne Zurückholen. Dafür lohnt keine Vorversion und keine Schemaversion **(F)**. Die Absicherung: Nach der Rückkehr zeigt der Editor an der Zeile „Video liegt im Papierkorb“ mit „Zurückholen“ (siehe [Löschen](#löschen-mediathek-alerts)), und die PR-Beschreibung nennt die Lücke als Hinweis für einen Rückfall.

## Auswertung

### Greifen

`conditionEvaluation` bekommt einen Zweig für `personal_media`: Die Bedingung trifft zu, wenn der Wert des Feldes eine Zeichenkette ist und eine Zeile mit dieser `user_id` in der Tabelle steht. Das Feld ist lokal (`source: "local"`), die Prüfung läuft synchron im Webhook-Pfad und im selben Durchlauf wie alle anderen lokalen Bedingungen. `ruleNeedsRemote` bleibt unberührt.

- **Person nicht in der Tabelle:** Die Regel ist ein `miss`, Alertwerk prüft die nächste. Der Cooldown der Regel wird nicht berührt, weil er erst nach den Bedingungen geprüft wird.
- **Cooldown aktiv:** Wie heute endet die Auswertung mit `cooldown`. Die nächste Regel wird **nicht** geprüft. Wer einer Person bei jedem Sub ihr Video zeigen will, lässt die Pause der Regel aus.
- **Anonymes Ereignis:** Mit `is_anonymous: true` trifft die Bedingung nie zu, auch wenn `user_id` trotzdem gesetzt ist. `parseEvent` (`src/events.ts`) lässt ein anonymes Geschenk mit ID durch, deshalb prüft der Zweig das Merkmal selbst und verlässt sich nicht auf eine fehlende ID.
- **Gesperrte Person** (Sperrliste oder Sperrbegriff im Namen): Die Regel greift wie jede andere persönliche Regel, die Szene läuft im Zustand `neutral` **(F)**. Das Video ist vom Streamer gewählt, nicht von der Person; die Sperre schützt vor Name, Avatar und Nachricht, und die bleiben verborgen. Ist die Ziel-Ebene im Zustand `neutral` nicht sichtbar, läuft das Video nicht. Wer das nicht will, ergänzt die Bedingung „Auf Sperrliste: nein“. Entschieden, siehe [Offene Fragen](#offene-fragen).
- **Weitere Bedingungen** der Regel gelten zusätzlich (alle müssen zutreffen), etwa „Neuer Sub“.
- **Person in zwei Regeln:** Die obere gewinnt, wie immer.

### Verschenkte Subs

Mit dem Haken „Gilt auch für verschenkte Subs“ steht die Regel in der Prüfliste der Geschenke (`mergeGiftRules`, `src/shared/gift-rules.ts`). Dort ist `twitch.user_id` die schenkende Person. Ohne Haken wird die Regel bei Geschenken gar nicht geprüft. Beschenkte bleiben stumm wie bisher.

### Varianten und Topfi

- Die Tabelle gilt für die ganze Regel. In jeder Variante, die einen Alert spielt, läuft das Video der Person in diesem Alert.
- Variante „Topfi spricht“: Übernimmt Topfi, spielt lokal nichts, also auch kein persönliches Video. Lehnt Topfi ab, läuft der Ersatz-Alert mit dem Video der Person. `alertIdFromPlan` liefert dafür schon den Ersatz-Alert.
- Variante „Nichts abspielen“: Es läuft kein Video.

## Abspielen

### Ziel-Ebene

Eine freie Funktion in `src/shared/personal-media.ts` bestimmt aus dem Alert-Dokument die Ebene, deren Video ersetzt wird. Server und Dashboard nutzen dieselbe.

| Alert hat | Ziel-Ebene | Editor sagt an der Regel |
|---|---|---|
| eine Medienliste an einer Video-Ebene | diese Ebene | „Das Video der Person läuft statt der Medienliste von ‚Sub-Alerts‘.“ |
| eine Medienliste nur aus Bildern (Bild-Ebene) | keine | Warnung: „Die Medienliste von ‚Sub-Alerts‘ liegt auf einer Bild-Ebene. Das Video der Person kann dort nicht laufen, der Alert spielt unverändert.“ **(F)** |
| keine Liste, eine Video-Ebene | diese Ebene | „Das Video der Person läuft statt ‚jubel.webm‘.“ |
| keine Liste, mehrere Video-Ebenen | die hörbare (höchstens eine erlaubt, `multiple_audible_videos` in `src/shared/compose.ts`); ist keine hörbar, die mit der größten Fläche, bei Gleichstand die oberste | „… statt des Videos der Ebene ‚Hauptvideo‘.“ |
| nur Bilder oder gar kein Medium | keine | Warnung: „‚Sub-Alerts‘ hat keine Video-Ebene. Das Video der Person kann dort nicht laufen, der Alert spielt unverändert.“ |

- Hat der Alert eine Medienliste, kommt nur deren Ebene in Frage. So gibt es je Ereignis nie zwei Wahlen.
- Ohne Liste kommen zuerst nur die Video-Ebenen in Frage, die im Zustand `normal` sichtbar sind, und nur wenn es keine solche gibt, alle. Sonst träfe die Wahl bei einem Alert mit eigenen Ebenen für gesperrte Personen eine Ebene, die in der normalen Szene fehlt.
- Ist die Ziel-Ebene im Zustand `normal` nicht sichtbar, bleibt sie das Ziel, das Video ist dann aber nur bei gesperrten Personen zu sehen. Der Editor warnt: „Die Ebene ‚Hauptvideo‘ ist im normalen Alert nicht zu sehen. Das Video der Person kann dort nicht laufen, der Alert spielt unverändert.“ **(F)**
- Eine Bild-Ebene wird nicht zur Video-Ebene gemacht **(F)**: `applyMediaChoice` gäbe ihr weder Ton noch Wiederholung, ein stummes persönliches Video wäre eine Überraschung.
- Ohne Ziel-Ebene speichert die Regel trotzdem. Der Alert kann sich jederzeit ändern, die Laufzeit muss den Fall ohnehin tragen. Dann spielt der Alert unverändert, mit seiner eigenen Medienwahl, und das Event-Log nennt den Grund.
- Ton, Wiederholung, Position, Größe, Animation und Zustände kommen von der Ebene. Ist sie stumm, sagt der Editor: „Die Ebene ‚Hauptvideo‘ ist stumm. Das Video der Person läuft ohne Ton.“

### Auswahl

Ein eigenes Modul `src/channel/personal-media.ts` mit freien Funktionen und dem Kontext von `MediaChoiceContext`; `kv` liest und schreibt es über dessen `sql`. `chooseMedia` (`src/channel/media-choice.ts`) ruft es in seiner Transaktion zuerst auf:

1. Kein `plan.personal_media`, keine Ziel-Ebene oder kein vorhandenes Video der Person (nicht im Papierkorb, Art `video`): Es gilt die Medienliste des Alerts wie bisher. Der Grund kommt in `render`, und eine `choice` aus einem früheren Versuch entfällt aus dem Plan.
2. Steht schon eine `choice` für denselben Alert im Plan und ist ihr Video vorhanden, gilt sie weiter, wenn das Ereignis schon einmal gesendet wurde (Zustellwiederholung, `delivery_attempts` größer 0). Kam es vor dem Senden zurück in die Warteschlange, etwa weil das Overlay während der Vorbereitung wechselte, zählt die `choice` wie ein Vorschlag: nur, wenn sie nicht das zuletzt gespielte Video der Person ist. Die Ebene wird neu bestimmt, sie kann inzwischen ersetzt worden sein.
3. Sonst gilt der Vorschlag `preload`, wenn er vorhanden und nicht das zuletzt gespielte Video der Person ist.
4. Sonst gleichverteilt unter den vorhandenen Videos der Person, ohne das zuletzt gespielte. Bei nur einem entfällt der Ausschluss.
5. `choice` in `plan` und `media_choice` in `render` schreiben. `plan.media_choice` der Liste entfällt.
6. „Zuletzt gespielt“ schreibt erst die Zustellung, im selben synchronen Abschnitt wie `render` (`buildAndSendReservedAlert`), und nur, wenn die Szene die Ziel-Ebene enthält. Ein Video in einer Ebene, die der Zustand der Szene ausblendet, hat niemand gesehen und zählt nicht.

„Zuletzt gespielt“ wird nur dort geschrieben, nie beim Vorladen und nie schon bei der Wahl. Während ein Alert vorbereitet wird, läuft kein Vorladen (`prefetchTarget`), ein Vorschlag sieht also keinen veralteten Stand. Damit folgt für eine Person in der tatsächlichen Abspielfolge nie dasselbe Video auf sich selbst, auch wenn ein Ereignis mit Priorität überholt.

- **Die Medienliste bleibt unberührt:** `media_last_id` und `media_next_id` des Alerts werden nicht gelesen und nicht geschrieben.
- **Zustellwiederholung:** derselbe Eintrag, wie bei der Liste.
- **Replay:** spielt die gespeicherte Szene, ändert nichts. Ist das Video inzwischen gelöscht, fehlt es im Replay, und das Log nennt es weiter; so ist es bei der Medienliste heute auch (`replayEvent`, `src/channel/admin.ts`).
- **Regeltest:** durchläuft dieselben Schritte und zählt für „zuletzt gespielt“, wie ein zufälliger Test bei der Liste. Der Alert-Test im Alert-Editor (`force_alert_id`) läuft ohne Regel und kennt keine Person.
- **Maßgeblich ist der Stand beim Wählen.** Wird das Video in den Sekunden danach gelöscht, fehlt es für dieses Mal, der Rest des Alerts läuft.
- Der Zufall kommt aus `ctx.random` und ist für Tests austauschbar.

### Szene, Dauer, Zuschnitt, Stimme

Wie die Wahl in die Szene kommt, hängt an der Medienliste:

- **Alert mit Liste:** Die Wahl geht als `MediaChoice` (`layer_id`, `media_id`, `kind: "video"`) an `prepareAlertScene` (`src/channel/stage.ts`), genau wie ein Listeneintrag. `applyMediaChoice`, `exactVisual` und der Sprachablauf rechnen damit wie heute.
- **Alert ohne Liste:** Das Video wird im Dokument ersetzt (`media_id` der Ziel-Ebene), und es wird **keine** `MediaChoice` weitergegeben. Dieses Dokument ist `storedDoc` und `doc` der Szene (`AlertSceneInput`, `src/channel/scene-media.ts`). Der Grund: Eine `MediaChoice` heißt überall „dieser Eintrag entscheidet allein“. `sceneVideo` und `voicePartsTiming` (`src/shared/voice-parts-plan.ts`) ließen dann die übrigen Video-Ebenen aus Ende und Mindestlänge fallen; ein zweites, längeres Video würde vorzeitig angehalten. Ohne `MediaChoice` zählen alle Video-Ebenen wie bei einem Alert, der so gespeichert wurde.
- Die Ziel-Ebene wird für das Event-Log getrennt geführt (heute `choiceLayerId` in `buildAndSendReservedAlert`), damit `render.media_choice` entfällt, wenn die Szene die Ebene nicht zeigt.

| Dauer des Alerts | Mit dem Video der Person |
|---|---|
| „so lang wie das Video“ (`duration.exact`) | genau seine Länge, höchstens 30 s; andere Video-Ebenen zählen wie heute mit, wenn der Alert keine Liste hat |
| „nach Medien“ ohne `exact` | längstes sichtbares Video zwischen Mindest- und Höchstdauer (`resolveDuration`) |
| feste Dauer | die feste Dauer; ein längeres Video wird abgeschnitten, ein kürzeres endet vorher oder wiederholt sich nach Einstellung der Ebene |

Bei fester Dauer sagt der Editor an der Regel: „‚Sub-Alerts‘ läuft fest 8 s. Längere Videos werden abgeschnitten.“

- **Zuschnitt** gehört zum Medium (`trim_start_ms`, `trim_end_ms`). `readSceneMedia` liest ihn für das ersetzte Video, es läuft also in seinem eigenen Ausschnitt.
- **Sprachablauf (`tts.order`):** Die Anker hängen an den Ebenen „des Videos“ (`isVideoLayer`, `src/shared/voice-parts.ts`), nicht am Medium. `sceneVideo` liest die Länge über `media_id` der Ebene, rechnet also mit dem ersetzten Video. Mit mehreren Video-Ebenen ohne Liste bestimmen alle gemeinsam das Ende, wie oben beschrieben.
- **Frist:** unverändert aus der Szene (`sceneDeadlineMs`).

### Vorladen

Das Vorladen ist ein Vorschlag, keine Bindung **(F)**. `planNextPrefetch` (`src/channel/prefetch.ts`) wählt für den Kopf der Warteschlange ein Video der Person, das nicht ihr zuletzt gespieltes ist, schreibt es als `preload` in den Plan und lädt es ganz vor. Es steht an erster Stelle, damit die Grenze von zehn Medien es nie verdrängt.

- Beim Abspielen gilt der Vorschlag nur, wenn er dann noch nicht das zuletzt gespielte Video der Person ist (Schritt 3 der [Auswahl](#auswahl)). Hat ein Ereignis derselben Person überholt und genau dieses Video gespielt, wird neu gewählt. Das neue Video ist dann nicht vorgeladen und lädt beim Start, mit der Startreserve von 2 s bei „so lang wie das Video“. Die Abwechslung geht vor.
- Steht schon eine `choice` für den Alert (aus einem früheren Versuch) oder ein `preload` im Plan und ist das Video vorhanden, wird genau dieses vorgeladen. `nextPrefetchKey` nimmt ihn auf, mit derselben Prüfung auf Vorhandensein wie der Vorschlag: Liegt das Video inzwischen im Papierkorb, ändert sich der Schlüssel, und das Ersatzvideo wird vorgeladen; `prefetchOnce` (`src/channel/stage.ts`) liest den Schlüssel nach dem Versuch schon neu, es bleibt bei einem Vorladen je Stand der Warteschlange.
- Solange Topfi das Ereignis noch übernehmen kann (`topfiPending`), gibt es keinen Vorschlag. Die Medien des Alert-Dokuments werden dann nur angemeldet, ohne ganz zu laden; hat der Alert eine Medienliste, entfällt deren Ebene, und kein Listeneintrag wird reserviert. Das gilt nur für Ereignisse, bei denen ein Video der Person laufen kann; alle anderen laden vor wie bisher, samt Reservierung des Listeneintrags.
- **Topfi-Ersatz:** `startLocalFallback` (`src/channel/topfi.ts`) setzt das Ereignis direkt auf Abspielen, an der Warteschlange und damit am Vorladen vorbei. Das Video der Person wird dann erst in `chooseMedia` gewählt und lädt beim Start. Das gilt heute genauso für den Listeneintrag eines Ersatz-Alerts.

## Löschen, Mediathek, Alerts

- **Löschschutz:** `mediaReferences` (`src/channel/media-references.ts`) zählt Videos aus Tabellen mit, Art `rule`, mit den Anzeigenamen der Zeilen in `people`. `DELETE /media/:id` antwortet dann `409 in_use` mit der Regel in `used_by`. Ein zugeordnetes Video kommt also gar nicht erst in den Papierkorb.
- **„Benutzt von“** in den Medien nennt die Regel und die Person, etwa „Regel ‚Persönliche Videos‘ · Person_A“, und springt zur Regel. Bei mehreren Personen derselben Regel steht die Regel einmal mit „3 Personen“.
- **Trotzdem fehlend** (nach Import mit fehlenden Medien, nach dem Zurückholen, nach einem Rückfall): Die Zeile bleibt. Liegt das Video im Papierkorb, zeigt der Editor „Video liegt im Papierkorb“ mit „Zurückholen“ (`POST /media/:id/restore`); ist es endgültig weg, „Video fehlt“ zum Abwählen. Hat die Person noch andere Videos, laufen die. Hat sie keines mehr, greift die Regel weiter und der Alert spielt unverändert; das Event-Log nennt den Grund.
- **Datei ersetzt** (`POST /media/:id/file`): ID, Name und Verwendung bleiben, nichts zu tun.
- **Alert gelöscht:** Der bestehende Ablauf stellt die Regel um (`planAlertReplacement`, `src/channel/alert-usage.ts`). Die Tabelle bleibt. Spielt keine Variante mehr einen Alert, sagt der Editor: „Diese Regel spielt keinen Alert. Die Videos laufen nicht.“
- **Regel gelöscht:** Die Verweise fallen weg, die Videos bleiben in der Mediathek.
- `mediaReferences` steht in einem eigenen Modul, damit `admin.ts` unter 2.000 Zeilen bleibt.

## Verlauf, Zurückholen, Export, Import

**Personendaten.** ID, Login und Anzeigename stehen damit in der Regel, in ihren Ständen im Verlauf und im Export. Listen halten es heute genauso: Mitglieder stehen mit allen drei Angaben im Export (`buildExport`, `src/channel/config-import.ts`) und in den Ständen (`StoredListMember`, `src/channel/changes/state.ts`). Bedingungen mit Nutzer-IDs stehen ebenfalls schon in Regeln. Es kommt keine neue Art von Daten dazu, und der Export bleibt eine Datei des Kanals.

**Verlauf.** Die Tabelle ist Teil von `conditions` und damit von Stand und Fingerabdruck der Regel. Jede Änderung an ihr ist ein normaler Eintrag „Regel geändert“. `ruleReferences` meldet die Videos als Verweise der Art `media`; damit greift auf Kanaldaten einer späteren Version die Sperre für Änderungen, bei denen ein Verweis wegfiele (`losesReferences`).

In der Ansicht „Änderungen“ hat die Tabelle eine eigene Zeile „Video je Person“ **(F)**. Haben sich auch andere Bedingungen geändert, steht die Zeile „Bedingungen“ zusätzlich davor. Gezeigt werden nur die geänderten Personen, je Person eine eigene Zeile mit Name und Videos, höchstens fünf, danach „und 3 weitere“. Die Namen der Videos kommen aus der heutigen Mediathek; was dort nicht steht, heißt „Video Nr. 12“.

**Zurückholen.** Wie bei Alerts:

- Liegt ein Video der Tabelle im Papierkorb, kommt es mit zurück (der Weg über `need("media:…")` in `src/channel/changes/target.ts`).
- Ist es endgültig weg, im Zurückholen abgewählt oder kein Video, entfällt die ID aus der Zeile, und der Plan meldet `media_missing`. Der Satz dazu nennt beide Fälle: „Es ist endgültig gelöscht oder vom Zurückholen ausgenommen.“ Die Person bleibt, auch ohne Video. Die Bedingung bleibt immer, auch mit leerer Tabelle: Fiele sie weg, griffe die Regel für alle.
- Eine ungültige Tabelle in einem alten Stand wird nicht aufgeräumt. Die Regel lässt sich dann nicht zurückholen, ohne anderen Befund mit `old_format`.
- **Prüfen und Schreiben lösen gleich auf.** Ein geschützter Regelstand wird beim Schreiben neu aus dem Verlauf gelesen und über die festgehaltenen Antworten verbunden (`storedColumns` und `recordAnswers` in `src/channel/changes/plan-rules.ts`). Deshalb fragt die Regel ihre Medien über `RuleTargets` (`src/channel/changes/repair.ts`) ab, mit einer neuen Frage „gibt es dieses Medium danach?“, und `recordAnswers` hält die Antwort fest. Eine Reparatur nur in der Vorschau setzte beim Schreiben die gestrichene ID wieder ein.

**Export.** Die Bedingung geht mit `conditions` unverändert in den Export. `EXPORT_VERSION` bleibt 1.

**Import** (`applyImport`):

- Erst prüft `validateRule` die Tabelle, wie sie in der Datei steht. Danach werden ihre Medien-IDs wie die der Alerts über `mediaMap` umgeschrieben und zählen zu `referencedMedia`. Eine fehlerhafte Tabelle wird nie stillschweigend bereinigt.
- Fehlt ein Video im Zielkanal, steht es in `missing_media`, und der Import fragt nach (`409 missing_references`). Mit Bestätigung entfällt die ID, die Person bleibt.
- Die Verweisprüfung läuft danach wie für jede Regel.
- Zugeordnet wird wie bei Alerts nach Name, Art und Größe, der erste freie Treffer gewinnt. Zwei verschiedene Videos mit gleichem Namen und gleicher Bytezahl kann der Import deshalb vertauschen, in Tabellen ebenso wie heute in Ebenen und Medienlisten. Das bleibt so **(F)**; eine eindeutige Medienidentität wäre ein eigenes Vorhaben für den ganzen Import.

## Namen und Twitch

- **Eingabe:** der Twitch-Name (Login). Ein führendes `@` und Leerzeichen fallen weg, Großbuchstaben werden klein. Passt die Eingabe nicht zu einem Namen, wird Twitch nicht gefragt: „Ein Twitch-Name hat höchstens 25 Zeichen: Buchstaben, Ziffern und Unterstrich.“
- **Während der Abfrage** steht unter dem Feld „wird gesucht …“. Das Feld ist nur lesbar statt gesperrt, damit der Fokus bleibt; „Hinzufügen“ ist gesperrt. Kommt die Antwort, während der Nutzer schon in einem anderen Feld ist, bleibt der Fokus dort.
- **Auflösen:** eine neue lesende Route `GET /users/lookup` mit `login` oder bis zu 100 `ids`, Antwort `{ users: [{ user_id, login, display_name }], not_found: [...] }`. Sie nutzt `getUsersByLogins` und `getUsersByIds` (`src/channel/base.ts`), wie die Listen. Das ist Netzwerk in einer Verwaltungsroute, nicht im Webhook-Pfad. Die Route gehört in die Inventur in `tests/worker/changes-coverage.test.ts`.
- **Speichern:** Das Dashboard schickt ID, Login und Anzeigename; der Server prüft nur die Form, wie `addListMember` (`src/channel/lists.ts`) **(F)**.
- **Name nicht gefunden:** Die Zeile entsteht nicht. Unter dem Feld steht: „Kein Twitch-Konto mit dem Namen ‚…‘ gefunden.“
- **Twitch nicht erreichbar** (`502 helix_unavailable`): „Twitch antwortet gerade nicht. Der Name wurde nicht eingetragen.“ Der Name bleibt im Feld.
- **Person steht schon in der Tabelle:** Keine zweite Zeile. Der Fokus springt auf die vorhandene (außer der Nutzer ist während der Abfrage in ein anderes Feld gewechselt), dazu: „Person_A steht schon in der Tabelle.“ Ohne Abfrage gilt das nur bei einem Namen, den Twitch heute für diese Person bestätigt hat; sonst entscheidet die ID aus der Antwort.
- **Umbenennung:** Geprüft wird die ID, das Video läuft weiter. Beim Öffnen der Regel fragt der Editor die aktuellen Namen ab und zeigt sie; gespeichert werden sie mit dem nächsten Speichern **(F)**. Antwortet Twitch nicht, stehen die gespeicherten Namen da. Ein gelöschtes Konto bleibt als Zeile mit dem letzten Namen stehen.

## Grenzen

- **100 Personen je Regel.** So viele Werte erlaubt „ist eines von“ heute, so viele Konten fragt ein Helix-Aufruf ab, und die Regel bleibt unter 64 KiB. Wer mehr braucht, legt eine zweite Regel an.
- **10 Videos je Person.** Mehr Abwechslung braucht eine einzelne Person kaum; der Plan jedes Ereignisses trägt die IDs mit.
- Die Mediathek fasst 100 Dateien und 500 MB je Kanal (PRODUCT.md). Das begrenzt die Tabelle in der Praxis früher als diese Zahlen. Entschieden, siehe [Offene Fragen](#offene-fragen).

## Oberfläche

### Regel-Editor

Der Abschnitt „Video je Person“ steht im Satz-Editor zwischen „wenn“ und „dann“ (`RulesSection.tsx`), mit dem Wort „für“. Er erscheint bei Sub-Regeln, außer bei „Sonst“ und bei der Regel aus der Umstellung. Die Bedingung dahinter taucht in der Bedingungsliste (`ConditionsSection`, `ConditionEditor`) nicht auf und der Operator nicht in deren Auswahl. Trägt eine andere Regelart eine Tabelle, steht sie dort als nur lesbare Zeile ohne „Bedingung entfernen“. Für solche Regeln gibt es auch keine Auswahl „Person“ im Test, keine Auffrischung der Namen und keine Speichersperre.

```
wenn   Neuer Sub oder Verlängerung                      + Bedingung
für    Video je Person                                  3 Personen
       Person_A    a-1.mp4, a-2.mp4          [ Videos ]  [ × ]
       Person_B    b-1.mp4                   [ Videos ]  [ × ]
       Person_C    ! Video fehlt             [ Videos ]  [ × ]
       [ Twitch-Name                 ]  [ Hinzufügen ]
       Greift nur für diese Personen. Alle anderen prüft Alertwerk
       mit der nächsten Regel.
dann   Alert abspielen   [ Sub-Alerts ▾ ]
       Das Video der Person läuft statt der Medienliste von „Sub-Alerts“.
```

Ablauf für eine neue Person:

1. Name ins Feld, Enter. Alertwerk fragt Twitch; unter dem Feld steht so lange „wird gesucht …“.
2. Die Zeile erscheint, und die Videoauswahl öffnet sich sofort.
3. Videos anhaken, „Übernehmen“ (Enter). Der Fokus geht zurück ins Namensfeld, bereit für die nächste Person.
4. Speichern über den Speicherstand im Kopf, wie jede Regeländerung.

Jede neu angelegte Regel mit Tabelle kommt an die erste Stelle, ob aus der Vorlage oder von Hand **(F)**. `POST /rules` fügt vor „Sonst“ ein, deshalb sortiert das Dashboard danach mit `POST /rules/reorder` um. Scheitert das, bleibt die Regel gespeichert, die Liste wird einmal neu geladen, es gibt keinen zweiten Versuch, und die Meldung sagt: „Regel gespeichert. Sie steht noch unten: Zieh sie nach oben, damit sie zuerst geprüft wird.“

Beim Speichern einer vorhandenen Regel bleibt eine gleichzeitig begonnene Eingabe im Abschnitt erhalten. Laufende Abfrage, Eingaben und offener Dialog verfallen nur beim Anlegen, beim Wechsel der Regel, bei „Verwerfen“, bei einer Vorlage und bei „Tabelle entfernen“ **(F)**. Ist beim Eintreffen der Antwort eine andere Ansicht des Dashboards offen, wird die Person eingetragen, aber die Videoauswahl öffnet sich nicht.

„Tabelle entfernen“ gibt es nur, wenn keine Person mehr eingetragen ist. So wird eine Regel nie mit einem Klick von „nur diese Personen“ zu „alle“. Hatte die gespeicherte Regel eine Tabelle, steht bis zum Speichern ein Warnsatz im Abschnitt **(F)**: „Ohne Tabelle greift diese Regel nach dem Speichern für alle Subs, nicht mehr nur für die eingetragenen Personen.“ Hat die Regel noch andere Bedingungen: „… für alle, auf die die übrigen Bedingungen passen.“

Einstieg:

- Ohne Tabelle steht an der Stelle nur der Link „+ Video je Person“.
- „Aus Vorlage“ (`makeTemplateRule`, `src/dashboard/rules/rule-draft.ts`) bietet „Persönliche Videos“: eine Sub-Regel mit leerer Tabelle.

Videoauswahl:

- Ein Dialog nach DESIGN.md (natives `<dialog>`, bis 520 px): Suchfeld, Zähler „2 gewählt“, eine Vorschaufläche, die Liste aller Videos der Mediathek mit Haken, Länge oder Zuschnitt und einem Knopf zum Abspielen, „Übernehmen“ und „Abbrechen“. Sortierung: die beim Öffnen gewählten zuerst, dann die neuesten; Anhaken sortiert nicht um.
- Ein fehlendes Video, eines im Papierkorb oder eines ohne Datei, das beim Öffnen gewählt war, bleibt nach dem Abwählen bis zum Schließen stehen. Ein nie gewähltes Video ohne Datei lässt sich nicht anhaken.
- Die Liste ist der einzige Scrollbereich des Dialogs. Der Dialog ist ein eigener Baustein: Die Anhakliste des Alert-Editors (`MediaChecklist.tsx`) hängt ganz an dessen Zustand.
- Fußzeile: „Neue Dateien in der Mediathek hochladen“ öffnet die Mediathek in einem neuen Tab **(F)**. Behaltene Entwürfe leben nur im Speicher der Seite (`kept-drafts.ts`); so bleibt der Entwurf sicher offen. Zurück im Tab lädt der Dialog die Medien neu.
- Mehr als zehn angehakt: Der elfte Haken ist gesperrt, mit „Höchstens 10 Videos je Person.“

Zustände und Texte:

| Zustand | Anzeige |
|---|---|
| Tabelle leer | „Noch keine Person eingetragen. Die Regel greift nie.“ |
| Zeile ohne Video | „Video wählen“ an der Zeile, Speichern ist gesperrt |
| Video im Papierkorb | „Video liegt im Papierkorb“ mit „Zurückholen“ |
| Video endgültig weg | „Video fehlt“ an der Zeile, in der Auswahl als „Medium fehlt“ abwählbar |
| Datei des Videos fehlt (`file_missing`) **(F)** | „Datei fehlt“ in Zeile und Dialog beim Namen des Videos |
| Speichern oder Ein/Aus-Schalter abgelehnt, weil ein Video fehlt oder im Papierkorb liegt | „Ein Video in ‚Video je Person‘ fehlt. Öffne die Regel und wähle es ab oder hol es zurück.“ Ausschalten lässt sich die Regel erst danach, wie bei einem fehlenden Alert |
| Keine Variante spielt einen Alert | unter der Tabelle: „Diese Regel spielt keinen Alert. Die Videos laufen nicht.“ |
| Regel über 64 KiB | „Die Regel ist zu groß. Verteile die Personen auf zwei Regeln.“ |
| 100 Personen | Feld gesperrt: „Höchstens 100 Personen je Regel. Lege für weitere eine zweite Regel an.“ |
| Haken „Gilt auch für verschenkte Subs“ | darunter zusätzlich: „Verschenkt eine dieser Personen Subs, läuft ihr Video.“ |
| Variante „Topfi spricht“ | an der Variante: „Übernimmt Topfi, läuft kein persönliches Video.“ |
| Pause eingestellt | an der Pause: „In der Pause läuft für diese Personen nichts, auch nicht die nächste Regel.“ |
| Alert ohne Ziel-Ebene, Ziel-Ebene im normalen Alert nicht zu sehen, stumme Ebene, feste Dauer | die Sätze aus [Abspielen](#abspielen) unter der Alert-Auswahl |

Die Sätze unter der Alert-Auswahl brauchen das Alert-Dokument. Die Regelseite hat es schon: `GET /alerts` liefert `doc` mit, und `RulesSection.tsx` lädt genau diese Liste.

Regelliste und Linienplan:

- In der Regelliste trägt die Regel die Markierung „Persönlich“ (`isPersonalRule`, `src/dashboard/rules/gift-rules-ui.ts`). Hinweise einer persönlichen Regel nutzen dort auch die Breite unter dem Ziel.
- Der Bedingungssatz (`conditionText`, `src/dashboard/rules/rule-summary.ts`) heißt „Video je Person (3 Personen)“.
- Bei einer eingeschalteten Regel warnt die Zeile der Regelliste mit einem Warnzeichen: „Bei Person_A fehlt ein Video.“ (bei mehreren „Bei 3 Personen fehlt ein Video.“, auch wenn nur die Datei fehlt) und mit den Sätzen zu Alerts, in denen das Video nicht laufen kann.
- Der Linienplan zeigt nur den Bedingungssatz, weder Markierung noch Warnung **(F)**. Ab etwa vier Regeln ist der Satz dort abgeschnitten, bei 360 px zeigt der Plan je Linie nur die Zahl der Regeln. Die Warnung steht in der Regelliste.

### Verdeckte Regel

- **Regel ohne Bedingungen darüber:** Die bestehende Warnung „Wird nie erreicht, weil ‚…‘ darüber für alle gilt.“ (`hiddenRuleWarning`) gilt ohne Änderung, weil die persönliche Regel eine Bedingung hat.
- **Neu, Regel mit Bedingungen darüber:** Ob sie eine bestimmte Person trifft, lässt sich nicht vorhersagen. Steht über der persönlichen Regel eine aktive Regel, die selbst nicht „Persönlich“ ist, zeigt die Zeile den Hinweis: „‚Ab 12 Monaten‘ steht darüber und geht vor, wenn sie passt. Zieh diese Regel nach oben, wenn das Video der Person immer laufen soll.“ Bei mehreren nennt er die erste und „und 2 weitere“.
- **Reiter „Verschenkte Subs“:** Der Hinweis steht auch an der übernommenen Regel, mit eigenen Sätzen je nach Herkunft der Regel darüber, weil dort eigene Geschenk-Regeln immer vor übernommenen Sub-Regeln stehen **(F)**. Zuerst: „‚Großes Geschenk‘ ist eine Geschenk-Regel und geht bei verschenkten Subs vor, wenn sie passt. Übernommene Sub-Regeln stehen immer dahinter.“ Steht eine übernommene Sub-Regel darüber: „… Zieh diese Regel im Reiter ‚Subs‘ nach oben, wenn das Video der Person immer laufen soll.“ Sub-Regeln mit Bedingungen, die es nur bei Subs gibt, treffen nie ein Geschenk und zählen hier nicht.

### Texte zur Tabelle an anderen Stellen

- **Event-Log:** Die Spur trägt keinen Vergleichswert. `expectedText` (`src/dashboard/event-log/condition-text.ts`) nennt deshalb nur Feld und Prüfung: „Abonnent (Nutzer): Video je Person“.
- **Änderungsverlauf:** eigene Zeile „Video je Person“, siehe [Verlauf](#verlauf-zurückholen-export-import). So ist auch ein reiner Tausch der Videos zu sehen.
- **„Benutzt von“:** Regel, Person oder Zahl der Personen und Sprung zur Regel, siehe [Löschen](#löschen-mediathek-alerts).
- **Zurückholen:** Der Text zu `media_missing` deckt „endgültig gelöscht“ und „abgewählt“.

### Test

- Im Testbereich der Regel (`RuleTestPanel.tsx`) steht bei einer Regel mit Tabelle die Auswahl „Person“, vorbelegt mit der ersten Zeile. Steht die gewählte Person nicht in der gespeicherten Tabelle, sagt der Test: „Diese Person steht nicht in der gespeicherten Tabelle. Speichere die Regel und teste erneut.“
- **`/test` bekommt `force_person_id`**, nur zusammen mit `force_rule_id`. Der Kanal prüft die ID gegen die Tabelle der **gespeicherten** Regel (sonst `400`, Feld `force_person_id`, Code `not_in_table`) und trägt Videos dieser Zeile als `plan.personal_media` ein. Der Weg: `src/index.ts` → `IngestOptions` → `ingest` prüft gegen die gespeicherte Regel (wie `force_rule_mismatch`) → `evaluateEvent` → `evaluate` mit einer neuen Option. `force_media_id` nimmt einen anderen Weg (`resolveAlertTest`, ohne `evaluate`) und taugt nicht als Vorbild. Die Option steht in `event.opts` und gilt damit auch, wenn die Auswertung auf entfernte Werte wartet.
- Das ist nötig, weil die echte ID nicht als Testwert durchkommt und nicht durchkommen soll: `makeTestFixture` (`src/index.ts`) ersetzt `user_id` bei jedem Test durch eine künstliche `test-…`-ID. Die hält Helix-Abfragen von echten Personen fern, und Topfi bekommt eine daraus abgeleitete Ziffernfolge (`topfiEnvelopeUserId`, `src/topfi.ts`). Das Ereignis behält diese künstliche Identität; die echte ID der Person wirkt nur auf die lokale Medienwahl und auf „zuletzt gespielt“. Außerdem überspringt ein Test mit `force_rule_id` die Bedingungen (`evaluateConditions` in `evaluate`).
- Login und Anzeigename der Person gehen wie heute als Testwerte (`fields`) mit, damit die Szene ihren Namen trägt. Spricht im Test Topfi, sieht Topfi diesen Namen; das können Testwerte heute schon.
- Ohne `force_person_id` läuft der Test der Regel ohne persönliches Video.
- Ein anonymes Ereignis bekommt auch im Test mit `force_person_id` kein persönliches Video.
- „Nur prüfen“ (`POST /rules/…/preview`) stellt nichts zu und schickt nichts an Topfi; dort steht die ID der gewählten Person als Testwert im Feld, damit die Tabelle trifft. `ruleTestFields` (`src/dashboard/rules/rule-test-fields.ts`) überspringt die Bedingung sonst wie `in_list`.
- Mit „Als Geschenk“ ist die gewählte Person die schenkende.
- **Berührung mit #274:** Dort werden die Testwerte einstellbar und die Knöpfe umbenannt. Die Auswahl „Person“ steht dann bei diesen Testwerten. Wer zuerst landet, bestimmt die Stelle; die zweite Arbeit zieht die Auswahl dorthin um. Diese Spec ändert weder Knopfnamen noch den Dialog der Testwerte.

### Event-Log

- Zusammenfassung mit dem Namen des Videos, wie bei der Medienliste.
- Im Detail steht unter „Abspielen“ die Zeile „Persönliches Video“ mit dem Namen. Lief keines, steht dort der Grund als eigener Satz: „Kein Video der Person vorhanden, der Alert lief unverändert.“ oder „Der Alert hat keine Video-Ebene, er lief unverändert.“
- Die Spur zeigt die Prüfung als „Abonnent (Nutzer): Video je Person“ mit trifft zu oder trifft nicht zu (`src/dashboard/event-log/condition-text.ts`). Die Tabelle selbst steht nicht in der Spur.

### Tastatur, Screenreader, Größen

- Die Tabelle ist eine Liste (`<ul>`), jede Zeile mit Name, Videos und zwei Knöpfen: „Videos für Person_A wählen“ und „Person_A entfernen“ als zugängliche Namen.
- Reihenfolge: „Person suchen“ (wenn da), Zeilen von oben nach unten, dann Namensfeld, dann „Hinzufügen“. Enter im Feld fügt hinzu. Nach dem Entfernen geht der Fokus auf die nächste Zeile, sonst die vorige, sonst ins Feld.
- Bei Tastaturfokus auf einem Knopf der Zeile klappen abgeschnittener Name und Videoliste auf. Bei 360 px zeigt die Liste höchstens sechs Zeilen, der Rest steht im Dialog.
- Hinzufügen, Entfernen, Fehler und der Zähler werden über einen Live-Bereich gemeldet. Fehler stehen in der reservierten Zeile unter dem Feld, damit nichts springt; das Feld trägt `aria-invalid`.
- Im Dialog hakt die Leertaste an, Escape bricht ab, danach liegt der Fokus wieder auf dem Knopf der Zeile.
- **1519 × 739:** Die Tabelle scrollt nicht in sich, sie wächst mit der Seite der Regel. Ab acht Personen erscheint darüber ein Feld „Person suchen“, das die Zeilen filtert. Kein Scrollen im Scrollen, nichts Klebendes.
- **Handy (360 px):** Jede Zeile bricht in zwei: Name, darunter Videos und Knöpfe. Der Dialog nimmt die volle Breite. Lange Namen enden mit Auslassung.
- Farben, Abstände und Chips kommen aus den Tokens in [DESIGN.md](../../DESIGN.md).

## Grenzfälle

| Fall | Verhalten |
|---|---|
| Person nicht in der Tabelle | nächste Regel |
| Anonymes Geschenk, auch mit gesetzter ID | trifft nie zu |
| Person aus der Tabelle verschenkt Subs, Regel ohne Haken | Regel wird nicht geprüft |
| Gesperrte Person | Regel greift, Szene `neutral` |
| Zwei Videos, zwei Subs derselben Person hintereinander | zwei verschiedene Videos, auch wenn der zweite mit Priorität überholt; das überholte Ereignis lädt sein Video dann erst beim Start |
| Ein Video | jedes Mal dasselbe |
| Tabelle wird geändert, während ein Ereignis wartet | das Ereignis behält die Videos vom Auswerten |
| Video nach dem Auswerten gelöscht | Wahl unter den übrigen; ohne übrige spielt der Alert unverändert |
| Alert der Regel verliert seine Video-Ebene | Alert spielt unverändert, Event-Log nennt den Grund, Regelzeile warnt |
| Alert nach dem Auswerten gespeichert | Ziel-Ebene wird beim Abspielen neu bestimmt |
| Zustellwiederholung nach Verbindungsabbruch | dasselbe Video |
| Replay | gespeicherte Szene, „zuletzt gespielt“ unverändert; ein inzwischen gelöschtes Video fehlt |
| Topfi übernimmt | kein lokales Video; „zuletzt gespielt“ unverändert |
| Topfi lehnt ab | Ersatz-Alert mit dem Video der Person, nicht vorgeladen |
| Alert ohne Liste mit zwei Videos, das der Person ist das kürzere | beide laufen zu Ende, das längere bestimmt die Länge |
| Pause der Regel aktiv | nichts läuft, nächste Regel wird nicht geprüft |
| Dasselbe Video bei zwei Personen | erlaubt |
| Person in zwei Regeln | obere Regel gewinnt; „zuletzt gespielt“ gilt je Person über beide |
| Import in einen Kanal ohne die Videos | Nachfrage; mit Bestätigung bleiben die Personen ohne Video |
| Rückfall auf älteren Worker | Regel greift nie, allgemeine Regel übernimmt; zugeordnete Videos sind dort nicht vor dem Löschen geschützt (Papierkorb, 30 Tage) |

## Tests

Worker (`tests/worker`):

- Prüfer der Bedingung: jede Zeile der Tabelle in [Validierung](#validierung), dazu leere Tabelle und Person ohne Video.
- `evaluate`: trifft für Person in der Tabelle, `miss` sonst, anonymes Geschenk ohne und mit gesetzter ID, gesperrte Person, weitere Bedingungen, Cooldown, Varianten, Plan trägt Person und Videos. Die Spur enthält die Tabelle nicht.
- Geschenk-Reihenfolge: Regel mit und ohne Haken, Person als Schenkende.
- Ziel-Ebene: alle Zeilen der Tabelle in [Ziel-Ebene](#ziel-ebene).
- Auswahl: nie dasselbe zweimal, auch wenn ein Ereignis derselben Person mit Priorität überholt; ein Video, gelöschtes Video, Zustellwiederholung, Replay, Topfi-Ersatz über `startLocalFallback`, Liste des Alerts bleibt unberührt (`media_last_id`, `media_next_id`), parallel geschriebene Aktionsergebnisse bleiben erhalten.
- Szene und Länge: mit und ohne Liste, mit `exact`, mit fester Dauer, mit Zuschnitt. Ohne Liste mit zwei Videos (2 s für die Person, 12 s daneben) und `tts.order` „Ansage davor, Nachricht danach“: `visual_ms` bleibt 12 s, beide Ebenen stehen in `video.ends`.
- Vorladen: Bei unveränderter Reihenfolge läuft das vorgeladene Video; der Vorschlag schreibt „zuletzt gespielt“ nicht; kein Vorschlag, solange Topfi übernehmen kann; ein Vorladen je Stand.
- Öffentlicher Weg `POST …/test` mit `force_rule_id` und `force_person_id` bis zur Zustellung ans Overlay: Die Szene zeigt ein Video der Person, das Ereignis trägt die künstliche ID, eine Topfi-Hülle enthält die echte nicht. Unbekannte Person: `400`.
- Löschschutz und „Benutzt von“; Verweise in `ruleReferences`.
- Export und Import: IDs umgeschrieben, fehlendes Video mit und ohne Bestätigung. Regel über 64 KiB: `413`.
- Zurückholen: Ein geschützter Regelstand mit einem Video im Papierkorb und einem endgültig fehlenden; die Regel nach dem Anwenden gleicht der Vorschau, die Bedingung bleibt.
- `GET /users/lookup`: gefunden, nicht gefunden, Twitch nicht erreichbar; Inventur der Routen.
- Ein älterer Stand der Auswertung ohne den Operator lässt die Regel nicht greifen (Test auf `conditionEvaluation` mit unbekanntem Operator).

Dashboard (`tests/dashboard`, `tests/settings`): Abschnitt, Zustände und Texte, Fokusfolge, Bedingung nicht in der normalen Liste, Speichern erhält unbekannte Bedingungen, Hinweise für verdeckte Regeln, Testwerte der gewählten Person.

E2E (`tests/e2e`, in genau einer Gruppe in `scripts/e2e-groups.json`): Person eintragen, Video wählen, speichern, Test mit dieser Person spielt ihr Video im Overlay; Sub einer anderen Person spielt den allgemeinen Alert. Bildschirmfotos bei 1519 × 739 und 360 × 740.

Fixtures nutzen erfundene Namen und kurze IDs; keine langen Ziffernfolgen.

## Abnahmekriterien

- [ ] Eine Sub-Regel mit Tabelle greift nur für eingetragene Personen; alle anderen bekommen die nächste Regel.
- [ ] Der Alert spielt mit dem Video der Person. Text, Farben, Stimme und Dauer-Einstellung stammen aus dem Alert, „Eigener Text“ aus der Regel.
- [ ] Das Video steht nicht in der Medienliste des Alerts, und deren Abwechslung ist nach dem Abspielen unverändert.
- [ ] Bei mindestens zwei Videos folgt für dieselbe Person nie dasselbe direkt auf sich selbst, auch nicht bei überholendem Prioritäts-Ereignis; ausgenommen ist nur die Zustellwiederholung.
- [ ] Verschenkt eine Person aus der Tabelle Subs, läuft ihr Video nur mit dem Haken an der Regel. Anonyme Geschenke treffen nie, auch nicht mit gesetzter ID.
- [ ] Eine umbenannte Person bekommt weiter ihr Video; der Editor zeigt den neuen Namen.
- [ ] Videos mit 2 s, 12 s und 41 s laufen bei „so lang wie das Video“ 2 s, 12 s und 30 s, mit und ohne Medienliste im Alert.
- [ ] Ein zugeschnittenes Video läuft in seinem Ausschnitt; ein Alert mit Sprachablauf endet nicht in der Frist.
- [ ] In einem Alert ohne Medienliste mit zwei Videos läuft das zweite neben einem kürzeren Video der Person zu Ende, mit und ohne Sprachablauf.
- [ ] Ändert sich die Reihenfolge der Warteschlange nicht, läuft das vorgeladene Video.
- [ ] Zustellwiederholung und Replay spielen das Video des Ereignisses.
- [ ] Ein zugeordnetes Video lässt sich nicht löschen; die Mediathek nennt Regel und Person.
- [ ] Hat der Alert keine Video-Ebene, speichert die Regel, warnt im Editor und in der Regelzeile, und der Alert spielt unverändert.
- [ ] Die Tabelle übersteht Export und Import; ein fehlendes Video wird gemeldet und entfällt erst nach Bestätigung.
- [ ] Zurückholen einer Regel bringt ihre Tabelle zurück, samt Videos aus dem Papierkorb; die gespeicherte Regel gleicht der Vorschau.
- [ ] Ein nicht auflösbarer Name und ein nicht erreichbares Twitch legen keine Zeile an und sagen, warum.
- [ ] Im Test lässt sich die Person wählen; im Overlay läuft eines ihrer Videos mit ihrem Namen, und ihre Twitch-ID verlässt Alertwerk dabei nicht.
- [ ] Die Regel trägt „Persönlich“; die Hinweise für verdeckte Regeln erscheinen in beiden Reitern.
- [ ] Der Abschnitt ist vollständig per Tastatur bedienbar und bei 1519 × 739 und 360 px ohne seitliches oder doppeltes Scrollen.
- [ ] Regeln ohne Tabelle verhalten sich in Auswertung, Abspielen, Export und Verlauf wie zuvor; es gibt keine Schemamigration.
- [ ] `pnpm typecheck`, `pnpm lint`, `pnpm test` und `pnpm e2e` sind grün.

## Aufteilung in PRs

1. **Server: Modell und Abspielen.** Vokabular, Prüfer, der Schutz im Dashboard (Operator nicht in der Auswahl, vorhandene Bedingung nur lesend), `evaluate` und Plan, Ziel-Ebene, Auswahl, Szene und Länge, Vorladen, Event-Log, `force_person_id` in `/test`, Verweise mit Löschschutz und „Benutzt von“ (samt Auslagerung von `mediaReferences`), Export und Import, Zurückholen. Danach lässt sich das Feature über die API nutzen, und kein Weg verliert oder verfälscht die Tabelle.
2. **Dashboard.** `GET /users/lookup` samt Inventur der Routen, Abschnitt im Regel-Editor, Videoauswahl, Vorlage, Regelliste und Hinweise, Test mit Person, Texte im Event-Log, Sprung aus „Benutzt von“. Dazu die Nachträge in `alertwerk-spec.md` (3.4, 4.1) und `docs/api/`.
3. **Später: Raids.** Katalog, Typenliste, Abschnitt für den Typ, Testwerte. Eigenes Issue.

PR 1 ist ohne PR 2 gefahrlos zu veröffentlichen: Ohne Oberfläche legt niemand solche Regeln an. Das gilt nur mit dem Schutz im Dashboard aus Punkt 1. PR 1 bringt keine neue Route und keine neue öffentliche Methode des `ChannelObject`; die Inventur in `tests/worker/changes-coverage.test.ts` bleibt dort unberührt.

## Zusammenspiel mit den Widgets

Widgets ([widgets-und-hot-words.md](widgets-und-hot-words.md)) benutzen keine Medien. Löschschutz, „Benutzt von“ und die Verweise von Regeln kennen sie deshalb nicht; Export, Import und Zurückholen führen Widgets und Tabellen unabhängig voneinander. Bekommt eine Widget-Art Medien, gehören sie in `src/channel/media-references.ts` und `src/channel/changes/references.ts`.

## Verworfene Wege

| Weg | Warum nicht |
|---|---|
| Zuordnung in der Medienliste des Alerts (Eintrag mit Person) | Vom Nutzer entschieden. Die Liste gehört dem Alert und gilt für jede Regel, die ihn spielt; ein Raid-Alert bräuchte dieselbe Pflege noch einmal. Die Auswahl der Liste kennt das Ereignis nicht, und ob die Regel greift, hinge an einem Dokument, das die Auswertung nicht liest |
| Zuordnung zentral am Medium („dieses Video gehört Person A“) oder an der Person (eigene Tabelle Person → Videos) | Dann fehlt die Aussage, bei welchem Ereignis und mit welchem Alert es läuft; die Regel müsste trotzdem darauf verweisen. Ein Video für Sub und ein anderes für Raid bräuchte ein zweites Merkmal. Reihenfolge und Vorrang stünden nicht mehr in der Regelliste, wo sie heute nachzulesen sind |
| Ein Alert je Person | Der Ausgangspunkt des Issues: jede Änderung an Text oder Farben wäre in jedem Alert nachzuziehen, und die Grenze liegt bei 100 Alerts (`ALERT_LIMIT`) |
| Eigene Spalte `personal_media` an `rule` | Schemamigration, erster Schritt in `STATE_UPGRADES`, Fixture, jedes `INSERT INTO rule`; beim Rückfall griffe die Regel für alle |
| Feld neben `conditions.all` | Keine Migration, aber jede Stelle, die „ohne Bedingung“ an `all.length === 0` erkennt, läse die Regel falsch; beim Rückfall griffe sie für alle |
| Tabelle an der Alert-Aktion einer Variante | Ob die Regel greift, ist eine Frage der ganzen Regel, nicht einer Variante; bei 80 % Alert und 20 % Topfi müsste die Tabelle doppelt gepflegt werden |
| Eine Liste (Material › Listen) als Tabelle, Videos an den Mitgliedern | Listen sind kanalweit und dienen mehreren Regeln; ein Video am Mitglied wäre wieder die Zuordnung an der Person |
| Wahl schon beim Auswerten | Topfi und Priorität ändern danach noch, ob und wann das Ereignis spielt; die Rotation liefe ins Leere |
| Bild-Ebene durch das Video ersetzen | läuft ohne Ton und Wiederholung, siehe [Ziel-Ebene](#ziel-ebene) |
| Vorauswahl je Alert wie bei der Liste | Die Kandidaten hängen an der Person, nicht am Alert |
| Wahl schon beim Vorladen fest binden | Überholt ein Ereignis derselben Person, spielt entweder der Überholer das laufende Video noch einmal oder beide dasselbe |
| Echte ID der Person als Testwert durchreichen | `makeTestFixture` ersetzt sie absichtlich; sie ginge sonst an Helix und, als Ziffernfolge unverändert, an Topfi |
| Vorversion oder Schemaversion nur als Löschschutz beim Rückfall | Aufwand einer eigenen Schemaversion für einen Schaden, der einen Rückfall, eine gezielte Löschung und 30 Tage braucht |
| Name erst beim Speichern auflösen | Der Fehler käme spät und fern von der Zeile; der Server müsste im Speicherweg der Regel auf Twitch warten |

## Offene Fragen

Keine. Am 28.12.2026 vom Nutzer nach Empfehlung entschieden:

1. **Gesperrte Person in der Tabelle.** Die Regel greift, das Video läuft im neutralen Alert. Name, Avatar und Nachricht bleiben verborgen.
2. **Alert ohne Video-Ebene.** Die Regel speichert mit Warnung. Der Alert kann seine Video-Ebene auch später verlieren, sperren schützt davor nicht.
3. **Grenzen.** 100 Personen je Regel, 10 Videos je Person. Die Mediathek mit 100 Dateien und 500 MB je Kanal reicht fürs Erste; ihre Grenzen sind ein eigenes Thema.
4. **Neue Regel aus der Vorlage.** Sie steht an erster Stelle (PR 2).
