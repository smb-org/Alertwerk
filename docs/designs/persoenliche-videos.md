# Persönliche Videos: in der Regel je Person ein eigenes Video

Spec zu Issue #277. Sie ergänzt [alertwerk-spec.md](alertwerk-spec.md) (Abschnitte 2.3, 3.4, 4.1, 5.1, 7.1) und baut auf [medienliste-und-geschenke.md](medienliste-und-geschenke.md) auf.

**(F)** markiert eine Festlegung dieser Spec, die weder vom Nutzer noch im Issue vorgegeben ist. **(ungeprüft)** markiert eine Annahme, die beim Schreiben nicht am Code nachgelesen wurde.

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
| Wann wird das Video gewählt? | Direkt vor dem Abspielen, in `chooseMedia`, beim Vorladen schon vorher fest ans Ereignis gebunden **(F)** | Wie bei der Medienliste: Priorität und Topfi ändern die Reihenfolge noch |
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
- **Sicherer Rückfall.** Ein älterer Worker kennt den Operator nicht; `conditionEvaluation` gibt dann `matches: false` zurück. Die Regel greift nie, und die allgemeine Regel darunter übernimmt. Mit einem Feld neben `all` griffe sie für alle.
- **Verweise aus Bedingungen gibt es schon.** `ruleReferences` (`src/channel/changes/references.ts`) liest `list_id` aus `in_list`. Medien kommen dort dazu.

