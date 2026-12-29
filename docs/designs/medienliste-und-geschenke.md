# Medienliste je Alert und Sub-Regeln für verschenkte Subs

Diese Spec ergänzt [alertwerk-spec.md](alertwerk-spec.md), vor allem die Abschnitte 2.3 (Architekturregeln) und 7.1 (Alert-Dokument).

Drei Teile, drei PRs: **Teil 1** (Liste mit Videos, Bildern und GIFs), danach **Teil 2** (verschenkte Subs), zuletzt **Teil 3** (Sounds in der Liste), sobald entschieden ist, was dabei zu sehen ist. Die Schemaversionen folgen der Veröffentlichung: Teil 1 belegt Version 14, Teil 2 setzt auf dem veröffentlichten Teil 1 auf und belegt Version 15.

**(F)** markiert eine Festlegung dieser Spec, die weder vom Nutzer noch im Issue vorgegeben ist.

## Ziel und Nicht-Ziele

Ziel:

- Ein neues Video kommt so in den Stream: in der Mediathek hochladen, im bestehenden Alert in der Liste anhaken, speichern. Regeln bleiben dabei unberührt.
- Ein Alert spielt je Ereignis zufällig einen Eintrag seiner Liste, nie zweimal direkt hintereinander denselben.
- Eine einzige Regel deckt Sub, Resub und Geschenk ab, etwa mit 80 % Video-Alert und 20 % Topfi.
- Persönliche Alerts für einzelne Personen gehen dem allgemeinen Alert vor.

Nicht-Ziele:

- Gewichte je Eintrag, feste Reihenfolge, Listen über mehrere Alerts hinweg.
- Sounds als Listeneinträge in Teil 1 und 2, siehe [Teil 3](#teil-3-sounds-in-der-liste). Der feste Sound eines Alerts (`sound_media_id`) bleibt, wie er ist.
- Hochladen im Alert-Editor. Der Upload bleibt in der Mediathek.
- Regeln mit frei wählbaren mehreren Ereignistypen.
- Änderungen an `src/topfi.ts` und `src/channel/topfi.ts`.

## Entscheidungen

| Entscheidung | Verworfen | Grund |
|---|---|---|
| Die Liste hängt an einer vorhandenen Video- oder Bild-Ebene | Liste in der Regel | Jede Regel mit diesem Alert müsste gepflegt werden |
| Dasselbe | Neuer Ebenentyp | Bestehende Alerts müssten umgebaut werden; Position, Größe und Animation gibt es an der Ebene schon |
| Auswahl direkt vor dem Abspielen | Auswahl beim Auswerten der Regel | Priorität, Verdrängung und Topfi ändern danach noch die Reihenfolge |
| Alle Einträge gleich wahrscheinlich | Gewichte | Kein Bedarf; Anhaken soll genügen |
| Die Vorauswahl zum Vorladen gehört dem Alert **(F)** | Vorauswahl je Ereignis | Ein überholendes Ereignis könnte sonst denselben Eintrag spielen oder einen nicht geladenen brauchen |
| Haken an der Sub-Regel | Mehrere Ereignistypen je Regel, gemeinsame Regelliste | Die Reiter bleiben wie sie sind, bestehende Regeln auch |
| Persönlicher Alert beim Verschenken nur, wenn die persönliche Regel den Haken hat | Immer (Issue-Text) | So gewollt; je Regel einstellbar, siehe [Persönliche Alerts](#persönliche-alerts) |

## Teil 1: Medienliste

### Datenmodell

Das Alert-Dokument bleibt bei `v: 2`. Beide Erweiterungen sind optional; ohne sie verhält sich ein Dokument exakt wie bisher.

**`media_list: { ids: number[] }`** an einer `video`- oder `image`-Ebene:

- 1 bis 100 verschiedene Medien-IDs. Erlaubt sind die Arten `video` und `image` (auch GIF), jede andere meldet `media_kind`. Alle müssen beim Speichern vorhanden und nicht zum Löschen vorgemerkt sein. Gespeichert werden nur IDs, keine Arten; weitere Arten brauchen später keine Umstellung der Dokumente.
- Höchstens eine Ebene je Alert hat eine Liste (Fehlercode `multiple_media_lists`).
- `media_id` bleibt Pflicht und ist der erste Eintrag, dessen Art zum Ebenentyp passt. So bleibt die Ebene gültig, wenn die Liste wegfällt. Es dient Kachel und Standardvorschau.
- Enthält die Liste ein Video, ist die Ebene vom Typ `video`, sonst `image` **(F)**. So behalten Ton und Wiederholung ihren Platz. Der Editor stellt den Typ beim Anhaken um; ID, Geometrie und Animation bleiben.
- Genau ein Bild oder Video angehakt: gespeichert wird wie heute nur `media_id`, ohne Liste.

**`duration.exact: true`** schaltet die genaue Länge ein, siehe [Dauer](#dauer). Nur mit `mode: "media"` wirksam; dann gilt `1000 ≤ min_ms ≤ 30000` und `max_ms = 30000`.

**Schema:** Eine angehängte Migration auf Version 14 ergänzt `alert` um zwei Spalten, beide `INTEGER` und `NULL` erlaubt:

- `media_last_id`: zuletzt gespielter Eintrag
- `media_next_id`: vorgeladener nächster Eintrag

Schreiben in diese Spalten ändert weder `revision` noch `updated_at`, damit ein offener Editor keinen Konflikt meldet.

**Je Ereignis:**

- `plan.media_choice: { alert_id, layer_id, media_id, forced? }` ist die verbindliche Wahl.
- `render.media_choice: { media_id, name, kind }` ist der Stand für das Event-Log. Er bleibt nur, wenn die gespielte Szene die Ebene der Wahl enthält; fehlt sie (anonymer Cheer, gesperrte Person, Ebene nur im Zustand normal), nennt das Log kein Medium. `plan.media_choice` bleibt davon unberührt, damit ein vor dem Senden zurückgelegtes Ereignis denselben Eintrag trifft.

### Auswahl und Persistenz

Die Auswahl läuft synchron am Anfang von `buildAndSendReservedAlert` (`src/channel/stage.ts`), vor jedem Netzwerkzugriff. Damit gilt sie auch für den Topfi-Ersatz-Alert; Signatur und Aufrufort bleiben gleich. Alles geschieht in einer Transaktion, die `plan` und `render` neu liest, weil parallel laufende Aktionen dieselben Spalten schreiben:

1. Steht für diesen Alert schon eine Wahl in `plan`, ist das Medium vorhanden und noch in der Liste, gilt sie weiter.
2. Sonst gilt `media_next_id`, sofern vorhanden, in der Liste und ungleich `media_last_id`.
3. Sonst wird gleichverteilt unter den vorhandenen Einträgen gewählt, ohne `media_last_id`. Bei nur einem vorhandenen Eintrag entfällt der Ausschluss.
4. Wahl in `plan` und `render` schreiben, `media_last_id` setzen, `media_next_id` leeren.

Weitere Regeln:

- **Wiederholung eines Ereignisses geht vor:** Wird ein Alert vor dem Senden zurückgelegt und neu vorbereitet, spielt er seinen gespeicherten Eintrag, auch wenn ein überholender Alert gerade denselben gespielt hat. Das ist die einzige Ausnahme vom Wiederholungsverbot.
- „Zuletzt gespielt“ wird beim Wählen gesetzt, nicht beim bestätigten Start. Scheitert die Zustellung endgültig, wird der Eintrag beim nächsten Mal übersprungen; das ist unschädlich **(F)**. Ein zurückgelegtes Ereignis behält seine Wahl, verbucht sie aber erneut als `media_last_id` und leert `media_next_id`, falls dort derselbe Eintrag steht. Sonst könnte ein frisches Ereignis denselben Eintrag direkt danach noch einmal spielen.
- **Maßgeblich ist der Stand beim Wählen.** Wird das Medium in den Sekunden danach gelöscht, während Avatar, Text und Stimme vorbereitet werden, fehlt es für dieses Mal wie heute, der Rest des Alerts läuft **(F)**.
- Beim abschließenden Schreiben von `render` bleiben `media_choice` und parallel geschriebene Aktionsergebnisse erhalten. Ausnahme: Enthält die gespielte Szene die Ebene der Wahl nicht, entfällt `render.media_choice`.
- Zufällige Tests durchlaufen dieselben Schritte. Erzwungene Tests und Replays ändern beide Spalten nie, auch nicht, wenn ein Ereignis zurückgelegt wurde.
- Ist kein Eintrag mehr vorhanden, entfällt die Ebene wie heute bei fehlendem Medium, und der Rest des Alerts läuft.
- Wurde die Liste zwischenzeitlich entfernt, läuft das Dokument, wie es ist.
- Der Zufall ist für Tests austauschbar.

### Auflösung zur Szene

Eine freie Funktion wendet die Wahl auf eine Kopie des Dokuments an, bevor `resolveScene` läuft. Server und Editor-Vorschau nutzen dieselbe Funktion:

- `media_id` und `type` der Ebene werden die des Eintrags. Ein Bild in einer Video-Ebene verliert `audio` und `loop`.
- Fehlt eine Wahl, weil kein Eintrag mehr vorhanden ist, entfällt die Ebene.

Die Länge wird daneben berechnet und über `options.visualMs` übergeben. Diese Funktion bekommt das **ursprüngliche** Dokument, die Wahl und den tatsächlichen Zustand (`neutral` bei gesperrter Person oder anonymem Cheer), nicht die umgewandelte Kopie: Dort fehlt die Angabe, dass es eine Liste gab.

### Dauer

Die genaue Länge gilt für **neue Alerts** und für bestehende, **sobald dort eine Liste angelegt wird**. Der Editor setzt dann `exact`, `mode: "media"` und `min_ms: 6000`. `min_ms` ist hier die Anzeigezeit für alles ohne eigene Länge, ein weiteres Feld ist nicht nötig **(F)**. Das Merkmal bleibt, auch wenn die Liste später wieder auf ein Medium schrumpft **(F)**. „Feste Dauer“ bleibt wählbar und gilt dann für jeden Eintrag.

| Gespielt wird | Sichtbare Länge mit `exact` |
|---|---|
| Video | genau seine Länge, auch unter 4 s, höchstens 30 s |
| Bild oder GIF | `min_ms`, Feld „Bilder und GIFs zeigen“, Vorgabe 6 s; mit längerem festen Sound dessen Länge, höchstens 30 s |
| Medium ohne bekannte Länge, kein vorhandener Eintrag oder Listen-Ebene im Zustand nicht sichtbar **(F)** | wie Bild |
| Alert ohne Liste | längstes sichtbares Video mit bekannter Länge, sonst wie Bild |

- Mit Liste entscheidet allein der gewählte Eintrag. Andere Video-Ebenen und nicht gewählte Einträge zählen nicht mit, auch nicht in `deadline_ms`.
- Nur TTS kann darüber hinaus verlängern, mit der heutigen Formel. Die sichtbare Länge ist bei `exact` auf 56 s begrenzt, damit die Frist in 60 s passt. Ohne `exact` bleibt es bei 60 s.
- Der feste Sound endet bei `exact` mit dem sichtbaren Ende **(F)**: Ist ein Video zu sehen, bestimmt es die Länge, und der Sound endet mit dem Bild. Dafür bekommt die Szene ein optionales Feld für die Abspiellänge des Sounds, und das Overlay wertet das Abschneiden als normales Ende. Ohne diese Änderung liefe ein langer Sound in die Frist, und das Ereignis stünde als fehlgeschlagen im Log.
- `duration_ms` ist beim Upload auf 60 s gekappt und kann `NULL` sein, etwa bei WebM ohne Längenangabe.
- Ist ein Video zugeschnitten, zählt überall in dieser Tabelle die Länge seines Ausschnitts statt der Dateilänge; ein kurzes Video mit „Video wiederholen“ läuft so lange wie „Bilder und GIFs zeigen“ (Spec 7.1).

**Startzeit (F):** Heute startet das Overlay die Uhr beim Empfang des Alerts, die Ladezeit ginge also vom Ende des Videos ab. Bei `exact` mit sichtbarem Video starten Uhr, Eingangsanimationen, Sound und TTS gemeinsam, sobald das Video abspielbar ist, spätestens nach 2 s. Bis dahin ist nichts zu sehen. Ein Ladefehler beendet das Warten sofort. Ohne `exact` bleibt der Start wie heute.

Das Overlay meldet `started` erst bei diesem gemeinsamen Beginn, beim Wiederverbinden nur für schon begonnene Wiedergaben. Reißt die Verbindung während der Ladephase ab, verwirft das Overlay den Alert, und der Server stellt ihn mit derselben Wahl erneut zu. Er läuft also genau einmal.

**Frist (F):** Bei `exact` ist `deadline_ms` die sichtbare Länge einschließlich TTS-Vorlauf, plus 2 s Startreserve, plus 2 s wie heute, gerechnet ab Zustellung. Die Obergrenze bleibt überall bei 60 s. Ohne `exact` bleiben Formel und Grenze unverändert.

**Schon geöffnete Overlays** mit altem Code ignorieren die neuen Szenenfelder bis zum Neuladen der OBS-Quelle. Eine Aushandlung der Fähigkeiten lohnt dafür nicht **(F)**; der PR nennt das Neuladen als Schritt nach dem Deploy.

### Ton

- Neue Video-Ebenen haben Ton an. Gibt es im Alert schon eine hörbare Video-Ebene, startet die neue stumm, weil höchstens eine erlaubt ist.
- Wird eine Bild-Ebene durch Anhaken zur Video-Ebene, gilt dieselbe Regel. Bestehende Video-Ebenen behalten ihre Einstellung.
- Die Sprachausgabe liegt über dem Videoton, wie heute: Ohne festen Sound spricht sie ab Sekunde 0. Ist „Text vorlesen“ an und startet eine hörbare Video-Ebene sofort, steht im Reiter „Alert“: „Die Stimme spricht über den Ton des Videos.“ Mit „Start: Nach der Sprachausgabe“ beginnt das Video erst nach der Stimme ([alert-ablauf.md](alert-ablauf.md)).
- Eine duplizierte hörbare Video-Ebene ist stumm. Eine duplizierte Listen-Ebene verliert die Liste und behält `media_id` **(F)**.

### Vorladen

`prefetchIfDue` (`src/channel/stage.ts`) bestimmt den nächsten Alert wie bisher:

- Hat dessen Ereignis schon eine Wahl, wird dieser Eintrag geladen.
- Sonst wird `media_next_id` festgelegt (ungleich `media_last_id`) und geladen. Ist dort schon ein gültiger Eintrag, bleibt er.

Die Vorauswahl gehört dem Alert. Überholt ein Ereignis mit höherer Priorität und nutzt denselben Alert, spielt es den schon geladenen Eintrag; das überholte Ereignis bekommt danach einen neuen. Vorgeladen werden nur dieser Eintrag, die übrigen Ebenen und der feste Sound, nie die ganze Liste.

- Der gewählte Eintrag steht an erster Stelle, damit ihn die Grenze von zehn Medien nie verdrängt.
- Als Video wird er ganz vorgeladen, nicht nur seine Metadaten. Für andere Videos bleibt es bei den Metadaten, ebenso für das Ersatzvideo, solange Topfi das Ereignis übernehmen kann.
- Vorgeladen wird auch, wenn der nächste Alert erst während der laufenden Wiedergabe eintrifft oder sich der Kopf der Warteschlange ändert. Den Anstoß gibt der Scheduler, nie der Webhook-Pfad selbst. Das Vorladen wartet nicht auf Netzwerkarbeit desselben Ticks.
- Je Stand der Warteschlange wird höchstens einmal vorgeladen, auch wenn der Versuch scheitert.

### Replay und Event-Log

- Ein Replay spielt die gespeicherte Szene und damit denselben Eintrag. Ist das Medium gelöscht, fehlt es wie heute.
- Die Ereignisliste zeigt den gespielten Eintrag in der Zusammenfassung, etwa „Video-Alert · jubel.webm“. Das Detail zeigt Name und Art. Gemeint ist die heutige Zusammenfassung, ergänzt um den Mediennamen.
- Name und Art stammen aus `render`, bleiben also nach Umbenennen oder Löschen lesbar. Lief der Clip nicht, weil die Ebene in der gespielten Szene fehlt, steht kein Medium im Log.

### Test und Vorschau

- „Test senden“ im Alert-Editor spielt immer den geöffneten Alert in seiner gespeicherten Fassung, nicht mehr über die Regeln.
- Ist ein Eintrag der gespeicherten Liste zur Vorschau gewählt, spielt der Test genau diesen, sonst einen zufälligen.
- Bei ungespeicherten Änderungen steht am Knopf „Gespielt wird die gespeicherte Fassung“. Vor dem ersten Speichern ist der Knopf gesperrt.
- `/test` nimmt dafür `force_alert_id`, optional `force_alert_record_id` (Datensatz-ID, schützt vor einer neu vergebenen Alert-ID) und optional `force_media_id` an, nur für Tests und nicht zusammen mit `force_rule_id` oder `force_choice`. Das Medium muss in der gespeicherten Liste stehen.
- Der Test führt genau eine Alert-Aktion aus, keine Regel und keine weiteren Aktionen. Die Spur nennt als Grund einen Alert-Test.
- Regeltests bleiben im Regel-Editor unverändert.
- Die Vorschauwahl ist reiner Editor-Zustand und macht den Alert nicht „geändert“.

### Mediathek

`mediaReferences` zählt alle Listeneinträge, je Alert einmal. Damit zeigt die Mediathek die Verwendung, und der Löschschutz (`409 in_use`) greift auch für Einträge.

### Oberfläche

Die Anhakliste ersetzt im Inspector die Medienauswahl von Video- und Bild-Ebenen:

```
Medien                          3 gewählt
[ Suchen …                               ]
( Alle ) ( Videos ) ( Bilder )
┌────────────────────────────────────────┐
│ [x] jubel.webm      Video · 12 s    [▷]│
│ [x] feuerwerk.mp4   Video · 41 s    [▷]│
│       wird nach 30 s abgeschnitten     │
│ [ ] konfetti.gif    GIF             [▷]│
└────────────────────────────────────────┘
Bei jedem Alert läuft zufällig eines der gewählten Medien.
Bilder und GIFs zeigen   [ 6 ] Sekunden
Neue Dateien in der Mediathek hochladen →
```

- Die Liste zeigt Videos, Bilder und GIFs, keine Sounds. Videos stehen zuerst, darin jeweils die neuesten oben **(F)**. Anhaken ändert die Reihenfolge nicht.
- `▷` zeigt den Eintrag in der Editor-Vorschau, auch wenn er nicht angehakt ist; ein zweiter Klick hebt die Wahl auf.
- Unbekannte Länge: „Länge unbekannt, läuft 6 s“ mit dem eingestellten Wert.
- Nichts angehakt: „Mindestens ein Medium wählen“, Speichern ist gesperrt.
- Gelöschte Einträge bleiben als „Medium fehlt“ sichtbar und lassen sich abwählen.
- Hat schon eine andere Ebene eine Liste, erlaubt diese Ebene nur ein Medium. Ein Hinweis nennt die andere Ebene **(F)**.
- „Bilder und GIFs zeigen“ erscheint, wenn `exact` gesetzt ist, und ersetzt dort die Felder für Mindest- und Höchstdauer.
- Alle Elemente sind per Tastatur bedienbar (Leertaste hakt an), der Fokus ist sichtbar, der Zähler wird Screenreadern gemeldet. Farben und Abstände kommen aus den Tokens in [DESIGN.md](../../DESIGN.md). Die Liste funktioniert bei 360 px Breite.

### Grenzfälle

| Fall | Verhalten |
|---|---|
| Verbindungsabbruch nach dem Senden | der Alert wird nicht noch einmal gesendet |
| Gewähltes Medium vor dem Abspielen gelöscht oder abgewählt | neue Wahl unter den übrigen |
| Zwei Einträge, einer gelöscht | der übrige läuft jedes Mal |
| Zwei Alerts mit denselben Medien | „zuletzt gespielt“ gilt je Alert, Wiederholung über Alerts hinweg ist möglich |
| Alert wird während der Wiedergabe gespeichert | die laufende Wiedergabe bleibt, die nächste nutzt die neue Liste |
| Alert dupliziert | Liste wird übernommen, beide Spalten sind leer |

### Kompatibilität und Migration

- Vorhandene Dokumente, Starter-Alerts neuer Kanäle und Dokumente aus der API ohne die neuen Felder werden weder umgeschrieben noch anders abgespielt.
- Nach der Migration startet älterer Code nicht mehr, weil er höhere Schemaversionen ablehnt. Ein Rollback braucht deshalb eine neue Version.
- Die Testhelfer, die alte Schemastände herstellen, müssen die neuen Spalten mit entfernen.

### Modulgrenzen

Neue Logik liegt in freien Funktionen: Auflösung und Länge unter `src/shared/`, Auswahl, Vorladen und Alert-Test als eigene Module unter `src/channel/`. `admin.ts` ist nahe an der Grenze von 2.000 Zeilen und bekommt nur Aufrufe.

### Akzeptanzkriterien

- [ ] Ein hochgeladenes Video ist nach Anhaken und Speichern Teil der Auswahl; keine Regel wurde geändert.
- [ ] Bei mindestens zwei Einträgen folgt nie derselbe direkt auf sich selbst, auch nicht bei überholendem Prioritäts-Ereignis oder Topfi-Ersatz-Alert. Ausgenommen ist nur die Zustellwiederholung.
- [ ] Ein vor dem Senden zurückgelegtes Ereignis und ein Replay spielen den Eintrag des Ereignisses. Nach einem zurückgelegten Ereignis wählt ein frisches Ereignis einen anderen Eintrag.
- [ ] Bricht die Verbindung in der Ladephase ab, läuft der Alert genau einmal, mit derselben Wahl.
- [ ] Die Auswahl überschreibt keine parallel geschriebenen Aktionsergebnisse in `plan` und `render`.
- [ ] Erzwungener Test und Replay lassen `media_last_id` und `media_next_id` unverändert, ein zufälliger Test nicht.
- [ ] Videos mit 2 s, 12 s und 41 s laufen 2 s, 12 s und 30 s; mit längerem TTS verlängert sich der Alert.
- [ ] Ein verzögert ladendes Video (unter 2 s) läuft trotzdem vollständig; lädt es gar nicht, läuft der Alert nach 2 s ohne es weiter.
- [ ] Ein fester Sound, der länger ist als das Video, endet mit dem Bild; das Ereignis steht als abgespielt im Log.
- [ ] Ein GIF mit festem Sound von 9 s läuft 9 s.
- [ ] Ein langer nicht gewählter Eintrag verändert weder Länge noch Frist.
- [ ] Vorgeladen wird genau der Eintrag, der danach läuft, nicht die ganze Liste.
- [ ] Trifft der nächste Alert während der Wiedergabe ein, wird sein Eintrag vorgeladen, auch wenn gerade Netzwerkarbeit läuft.
- [ ] Ein kurzes Video mit festem Sound und langer Sprachausgabe endet nicht in der Frist.
- [ ] Ein Dokument ohne neue Felder ergibt dieselbe Szene und Frist wie zuvor.
- [ ] Die erste neue Video-Ebene hat Ton, eine zweite ist stumm.
- [ ] „Test senden“ spielt den geöffneten Alert auch ohne passende Regel und löst keine Regelaktionen aus.
- [ ] Das Event-Log nennt den Eintrag auch nach Umbenennen und Löschen.
- [ ] Ein Medium, das nur in einer Liste vorkommt, lässt sich nicht löschen.
- [ ] Das Speichern im Editor meldet keinen Konflikt, weil inzwischen ein Alert lief.
- [ ] Die Migration von jedem unterstützten Schemastand läuft durch.
- [ ] Die Liste ist vollständig per Tastatur bedienbar.

## Teil 2: Sub-Regeln für verschenkte Subs

### Datenmodell

- `rule` bekommt per angehängter Migration auf Version 15 die Spalte `include_gifts INTEGER NOT NULL DEFAULT 0`.
- Migration 12 ruft `eventSubTypes` auf, bevor es diese Spalte gibt. Die Abfrage muss ohne sie auskommen und behandelt den Haken dann als aus. Sonst starten neue Kanäle und alte Schemastände nicht.
- Erlaubt ist der Wert nur bei `alertwerk.sub`, auch bei „Sonst“. Die aus alten Daten übernommene Regel für alle Verlängerungen (`is_legacy_fallback`) ist ausgenommen **(F)**.
- Fehlt das Feld beim Anlegen, gilt `false`; fehlt es beim Ändern, bleibt der gespeicherte Wert **(F)**. Umschalten erhöht die Revision der Regel.

### Reihenfolge bei einem Geschenk

Für `channel.subscription.gift` gilt diese Liste, die erste passende Regel gewinnt:

1. Geschenk-Regeln ohne „Sonst“
2. Sub-Regeln mit Haken in ihrer Sub-Reihenfolge, einschließlich Sub-„Sonst“ mit Haken
3. Geschenk-„Sonst“

Ein Sub-„Sonst“ mit Haken verdeckt also das Geschenk-„Sonst“.

Eine freie Funktion unter `src/shared/` liefert diese Liste für Server und Dashboard, als Kopien mit fortlaufender `position`. `evaluate`, `remoteFieldsForEvaluation` und `pendingDecisionCooldownScopes` sortieren weiter nach `position` und behalten damit die Reihenfolge; auch die Nummern im Event-Log stimmen ohne Änderung. Gespeicherte Positionen bleiben, wie sie sind.

| Stelle | Anpassung |
|---|---|
| Auswertung und Nachladen entfernter Felder | nutzt die zusammengeführte Liste |
| `ruleSnapshotIsCurrent` | vergleicht dieselbe Liste, damit Änderungen an Sub-Regeln auffallen |
| `readRules` für Verwaltung und Umsortieren | bleibt bei den eigenen Regeln des Typs |
| `force_rule_id` | nimmt bei einem Geschenk auch Sub-Regeln mit Haken an |
| Regel-Vorschau | kann eine Sub-Regel mit Haken als Geschenk prüfen |
| `eventSubTypes` | abonniert Geschenke auch, wenn nur eine aktive Sub-Regel mit Haken sie braucht |
| `cooldownOrderingEventTypes` | bleibt unverändert, siehe Cooldown |

### Verhalten

- **Cooldown:** Eine Regel hat einen Cooldown, egal ob Sub oder Geschenk ihn auslöst. Beim Cooldown je Person zählt bei Geschenken die schenkende Person. Maßgeblich ist, wer zuerst ausgewertet wird. Wartet ein Sub noch auf Daten, kann ein kurz danach eintreffendes Geschenk vorgehen; es läuft trotzdem genau ein Alert. Dafür wird der Cooldown beim Übernehmen einer ausstehenden Entscheidung in derselben Transaktion noch einmal geprüft. Eine Sperre über beide Typen würde auch unabhängige Geschenk-Regeln aufhalten **(F)**.
- **Bedingungen:** Felder, die es nur bei Subs gibt (Monate, Streak, Nachricht, Art des Subs, `is_gift`), treffen bei Geschenken nie zu, auch nicht verneint. Das betrifft auch „Geschenkt ist nein“.
- **Beschenkte** bleiben stumm. `systemFilter` erledigt das schon; dazu kommt nur ein Regressionstest.
- **Zähler** je Ereignistyp (Session, Rate, Combo) zählen weiter getrennt.
- **Text:** Monate, Streak und Nachricht sind bei Geschenken leer. „verschenkt 1 Abos“ wird in Ereignisphrase und Event-Log zu „verschenkt 1 Abo“.

### Persönliche Alerts

Eine persönliche Regel ist eine Regel, die nur für bestimmte Personen gilt: Bedingung auf ID, Login oder Name mit „ist“, „ist eines von“ oder „ist in Liste“ **(F)**. Beispiel mit zwei Sub-Regeln in dieser Reihenfolge:

| Regel | Haken |
|---|---|
| 1. Persönlich für Person A | aus |
| 2. Allgemein, ohne Bedingung | an |

| Ereignis | Es läuft |
|---|---|
| Person A subt oder verlängert | nur der persönliche Alert |
| Person A verschenkt Subs | der allgemeine Alert |
| Jemand anderes subt, verlängert oder verschenkt | der allgemeine Alert |

Das weicht bewusst vom Issue-Text ab. Soll der persönliche Alert auch beim Verschenken laufen, bekommt auch diese Regel den Haken; es zählt dann die schenkende Person. Anonyme Geschenke treffen nie eine persönliche Regel.

### Oberfläche

```
Reiter „Subs“                        Reiter „Verschenkte Subs“
1  Person A      [Persönlich]        1  Ab 10 Subs
2  Alle Subs     [auch Geschenke]       Alle Subs   [aus Subs]  Öffnen →
   Sonst                                Sonst
```

- Im Sub-Regel-Editor steht der Haken „Gilt auch für verschenkte Subs“, Voreinstellung aus. Ist er gesetzt, steht darunter: „{event} passt sich dem Ereignis an, {months} ist bei verschenkten Subs leer.“
- Ist er gesetzt und enthält die Regel eine Nur-Sub-Bedingung, steht dort: „Diese Regel trifft bei verschenkten Subs nie zu, weil … nur bei Subs vorkommt.“ Speichern bleibt möglich.
- Der Reiter „Verschenkte Subs“ zeigt übernommene Sub-Regeln genau an der Stelle, an der sie geprüft werden. Sie sind gekennzeichnet, dort nicht sortierbar und führen per Link zur Sub-Regel. Der Zähler am Reiter zählt nur eigene Regeln **(F)**.
- Verdeckt ein Sub-„Sonst“ mit Haken das Geschenk-„Sonst“, steht das an der verdeckten Regel **(F)**.
- Persönliche Regeln tragen die Markierung „Persönlich“. Steht eine aktive Regel ohne Bedingungen darüber, warnt die Zeile in jedem Reiter: „Wird nie erreicht, weil … darüber für alle gilt.“ Hat die verdeckte Regel selbst keine Bedingungen, folgt der Satz „Soll mal das eine, mal das andere laufen, nimm beide in eine gemeinsame Regel.“ (im Sub-Reiter nur bei gleichem Haken „auch Geschenke“; „Sonst“ bekommt den Hinweis nicht). Im Sub-Reiter steht statt „nie erreicht“ der Hinweis „Greift nur noch bei verschenkten Subs, weil … darüber für alle Subs gilt.“, wenn die Regel den Haken hat, keine Sub-only-Bedingung trägt und auch in der Prüfreihenfolge der Geschenke nicht verdeckt ist. Dieselbe Warnung („Wird nie erreicht“) steht im Reiter „Verschenkte Subs“ an übernommenen Regeln, die eine Regel ohne Bedingungen verdeckt.
- Beim Testen einer Sub-Regel mit Haken lässt sich „Als Sub“ oder „Als Geschenk“ wählen.
- Das Event-Log nummeriert die Schritte eines Geschenks nach Prüfreihenfolge, passend zum Reiter **(F)**.

### Grenzfälle

| Fall | Verhalten |
|---|---|
| Sub-Regel mit Haken ist deaktiviert | gilt für keines der Ereignisse und löst kein Abo aus |
| Haken wird geändert, während eine Geschenk-Auswertung aussteht | wie heute bei Geschenk-Regeln: Neu geprüft wird nur, wenn Zähler beteiligt sind, sonst gilt der Stand beim Beginn der Auswertung **(F)** |
| Beschenkung trifft vor oder nach dem Geschenk ein | genau ein Alert, für das Geschenk |
| Filter für Plattform- oder anonyme Geschenke ist an | gilt wie heute vor allen Regeln |

### Kompatibilität und Migration

Ohne gesetzten Haken sind Auswertung, Cooldown, Abos und Anzeige unverändert, abgesehen von der Einzahl im Text. Für den Rollback gilt dasselbe wie in Teil 1. Neue Logik liegt als freie Funktion vor, nicht in der Klassenkette.

### Akzeptanzkriterien

- [ ] Eine Sub-Regel mit Haken und 80/20-Varianten löst bei Sub, Resub und Geschenk aus.
- [ ] Alle Fälle aus [Persönliche Alerts](#persönliche-alerts) verhalten sich wie beschrieben, auch mit Haken an der persönlichen Regel.
- [ ] Die Reihenfolge stimmt in Auswertung, Vorschau, Reiter und Event-Log überein.
- [ ] Ein Cooldown durch einen Sub sperrt dieselbe Regel für ein Geschenk und umgekehrt. Ein wartender Sub hält kein Geschenk auf, und beide zusammen lösen die Regel nur einmal aus.
- [ ] Ohne eigene Geschenk-Regel wird der Geschenk-Typ abonniert, sobald eine aktive Sub-Regel den Haken hat, und danach wieder abbestellt.
- [ ] Beschenkte bleiben in beiden Ankunftsreihenfolgen stumm, auch bei verzögerter Freigabe.
- [ ] Wo heute eine geänderte Geschenk-Regel eine ausstehende Auswertung neu anstößt, tut es auch eine geänderte Sub-Regel mit Haken.
- [ ] Umsortieren im Geschenk-Reiter ändert keine Sub-Regel.
- [ ] Der Hinweis zu Nur-Sub-Bedingungen und die Warnungen zu verdeckten Regeln erscheinen in beiden Reitern.
- [ ] Ein Geschenk mit einem Sub heißt in Alert, TTS und Event-Log „1 Abo“.
- [ ] Die Migration läuft aus leerer Datenbank, von Version 11 und von Version 14.
- [ ] Ohne gesetzten Haken laufen alle bisherigen Regeltests unverändert.

## Teil 3: Sounds in der Liste

Eigener PR, erst wenn der offene Punkt entschieden ist.

**Offen:** Was ist zu sehen, wenn ein Sound gewählt wird? Möglich sind nur der restliche Alert (Text, Avatar) oder zusätzlich ein festes Bild.

Schon klar:

- `media_list.ids` nimmt dann auch `audio` an. Vorhandene Dokumente bleiben gültig, es braucht keine Migration.
- Ein gewählter Sound ersetzt für dieses Abspielen den festen Sound. Ist die Listen-Ebene im Zustand nicht sichtbar, spielt er nicht.
- Er läuft in genau seiner Länge, höchstens 30 s.
- Offen bleibt bis dahin auch, wie `media_id` bei einer Liste nur aus Sounds belegt wird und was beim Duplizieren einer solchen Ebene geschieht.
- Anhakliste, Filter, Event-Log und Alert-Test behandeln Sounds wie die anderen Einträge.

## Risiken

| Risiko | Umgang |
|---|---|
| Das Video lädt länger als 2 s, dann fehlt ihm hinten die restliche Ladezeit | Vorladen des nächsten Eintrags; harte Grenze, damit die Bühne nie hängt |
| Änderungen am Overlay (Start, Sound-Ende) betreffen alle Alerts | nur wirksam, wenn die neuen Szenenfelder gesetzt sind; E2E-Test für beide Fälle |
| Haken an Regeln mit „Geschenkt ist nein“ wirkt scheinbar nicht | Hinweis im Editor |
| Kein einfacher Rollback nach der Migration | Migration vor dem Merge gegen alle Schemastände testen |