Preis: Die Bedingung zählt zur Grenze von 13 Bedingungen einer Sub-Regel (`validateRule`), und das Dashboard muss sie aus der normalen Bedingungsliste heraushalten (siehe [Oberfläche](#oberfläche)).

### Vokabular

- `ConditionOperator` (`src/shared/types.ts`) bekommt `personal_media`. `src/shared/catalog.ts` bleibt das einzige Vokabular: Der Operator steht dort an `twitch.user_id` von `alertwerk.sub` und von `channel.subscription.gift`. Das zweite braucht der Haken „Gilt auch für verschenkte Subs“, weil `conditionEvaluation` das Feld über den Typ des Ereignisses nachschlägt.
- In welchen Regeltypen die Bedingung gespeichert werden darf, sagt eine Liste in einem neuen Modul `src/shared/personal-media.ts`. Teil 1: nur `alertwerk.sub`. Eine Geschenk-Regel mit der Bedingung wird abgelehnt (`personal_media_unsupported_type`).
- **Später Raids:** Operator im Katalog an `twitch.from_broadcaster_user_id` ergänzen, `channel.raid` in die Liste aufnehmen, Abschnitt im Regel-Editor für den Typ einblenden. Modell, Auswahl und Abspielen bleiben gleich.

### Validierung

Ein eigener Prüfer in `src/shared/personal-media.ts`, aufgerufen aus `validConditionValue` (`src/rules.ts`). Fehler tragen den Pfad bis zur Zeile, etwa `conditions.all[2].value.people[4].media_ids`.

| Regel | Code |
|---|---|
| Höchstens eine solche Bedingung je Regel | `multiple_personal_media` |
| Nur in Regeltypen der Liste, nie mit `is_legacy_fallback` | `personal_media_unsupported_type` |
| `value` hat nur `people`, eine Person nur die vier Schlüssel | `unknown_key` |
| 0 bis 100 Personen | `too_many` |
| `user_id`, `login`, `display_name` wie bei Listenmitgliedern (`isTwitchId`, `isLogin`, `isDisplayName` in `src/channel/helpers.ts`) | `member` |
| Jede `user_id` nur einmal | `duplicate` |
| 0 bis 10 verschiedene Medien-IDs je Person, positive ganze Zahlen | `too_many`, `duplicate`, `reference` |

Dazu kommt die Verweisprüfung in `validateRuleReferences` (`src/channel/changes/lookup.ts`), die beim Speichern, Importieren und Zurückholen läuft: Jede ID muss ein vorhandenes Video sein, das nicht im Papierkorb liegt (`ReferenceLookup.mediaKind`). Sonst `media_reference` oder `media_kind`.

Eine leere Tabelle und eine Person ohne Video sind gültig **(F)**. Beides entsteht, wenn Import oder Zurückholen ein verlorenes Video entfernen, und darf die Regel nicht ungültig machen. Die leere Tabelle greift nie. Der Editor selbst speichert keine Zeile ohne Video.

„Sonst“ kann die Bedingung nicht tragen: `validateRule` lehnt Bedingungen an `is_fallback` schon ab (`fallback_empty`).

### Größe

Eine Person braucht mit Namen und zehn IDs höchstens rund 300 Byte. 100 Personen sind rund 30 KiB und passen in die 64 KiB, die `POST /rules` und `PUT /rules/:id` annehmen (`src/channel/admin.ts`). Der Verlauf sichert bei jeder Änderung den Stand davor; bei 100 MiB Platz (`CHANGE_STATE_LIMIT_BYTES`) fällt das nicht ins Gewicht. In die Entscheidungsspur jedes Ereignisses kommt die Tabelle nicht: `addConditionValues` lässt das Soll bei Feldern mit Personenbezug weg (`isPersonalField`).

### Je Ereignis

- `plan.personal_media: { user_id, media_ids, choice? }`. `evaluate` trägt Person und Videos beim Treffer ein, aus der Zeile, deren `user_id` der Wert des Feldes ist. Das ist der Stand beim Auswerten: Wer die Tabelle danach ändert, ändert wartende Ereignisse nicht, wie bei den Aktionen im Plan.
- `choice: { alert_id, layer_id, media_id }` ist die verbindliche Wahl, gesetzt beim Vorladen oder vor dem Abspielen.
- `render.media_choice: { media_id, name, kind: "video", personal: true }` ist der Stand für das Event-Log. `playedMedia` und `summaryWithMedia` (`src/channel/media-choice.ts`) lesen ihn ohne Änderung; die Zusammenfassung heißt dann etwa „Sub-Alerts · a-1.mp4“.
- Läuft kein persönliches Video, obwohl die Regel gegriffen hat, steht der Grund in `render` (`personal_media_issue: "no_video" | "no_layer"`). Das Detail im Event-Log zeigt dazu einen Satz.

### Zuletzt gespielt

`kv`-Schlüssel `personal_media_last`: ein Objekt `user_id → media_id`, höchstens 500 Einträge, der älteste fällt heraus **(F)**. Ein verlorener Eintrag kostet höchstens eine Wiederholung. Der Schlüssel gehört weder zu Export noch Verlauf.

### Migration und alte Seiten

- Keine Schemamigration, `SCHEMA_VERSION` bleibt.
- Gespeicherte Regeln und Stände im Verlauf ohne die Bedingung bleiben, wie sie sind.
- Schon geöffnete Overlay-Seiten brauchen kein Neuladen: Die Szene hat dasselbe Format, `hello.caps` bekommt nichts Neues.
- Ein schon geöffnetes Dashboard mit altem Code zeigt die Bedingung als unbekannt und schickt sie beim Speichern unverändert zurück (`rulePayload` in `src/dashboard/rules/rule-draft.ts`).
- Rückfall auf einen älteren Worker: Die Regel greift nie, lässt sich dort nicht speichern (`operator`), und ein Export mit der Bedingung lässt sich dort nicht importieren.

## Auswertung

### Greifen

`conditionEvaluation` bekommt einen Zweig für `personal_media`: Die Bedingung trifft zu, wenn der Wert des Feldes eine Zeichenkette ist und eine Zeile mit dieser `user_id` in der Tabelle steht. Das Feld ist lokal (`source: "local"`), die Prüfung läuft synchron im Webhook-Pfad und im selben Durchlauf wie alle anderen lokalen Bedingungen. `ruleNeedsRemote` bleibt unberührt.

- **Person nicht in der Tabelle:** Die Regel ist ein `miss`, Alertwerk prüft die nächste. Der Cooldown der Regel wird nicht berührt, weil er erst nach den Bedingungen geprüft wird.
- **Cooldown aktiv:** Wie heute endet die Auswertung mit `cooldown`. Die nächste Regel wird **nicht** geprüft. Wer einer Person bei jedem Sub ihr Video zeigen will, lässt die Pause der Regel aus.
- **Anonymes Geschenk:** `user_id` fehlt, die Bedingung trifft nicht zu. Das entspricht der Zusage „Anonyme Geschenke treffen nie eine persönliche Regel“ aus der Vorgänger-Spec.
- **Gesperrte Person** (Sperrliste oder Sperrbegriff im Namen): Die Regel greift wie jede andere persönliche Regel, die Szene läuft im Zustand `neutral` **(F)**. Das Video ist vom Streamer gewählt, nicht von der Person; die Sperre schützt vor Name, Avatar und Nachricht, und die bleiben verborgen. Ist die Ziel-Ebene im Zustand `neutral` nicht sichtbar, läuft das Video nicht. Wer das nicht will, ergänzt die Bedingung „Auf Sperrliste: nein“. Siehe [Offene Fragen](#offene-fragen).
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
| eine Medienliste nur aus Bildern (Bild-Ebene) | keine | Warnung, siehe unten |
| keine Liste, eine Video-Ebene | diese Ebene | „Das Video der Person läuft statt ‚jubel.webm‘.“ |
| keine Liste, mehrere Video-Ebenen | die hörbare (höchstens eine erlaubt, `multiple_audible_videos` in `src/shared/compose.ts`); ist keine hörbar, die mit der größten Fläche, bei Gleichstand die oberste | „… statt des Videos der Ebene ‚Hauptvideo‘.“ |
| nur Bilder oder gar kein Medium | keine | Warnung: „‚Sub-Alerts‘ hat keine Video-Ebene. Das Video der Person kann dort nicht laufen, der Alert spielt unverändert.“ |

- Hat der Alert eine Medienliste, kommt nur deren Ebene in Frage. So gibt es je Ereignis nie zwei Wahlen.
- Eine Bild-Ebene wird nicht zur Video-Ebene gemacht **(F)**: `applyMediaChoice` gäbe ihr weder Ton noch Wiederholung, ein stummes persönliches Video wäre eine Überraschung.
- Ohne Ziel-Ebene speichert die Regel trotzdem. Der Alert kann sich jederzeit ändern, die Laufzeit muss den Fall ohnehin tragen. Dann spielt der Alert unverändert, mit seiner eigenen Medienwahl, und das Event-Log nennt den Grund.
- Ton, Wiederholung, Position, Größe, Animation und Zustände kommen von der Ebene. Ist sie stumm, sagt der Editor: „Die Ebene ‚Hauptvideo‘ ist stumm. Das Video der Person läuft ohne Ton.“

### Auswahl

Ein neues Modul `src/channel/personal-media.ts` mit freien Funktionen und dem Kontext von `MediaChoiceContext`, ergänzt um `kv`. `chooseMedia` (`src/channel/media-choice.ts`) ruft es in seiner Transaktion zuerst auf:

1. Kein `plan.personal_media`, keine Ziel-Ebene oder kein vorhandenes Video der Person (nicht im Papierkorb, Art `video`): Es gilt die Medienliste des Alerts wie bisher. Der Grund kommt in `render`.
2. Steht schon eine `choice` für denselben Alert im Plan und ist ihr Video vorhanden, gilt sie weiter. Die Ebene wird neu bestimmt, sie kann inzwischen ersetzt worden sein.
3. Sonst gleichverteilt unter den vorhandenen Videos der Person, ohne das zuletzt gespielte. Bei nur einem entfällt der Ausschluss.
4. `choice` in `plan`, `media_choice` in `render` und „zuletzt gespielt“ schreiben. `plan.media_choice` der Liste entfällt.

- **Die Medienliste bleibt unberührt:** `media_last_id` und `media_next_id` des Alerts werden nicht gelesen und nicht geschrieben.
- **Zustellwiederholung:** derselbe Eintrag, wie bei der Liste.
- **Replay:** spielt die gespeicherte Szene, ändert nichts.
- **Regeltest:** durchläuft dieselben Schritte und zählt für „zuletzt gespielt“, wie ein zufälliger Test bei der Liste. Der Alert-Test im Alert-Editor (`force_alert_id`) läuft ohne Regel und kennt keine Person.
- **Maßgeblich ist der Stand beim Wählen.** Wird das Video in den Sekunden danach gelöscht, fehlt es für dieses Mal, der Rest des Alerts läuft.
- Der Zufall kommt aus `ctx.random` und ist für Tests austauschbar.

### Szene, Dauer, Zuschnitt, Stimme

Die Wahl geht als `MediaChoice` (`layer_id`, `media_id`, `kind: "video"`) an `prepareAlertScene` (`src/channel/stage.ts`). `applyMediaChoice` setzt sie schon heute richtig ein, mit und ohne Liste. Für die Länge gilt:

- **Alert mit Liste:** `exactVisual` (`src/shared/media-list.ts`) rechnet mit der Wahl, wie heute.
- **Alert ohne Liste:** `exactVisual` liest `media_id` aus dem gespeicherten Dokument. Deshalb bekommt es hier das Dokument mit ersetzter `media_id` als `storedDoc` (`AlertSceneInput` in `src/channel/scene-media.ts`). Sonst zählte die Länge des Videos, das gar nicht läuft.

| Dauer des Alerts | Mit dem Video der Person |
|---|---|
| „so lang wie das Video“ (`duration.exact`) | genau seine Länge, höchstens 30 s; andere Video-Ebenen zählen wie heute mit, wenn der Alert keine Liste hat |
| „nach Medien“ ohne `exact` | längstes sichtbares Video zwischen Mindest- und Höchstdauer (`resolveDuration`) |
| feste Dauer | die feste Dauer; ein längeres Video wird abgeschnitten, ein kürzeres endet vorher oder wiederholt sich nach Einstellung der Ebene |

Bei fester Dauer sagt der Editor an der Regel: „‚Sub-Alerts‘ läuft fest 8 s. Längere Videos werden abgeschnitten.“

- **Zuschnitt** gehört zum Medium (`trim_start_ms`, `trim_end_ms`). `readSceneMedia` liest ihn für das ersetzte Video, es läuft also in seinem eigenen Ausschnitt.
- **Sprachablauf (`tts.order`):** Die Anker hängen an den Ebenen „des Videos“ (`isVideoLayer`, `src/shared/voice-parts.ts`), nicht am Medium. Die Ziel-Ebene ist immer eine solche Ebene, der Zeitplan rechnet mit der Länge des ersetzten Videos. **(ungeprüft)** im Detail für `voice-parts-plan.ts`; ein Test mit „Ansage davor, Nachricht danach“ gehört zur Abnahme.
- **Frist:** unverändert aus der Szene (`sceneDeadlineMs`).

### Vorladen

`planNextPrefetch` (`src/channel/prefetch.ts`) bindet für den Kopf der Warteschlange die Wahl ans Ereignis, mit denselben Schritten wie oben, und lädt dieses Video ganz vor. Es steht an erster Stelle, damit die Grenze von zehn Medien es nie verdrängt.

- Anders als bei der Liste gehört die Vorauswahl dem Ereignis, nicht dem Alert: Die Kandidaten hängen an der Person. Überholt ein Ereignis mit höherer Priorität, hat es eine andere Person oder schließt wegen „zuletzt gespielt“ das gebundene Video aus.
- Solange Topfi das Ereignis noch übernehmen kann (`topfiPending`), wird nichts gebunden und das persönliche Video nicht vorgeladen **(F)**.
- `nextPrefetchKey` nimmt die gebundene Wahl auf. `prefetchOnce` (`src/channel/stage.ts`) liest den Schlüssel nach dem Versuch schon neu, es bleibt bei einem Vorladen je Stand der Warteschlange.

## Löschen, Mediathek, Alerts

- **Löschschutz:** `mediaReferences` (`src/channel/admin.ts`) zählt Videos aus Tabellen mit, Art `rule`. `DELETE /media/:id` antwortet dann `409 in_use` mit der Regel in `used_by`. Ein zugeordnetes Video kommt also gar nicht erst in den Papierkorb.
- **„Benutzt von“** in den Medien nennt die Regel und die Person, etwa „Regel ‚Persönliche Videos‘ · Person_A“, und springt zur Regel. Bei mehreren Personen derselben Regel steht die Regel einmal mit „3 Personen“.
- **Trotzdem fehlend** (nach Import mit fehlenden Medien, nach dem Zurückholen, nach einem Rückfall): Die Zeile bleibt, der Editor zeigt „Video fehlt“ und lässt es abwählen. Hat die Person noch andere Videos, laufen die. Hat sie keines mehr, greift die Regel weiter und der Alert spielt unverändert; das Event-Log nennt den Grund.
- **Datei ersetzt** (`POST /media/:id/file`): ID, Name und Verwendung bleiben, nichts zu tun.
- **Alert gelöscht:** Der bestehende Ablauf stellt die Regel um (`planAlertReplacement`, `src/channel/alert-usage.ts`). Die Tabelle bleibt. Spielt keine Variante mehr einen Alert, sagt der Editor: „Diese Regel spielt keinen Alert. Die Videos laufen nicht.“
- **Regel gelöscht:** Die Verweise fallen weg, die Videos bleiben in der Mediathek.
- Die Auslagerung von `mediaReferences` in ein eigenes Modul gehört zu dieser Arbeit: `admin.ts` hat 1.854 Zeilen und darf 2.000 nicht erreichen.

## Verlauf, Zurückholen, Export, Import

**Personendaten.** ID, Login und Anzeigename stehen damit in der Regel, in ihren Ständen im Verlauf und im Export. Listen halten es heute genauso: Mitglieder stehen mit allen drei Angaben im Export (`buildExport`, `src/channel/config-import.ts`) und in den Ständen (`StoredListMember`, `src/channel/changes/state.ts`). Bedingungen mit Nutzer-IDs stehen ebenfalls schon in Regeln. Es kommt keine neue Art von Daten dazu, und der Export bleibt eine Datei des Kanals.

**Verlauf.** Die Tabelle ist Teil von `conditions` und damit von Stand und Fingerabdruck der Regel. Jede Änderung an ihr ist ein normaler Eintrag „Regel geändert“. `ruleReferences` meldet die Videos als Verweise der Art `media`; damit greift auf Kanaldaten einer späteren Version die Sperre für Änderungen, bei denen ein Verweis wegfiele (`losesReferences`).

**Zurückholen.** Wie bei Alerts:

- Liegt ein Video der Tabelle im Papierkorb, kommt es mit zurück (der Weg über `need("media:…")` in `src/channel/changes/target.ts`).
- Ist es endgültig weg, entfernt eine Funktion neben `repairDocument` (`src/channel/changes/repair.ts`) die ID aus der Zeile und meldet `media_missing`. Die Person bleibt, auch ohne Video. Die Bedingung bleibt immer, auch mit leerer Tabelle: Fiele sie weg, griffe die Regel für alle.

**Export.** Die Bedingung geht mit `conditions` unverändert in den Export. `EXPORT_VERSION` bleibt 1.

**Import** (`applyImport`):

- Die Medien-IDs der Tabelle werden wie die der Alerts über `mediaMap` umgeschrieben und zählen zu `referencedMedia`.
- Fehlt ein Video im Zielkanal, steht es in `missing_media`, und der Import fragt nach (`409 missing_references`). Mit Bestätigung entfällt die ID, die Person bleibt.
- Die Verweisprüfung läuft danach wie für jede Regel.

## Namen und Twitch

- **Eingabe:** der Twitch-Name (Login). Ein führendes `@` und Leerzeichen fallen weg.
- **Auflösen:** eine neue lesende Route `GET /users/lookup` mit `login` oder bis zu 100 `ids`, Antwort `{ users: [{ user_id, login, display_name }], not_found: [...] }`. Sie nutzt `getUsersByLogins` und `getUsersByIds` (`src/channel/base.ts`), wie die Listen. Das ist Netzwerk in einer Verwaltungsroute, nicht im Webhook-Pfad. Die Route gehört in die Inventur in `tests/worker/changes-coverage.test.ts`.
- **Speichern:** Das Dashboard schickt ID, Login und Anzeigename; der Server prüft nur die Form, wie `addListMember` (`src/channel/lists.ts`) **(F)**.
- **Name nicht gefunden:** Die Zeile entsteht nicht. Unter dem Feld steht: „Kein Twitch-Konto mit dem Namen ‚…‘ gefunden.“
- **Twitch nicht erreichbar** (`502 helix_unavailable`): „Twitch antwortet gerade nicht. Der Name wurde nicht eingetragen.“ Der Name bleibt im Feld.
- **Person steht schon in der Tabelle:** Keine zweite Zeile. Der Fokus springt auf die vorhandene, dazu: „Person_A steht schon in der Tabelle.“
- **Umbenennung:** Geprüft wird die ID, das Video läuft weiter. Beim Öffnen der Regel fragt der Editor die aktuellen Namen ab und zeigt sie; gespeichert werden sie mit dem nächsten Speichern **(F)**. Antwortet Twitch nicht, stehen die gespeicherten Namen da. Ein gelöschtes Konto bleibt als Zeile mit dem letzten Namen stehen.

## Grenzen

- **100 Personen je Regel.** So viele Werte erlaubt „ist eines von“ heute, so viele Konten fragt ein Helix-Aufruf ab, und die Regel bleibt unter 64 KiB. Wer mehr braucht, legt eine zweite Regel an.
- **10 Videos je Person.** Mehr Abwechslung braucht eine einzelne Person kaum; der Plan jedes Ereignisses trägt die IDs mit.
- Die Mediathek fasst 100 Dateien und 500 MB je Kanal (PRODUCT.md). Das begrenzt die Tabelle in der Praxis früher als diese Zahlen. Siehe [Offene Fragen](#offene-fragen).

## Oberfläche

### Regel-Editor

Der Abschnitt „Video je Person“ steht im Satz-Editor zwischen „wenn“ und „dann“ (`RulesSection.tsx`), mit dem Wort „für“. Er erscheint bei Sub-Regeln, außer bei „Sonst“. Die Bedingung dahinter taucht in der Bedingungsliste (`ConditionsSection`, `ConditionEditor`) nicht auf und der Operator nicht in deren Auswahl.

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

1. Name ins Feld, Enter. Alertwerk fragt Twitch; das Feld zeigt so lange „wird gesucht …“.
2. Die Zeile erscheint, und die Videoauswahl öffnet sich sofort.
3. Videos anhaken, „Übernehmen“ (Enter). Der Fokus geht zurück ins Namensfeld, bereit für die nächste Person.
4. Speichern über den Speicherstand im Kopf, wie jede Regeländerung.

Einstieg:

- Ohne Tabelle steht an der Stelle nur der Link „+ Video je Person“.
- „Aus Vorlage“ (`makeTemplateRule`, `src/dashboard/rules/rule-draft.ts`) bekommt „Persönliche Videos“: eine Sub-Regel mit leerer Tabelle. Sie wird nach dem Anlegen an die erste Stelle sortiert **(F)**; `createRule` fügt sonst vor „Sonst“ ein.

Videoauswahl:

- Ein Dialog nach DESIGN.md (natives `<dialog>`, bis 520 px): Suchfeld, Liste aller Videos der Mediathek mit Länge und Vorschau `▷`, Haken, Zähler „2 gewählt“, „Übernehmen“ und „Abbrechen“. Sortierung: gewählte zuerst, dann die neuesten.
- Die Liste ist der einzige Scrollbereich des Dialogs. Bausteine der Anhakliste aus `MediaChecklist.tsx` werden wiederverwendet, soweit sie nicht am Editor-Store hängen.
- Fußzeile: „Neue Dateien in der Mediathek hochladen →“. Der Entwurf der Regel bleibt dabei erhalten (`kept-drafts.ts`) **(ungeprüft)** für diesen Abschnitt.
- Mehr als zehn angehakt: Der elfte Haken ist gesperrt, mit „Höchstens 10 Videos je Person.“

Zustände und Texte:

| Zustand | Anzeige |
|---|---|
| Tabelle leer | „Noch keine Person eingetragen. Die Regel greift nie.“ |
| Zeile ohne Video | „Video wählen“ an der Zeile, Speichern ist gesperrt |
| Video gelöscht | „Video fehlt“ an der Zeile, in der Auswahl als „Medium fehlt“ abwählbar |
| 100 Personen | Feld gesperrt: „Höchstens 100 Personen je Regel. Lege für weitere eine zweite Regel an.“ |
| Haken „Gilt auch für verschenkte Subs“ | darunter zusätzlich: „Verschenkt eine dieser Personen Subs, läuft ihr Video.“ |
| Variante „Topfi spricht“ | an der Variante: „Übernimmt Topfi, läuft kein persönliches Video.“ |
| Pause eingestellt | an der Pause: „In der Pause läuft für diese Personen nichts, auch nicht die nächste Regel.“ |
| Alert ohne Ziel-Ebene, stumme Ebene, feste Dauer | die Sätze aus [Abspielen](#abspielen) unter der Alert-Auswahl |

Die Sätze unter der Alert-Auswahl brauchen das Alert-Dokument; `AlertChoice.doc` (`src/dashboard/rules/rule-types.ts`) ist dafür vorgesehen. Ob die Regelseite es heute immer lädt, ist **(ungeprüft)**.

Regelliste und Linienplan:

- Die Regel trägt die Markierung „Persönlich“ (`isPersonalRule`, `src/dashboard/rules/gift-rules-ui.ts`, um den Operator ergänzt).
- Der Bedingungssatz (`conditionText`, `src/dashboard/rules/rule-summary.ts`) heißt „Video je Person (3 Personen)“.
- Fehlt ein Video oder hat der Alert keine Ziel-Ebene, zeigt die Zeile ein Warnzeichen mit dem Satz aus dem Editor.

### Verdeckte Regel

- **Regel ohne Bedingungen darüber:** Die bestehende Warnung „Wird nie erreicht, weil ‚…‘ darüber für alle gilt.“ (`hiddenRuleWarning`) gilt ohne Änderung, weil die persönliche Regel eine Bedingung hat.
- **Neu, Regel mit Bedingungen darüber:** Ob sie eine bestimmte Person trifft, lässt sich nicht vorhersagen. Steht über der persönlichen Regel eine aktive Regel, die selbst nicht „Persönlich“ ist, zeigt die Zeile den Hinweis: „‚Ab 12 Monaten‘ steht darüber und geht vor, wenn sie passt. Zieh diese Regel nach oben, wenn das Video der Person immer laufen soll.“ Bei mehreren nennt er die erste und „und 2 weitere“. Der Hinweis steht auch im Reiter „Verschenkte Subs“ an der übernommenen Regel.

### Test

- Im Testbereich der Regel (`RuleTestPanel.tsx`) steht bei einer Regel mit Tabelle die Auswahl „Person“, vorbelegt mit der ersten Zeile. Der Test schickt ID, Login und Anzeigename dieser Person als Testwerte (`fields`). So trägt die Szene ihren Namen, „Bedingungen prüfen“ trifft die Tabelle, und es läuft eines ihrer Videos.
- Das ist nötig, weil ein Test mit `force_rule_id` die Bedingungen überspringt (`evaluateConditions` in `evaluate`): Ohne die Person als Testwert fände der Plan keine Zeile, und der Alert liefe unverändert.
- `ruleTestFields` (`src/dashboard/rules/rule-test-fields.ts`) überspringt die Bedingung wie `in_list` und nimmt stattdessen die gewählte Person.
- Mit „Als Geschenk“ ist die gewählte Person die schenkende.
- **Berührung mit #274:** Dort werden die Testwerte einstellbar und die Knöpfe umbenannt. Die Auswahl „Person“ ist dann einer dieser Testwerte. Wer zuerst landet, bestimmt die Stelle; die zweite Arbeit zieht die Auswahl dorthin um. Diese Spec ändert weder Knopfnamen noch den Dialog der Testwerte.

### Event-Log

- Zusammenfassung mit dem Namen des Videos, wie bei der Medienliste.
- Im Detail: „Persönliches Video: a-1.mp4“. Lief keines: „Kein Video der Person vorhanden, der Alert lief unverändert.“ oder „Der Alert hat keine Video-Ebene, er lief unverändert.“
- Die Spur zeigt die Prüfung als „Abonnent (Nutzer): Video je Person“ mit trifft zu oder trifft nicht zu (`src/dashboard/event-log/condition-text.ts`). Die Tabelle selbst steht nicht in der Spur.

### Tastatur, Screenreader, Größen

- Die Tabelle ist eine Liste (`<ul>`), jede Zeile mit Name, Videos und zwei Knöpfen: „Videos für Person_A wählen“ und „Person_A entfernen“ als zugängliche Namen.
- Reihenfolge: Zeilen von oben nach unten, dann Namensfeld, dann „Hinzufügen“. Enter im Feld fügt hinzu. Nach dem Entfernen geht der Fokus auf die nächste Zeile, sonst ins Feld.
- Hinzufügen, Entfernen, Fehler und der Zähler werden über einen Live-Bereich gemeldet. Fehler stehen in der reservierten Zeile unter dem Feld, damit nichts springt; das Feld trägt `aria-invalid`.
- Im Dialog hakt die Leertaste an, Escape bricht ab, danach liegt der Fokus wieder auf dem Knopf der Zeile.
- **1519 × 739:** Die Tabelle scrollt nicht in sich, sie wächst mit der Seite der Regel. Ab acht Personen erscheint darüber ein Feld „Person suchen“, das die Zeilen filtert. Kein Scrollen im Scrollen, nichts Klebendes.
- **Handy (360 px):** Jede Zeile bricht in zwei: Name, darunter Videos und Knöpfe. Der Dialog nimmt die volle Breite. Lange Namen enden mit Auslassung.
- Farben, Abstände und Chips kommen aus den Tokens in [DESIGN.md](../../DESIGN.md).

## Grenzfälle

| Fall | Verhalten |
|---|---|
| Person nicht in der Tabelle | nächste Regel |
| Anonymes Geschenk | trifft nie zu |
| Person aus der Tabelle verschenkt Subs, Regel ohne Haken | Regel wird nicht geprüft |
| Gesperrte Person | Regel greift, Szene `neutral` |
| Zwei Videos, zwei Subs derselben Person hintereinander | zwei verschiedene Videos |
| Ein Video | jedes Mal dasselbe |
| Tabelle wird geändert, während ein Ereignis wartet | das Ereignis behält die Videos vom Auswerten |
| Video nach dem Auswerten gelöscht | Wahl unter den übrigen; ohne übrige spielt der Alert unverändert |
| Alert der Regel verliert seine Video-Ebene | Alert spielt unverändert, Event-Log nennt den Grund, Regelzeile warnt |
| Alert nach dem Auswerten gespeichert | Ziel-Ebene wird beim Abspielen neu bestimmt |
| Zustellwiederholung nach Verbindungsabbruch | dasselbe Video |
| Replay | gespeicherte Szene, „zuletzt gespielt“ unverändert |
| Topfi übernimmt | kein lokales Video; „zuletzt gespielt“ unverändert |
| Topfi lehnt ab | Ersatz-Alert mit dem Video der Person |
| Pause der Regel aktiv | nichts läuft, nächste Regel wird nicht geprüft |
| Dasselbe Video bei zwei Personen | erlaubt |
| Person in zwei Regeln | obere Regel gewinnt; „zuletzt gespielt“ gilt je Person über beide |
| Import in einen Kanal ohne die Videos | Nachfrage; mit Bestätigung bleiben die Personen ohne Video |
| Rückfall auf älteren Worker | Regel greift nie, allgemeine Regel übernimmt |

## Tests

Worker (`tests/worker`):

- Prüfer der Bedingung: jede Zeile der Tabelle in [Validierung](#validierung), dazu leere Tabelle und Person ohne Video.
- `evaluate`: trifft für Person in der Tabelle, `miss` sonst, anonymes Geschenk, gesperrte Person, weitere Bedingungen, Cooldown, Varianten, Plan trägt Person und Videos. Die Spur enthält die Tabelle nicht.
- Geschenk-Reihenfolge: Regel mit und ohne Haken, Person als Schenkende.
- Ziel-Ebene: alle Zeilen der Tabelle in [Ziel-Ebene](#ziel-ebene).
- Auswahl: nie dasselbe zweimal, ein Video, gelöschtes Video, Zustellwiederholung, Replay, Topfi-Ersatz, Liste des Alerts bleibt unberührt (`media_last_id`, `media_next_id`), parallel geschriebene Aktionsergebnisse bleiben erhalten.
- Szene und Länge: mit und ohne Liste, mit `exact`, mit fester Dauer, mit Zuschnitt, mit `tts.order`.
- Vorladen: genau das Video, das danach läuft; nichts gebunden, solange Topfi übernehmen kann; ein Vorladen je Stand.
- Löschschutz und „Benutzt von“; Verweise in `ruleReferences`.
- Export und Import: IDs umgeschrieben, fehlendes Video mit und ohne Bestätigung.
- Zurückholen: Video aus dem Papierkorb kommt mit, endgültig fehlendes entfällt, Bedingung bleibt.
- `GET /users/lookup`: gefunden, nicht gefunden, Twitch nicht erreichbar; Inventur der Routen.
- Ein älterer Stand der Auswertung ohne den Operator lässt die Regel nicht greifen (Test auf `conditionEvaluation` mit unbekanntem Operator).

Dashboard (`tests/dashboard`, `tests/settings`): Abschnitt, Zustände und Texte, Fokusfolge, Bedingung nicht in der normalen Liste, Speichern erhält unbekannte Bedingungen, Hinweise für verdeckte Regeln, Testwerte der gewählten Person.

E2E (`tests/e2e`, in genau einer Gruppe in `scripts/e2e-groups.json`): Person eintragen, Video wählen, speichern, Test mit dieser Person spielt ihr Video im Overlay; Sub einer anderen Person spielt den allgemeinen Alert. Bildschirmfotos bei 1519 × 739 und 360 × 740.

Fixtures nutzen erfundene Namen und kurze IDs; keine langen Ziffernfolgen.

## Abnahmekriterien

- [ ] Eine Sub-Regel mit Tabelle greift nur für eingetragene Personen; alle anderen bekommen die nächste Regel.
- [ ] Der Alert spielt mit dem Video der Person. Text, Farben, Stimme und Dauer-Einstellung stammen aus dem Alert, „Eigener Text“ aus der Regel.
- [ ] Das Video steht nicht in der Medienliste des Alerts, und deren Abwechslung ist nach dem Abspielen unverändert.
- [ ] Bei mindestens zwei Videos folgt für dieselbe Person nie dasselbe direkt auf sich selbst, ausgenommen die Zustellwiederholung.
- [ ] Verschenkt eine Person aus der Tabelle Subs, läuft ihr Video nur mit dem Haken an der Regel. Anonyme Geschenke treffen nie.
- [ ] Eine umbenannte Person bekommt weiter ihr Video; der Editor zeigt den neuen Namen.
- [ ] Videos mit 2 s, 12 s und 41 s laufen bei „so lang wie das Video“ 2 s, 12 s und 30 s, mit und ohne Medienliste im Alert.
- [ ] Ein zugeschnittenes Video läuft in seinem Ausschnitt; ein Alert mit Sprachablauf endet nicht in der Frist.
- [ ] Vorgeladen wird genau das Video, das danach läuft.
- [ ] Zustellwiederholung und Replay spielen das Video des Ereignisses.
- [ ] Ein zugeordnetes Video lässt sich nicht löschen; die Mediathek nennt Regel und Person.
- [ ] Hat der Alert keine Video-Ebene, speichert die Regel, warnt im Editor und in der Regelzeile, und der Alert spielt unverändert.
- [ ] Die Tabelle übersteht Export und Import; ein fehlendes Video wird gemeldet und entfällt erst nach Bestätigung.
- [ ] Zurückholen einer Regel bringt ihre Tabelle zurück, samt Videos aus dem Papierkorb.
- [ ] Ein nicht auflösbarer Name und ein nicht erreichbares Twitch legen keine Zeile an und sagen, warum.
- [ ] Im Test lässt sich die Person wählen; es läuft eines ihrer Videos mit ihrem Namen.
- [ ] Die Regel trägt „Persönlich“; die Hinweise für verdeckte Regeln erscheinen in beiden Reitern.
- [ ] Der Abschnitt ist vollständig per Tastatur bedienbar und bei 1519 × 739 und 360 px ohne seitliches oder doppeltes Scrollen.
- [ ] Regeln ohne Tabelle verhalten sich in Auswertung, Abspielen, Export und Verlauf wie zuvor; es gibt keine Schemamigration.
- [ ] `pnpm typecheck`, `pnpm lint`, `pnpm test` und `pnpm e2e` sind grün.

## Aufteilung in PRs

1. **Server: Modell und Abspielen.** Vokabular, Prüfer, `evaluate` und Plan, Ziel-Ebene, Auswahl, Szene und Länge, Vorladen, Event-Log, Verweise mit Löschschutz und „Benutzt von“ (samt Auslagerung von `mediaReferences`), Export und Import, Zurückholen. Danach lässt sich das Feature über die API nutzen, und kein Weg verliert oder verfälscht die Tabelle.
2. **Dashboard.** `GET /users/lookup`, Abschnitt im Regel-Editor, Videoauswahl, Vorlage, Regelliste und Hinweise, Test mit Person, Texte im Event-Log, Sprung aus „Benutzt von“. Dazu die Nachträge in `alertwerk-spec.md` (3.4, 4.1) und `docs/api/`.
3. **Später: Raids.** Katalog, Typenliste, Abschnitt für den Typ, Testwerte. Eigenes Issue.

PR 1 ist ohne PR 2 gefahrlos zu veröffentlichen: Ohne Oberfläche legt niemand solche Regeln an.

## Zusammenspiel mit dem Widget-Umbau

Stand: Branch `feat/widgets-1-fundament` gegenüber `origin/main` (17 Commits). Er hebt `SCHEMA_VERSION` und `SCHEMA_TOLERATED_VERSION` auf 18, legt drei Tabellen an, ergänzt die Element-Art `widget` im Verlauf, den Schlüssel `widgets` im Export und die Fähigkeit `widgets` in `KNOWN_OVERLAY_CAPS`.

| Stelle | Widgets | Persönliche Videos | Folge |
|---|---|---|---|
| `src/channel/schema.ts`, `tests/fixtures/changes/schema-18.json` | Version 18 | nichts | kein Konflikt; das ist ein Grund für die Bedingung statt einer Spalte. Mit Spalte stritten beide um Version 18 und um den ersten Eintrag in `STATE_UPGRADES` |
| `src/channel/overlay-caps.ts`, `src/stage.ts` | neue Fähigkeit, Widget-Schicht | nichts | kein Konflikt |
| `src/channel/config-import.ts` | Abschnitt `widgets` in Export und `applyImport` (+114 Zeilen) | Medien der Tabelle in `referencedMedia`, Umschreiben im Regel-Teil | beide ändern `applyImport`; kleine Textkonflikte, inhaltlich unabhängig |
| `src/channel/changes/target.ts`, `apply.ts`, `steps.ts` | Widgets zurückholen | Regel-Reparatur für fehlende Videos, Medien einer Regel mit zurückholen | dieselben Dateien; der Zweite passt an |
| `src/channel/changes/state.ts`, `upgrade.ts` | Art `widget` | nichts (höchstens `ruleReferences`) | kein Konflikt |
| `src/channel/admin.ts` | +44 Zeilen, dann rund 1.900 | Route, `used_by` | Zeilengrenze 2.000; deshalb wandert `mediaReferences` in ein Modul |
| `tests/worker/changes-coverage.test.ts` | neue Routen in der Inventur | `GET /users/lookup` | beide ergänzen dieselbe Liste |
| `tests/worker/channel.test.ts` und andere feste Bestandslisten | Tabellen ergänzt | nichts | kein Konflikt |

**Empfehlung:** Widgets zuerst mergen, persönliche Videos darauf aufsetzen. Der Widget-Branch ist der größere, trägt die Migration und ist weiter. Diese Arbeit braucht kein Schema und lässt sich ohne Umnummerieren rebasen. Verzögert sich der Widget-Branch, kann PR 1 auch vorher landen; dann löst der Widget-Branch die Konflikte in `config-import.ts` und unter `changes/`.

## Verworfene Wege

| Weg | Warum nicht |
|---|---|
| Zuordnung in der Medienliste des Alerts (Eintrag mit Person) | Vom Nutzer entschieden. Die Liste gehört dem Alert und gilt für jede Regel, die ihn spielt; ein Raid-Alert bräuchte dieselbe Pflege noch einmal. Die Auswahl der Liste kennt das Ereignis nicht, und ob die Regel greift, hinge an einem Dokument, das die Auswertung nicht liest |
| Zuordnung zentral am Medium („dieses Video gehört Person A“) oder an der Person (eigene Tabelle Person → Videos) | Dann fehlt die Aussage, bei welchem Ereignis und mit welchem Alert es läuft; die Regel müsste trotzdem darauf verweisen. Ein Video für Sub und ein anderes für Raid bräuchte ein zweites Merkmal. Reihenfolge und Vorrang stünden nicht mehr in der Regelliste, wo sie heute nachzulesen sind |
| Ein Alert je Person | Der Ausgangspunkt des Issues: jede Änderung an Text oder Farben wäre in jedem Alert nachzuziehen, und die Grenze liegt bei 100 Alerts (`ALERT_LIMIT`) |
| Eigene Spalte `personal_media` an `rule` | Schemamigration, erster Schritt in `STATE_UPGRADES`, Fixture, jedes `INSERT INTO rule`; Konflikt mit Version 18 der Widgets; beim Rückfall griffe die Regel für alle |
| Feld neben `conditions.all` | Keine Migration, aber jede Stelle, die „ohne Bedingung“ an `all.length === 0` erkennt, läse die Regel falsch; beim Rückfall griffe sie für alle |
| Tabelle an der Alert-Aktion einer Variante | Ob die Regel greift, ist eine Frage der ganzen Regel, nicht einer Variante; bei 80 % Alert und 20 % Topfi müsste die Tabelle doppelt gepflegt werden |
| Eine Liste (Material › Listen) als Tabelle, Videos an den Mitgliedern | Listen sind kanalweit und dienen mehreren Regeln; ein Video am Mitglied wäre wieder die Zuordnung an der Person |
| Wahl schon beim Auswerten | Topfi und Priorität ändern danach noch, ob und wann das Ereignis spielt; die Rotation liefe ins Leere |
| Bild-Ebene durch das Video ersetzen | läuft ohne Ton und Wiederholung, siehe [Ziel-Ebene](#ziel-ebene) |
| Vorauswahl je Alert wie bei der Liste | Die Kandidaten hängen an der Person, nicht am Alert |
| Name erst beim Speichern auflösen | Der Fehler käme spät und fern von der Zeile; der Server müsste im Speicherweg der Regel auf Twitch warten |

## Offene Fragen

1. **Gesperrte Person in der Tabelle.** Greift die Regel, und läuft das Video im neutralen Alert? **Empfehlung: ja**, wie bei jeder persönlichen Regel heute; Name, Avatar und Nachricht bleiben verborgen. Die Alternative (gesperrte Personen treffen die Tabelle nie) ist ein kleiner Zusatz in der Auswertung.
2. **Alert ohne Video-Ebene.** Speichern mit Warnung oder Speichern sperren? **Empfehlung: Warnung.** Der Alert kann seine Video-Ebene auch später verlieren, sperren schützt davor nicht.
3. **Grenzen 100 Personen und 10 Videos.** **Empfehlung: so lassen.** Enger wird es zuerst an der Mediathek mit 100 Dateien je Kanal; reicht das für die geplanten Videos nicht, ist das ein eigenes Thema.
4. **Neue Regel aus der Vorlage an die erste Stelle.** **Empfehlung: ja**, sonst steht sie unter den allgemeinen Regeln und der Hinweis „geht vor“ erscheint sofort.
