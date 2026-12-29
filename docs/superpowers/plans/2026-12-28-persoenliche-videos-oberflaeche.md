# Persönliche Videos, PR 2 (Oberfläche): Umsetzungsplan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Im Regel-Editor lässt sich eine Sub-Regel mit Personentabelle anlegen und pflegen: Name eintragen, Videos wählen, speichern, mit einer Person testen. Regelliste, Event-Log, Mediathek und Änderungsverlauf sagen verständlich, was die Tabelle tut. Issue #277, Umfang: Punkt 2 im Abschnitt „Aufteilung in PRs“ der Spec.

Grundlage ist [persoenliche-videos.md](../../designs/persoenliche-videos.md), im Folgenden „Spec“, vor allem „Oberfläche“, „Namen und Twitch“, „Grenzen“, „Grenzfälle“, „Tests“ und „Abnahmekriterien“. Der Server-Teil ist mit #279 gemergt ([Plan](2026-12-28-persoenliche-videos-server.md)). Dieser Plan wiederholt die Spec nicht; er legt fest, was dort offen bleibt: Module, Verträge, Reihenfolge, Dateibesitz. Er enthält bewusst keinen Code. Maßgeblich ist der Name, nicht die Zeile. Ausgangsstand ist `de22c37` (`origin/main`), Branch `feat/persoenliche-videos-ui`.

## Was dieser PR nicht enthält

- Änderungen an Auswertung, Auswahl, Szene, Vorladen, Import, Zurückholen (PR 1). Kein Eingriff in `src/index.ts`, `src/channel/base.ts`, `src/topfi.ts`, `src/channel/topfi.ts`, `src/stage.ts`.
- Den Umbau aus #274 (Testwerte einstellbar, Knöpfe umbenennen). Die Auswahl „Person“ kommt in das vorhandene Fenster der Testzeile; Knopfnamen und Haken bleiben. Landet #274 später, zieht es die Auswahl zu den Testwerten um.
- Raids (PR 3), Bilder oder Sounds je Person, Hochladen im Regel-Editor.
- Neue Zeichen im Linienplan. Er zeigt heute weder „Persönlich“ noch Warnungen; dort ändert sich nur der Bedingungssatz (siehe B6).
- Schemamigration, neues `hello.caps`, neue öffentliche Methode des `ChannelObject`.

## Am Code geprüft

Jede Aussage der Spec, auf die sich ein Task stützt, ist gegen `de22c37` geprüft. Abweichungen und Lücken:

| Nr. | Spec sagt | Code | Folge |
|---|---|---|---|
| B1 | `GET /users/lookup` ist eine neue Route; PR 2 berührt die Inventur | Alle nicht eigens behandelten `GET` unter `/api/c/<id>` reicht `handleChannelApi` samt Query an das `ChannelObject` durch. `getUsersByLogins` und `getUsersByIds` gibt es in `base.ts` | Die Route steht nur in `handleRulesCrud` (`admin.ts`), als Aufruf einer freien Funktion. `src/index.ts` und `base.ts` bleiben unberührt; in der Inventur kommt eine Zeile in `CHANNEL_ROUTES` dazu (Task 2) |
| B2 | Bausteine der Anhakliste aus `MediaChecklist.tsx` werden wiederverwendet | Die Komponente hängt ganz am Editor-Store (`useEditor`, `store.actions`), ihre Helfer sind nicht exportiert, ihr CSS liegt in `editor.css`, das nur der Alert-Editor lädt | Eigener Dialog mit eigenem CSS in `rules.css`. Wiederverwendet werden `effectiveDurationMs`, `mediaTrim` (`src/shared/media-trim.ts`), `trimRangeLabel` (`VideoTrimDialog.tsx`) und `mediaSeconds` (`MediaPreview.tsx`) (Task 3) |
| B3 | Zeile mit fehlendem Video: „Video fehlt“ zum Abwählen | `validateRuleReferences` lehnt jedes Speichern einer Regel ab, deren Tabelle ein fehlendes oder im Papierkorb liegendes Video nennt (`media_reference`), auch den Ein/Aus-Schalter der Regelzeile, der die ganze Regel schickt. Dasselbe gilt seit jeher für einen fehlenden Alert (`alert_reference`), eine fehlende Liste (`reference`) und ein fehlendes Webhook-Ziel. Schreibfehler der Regeln laufen über `useWrite` zu `displayError`, nicht über `ruleError` | Die Meldung kommt über einen eigenen Text im Schreibweg (B13). Ausschalten bleibt, wie bei den anderen Verweisen, erst nach der Reparatur möglich: Eine Ausnahme im Server müsste gesendete und gespeicherte Regel vergleichen und gälte dann für alle Verweise; das ist kein kleiner, eindeutiger Eingriff. Die Regel richtet mit fehlendem Video keinen Schaden an, der Alert spielt unverändert. Steht so im PR-Text (Tasks 3, 7 und 11) |
| B4 | Warnung „… hat keine Video-Ebene“ gilt auch für die Medienliste an einer Bild-Ebene | `personalMediaTarget` liefert dort `null`, auch wenn daneben eine Video-Ebene liegt; der Satz wäre dann falsch | Eigener Satz für diesen Fall (Task 1); Spec in Task 10 ergänzen |
| B5 | Vorlage „Persönliche Videos“ in `makeTemplateRule` | Die Vorlagen stehen an drei Stellen: Namen und Sperre im Menü (`RuleListPanel.tsx`), Sperre in `makeTemplate` (`RulesSection.tsx`), Inhalt in `makeTemplateRule`, dessen letzter Zweig jede unbekannte Vorlage als „Stammraider“ füllt | Eine Tabelle der Vorlagen in `rule-draft.ts`, die alle drei lesen (Tasks 5 und 7) |
| B6 | „Regelliste und Linienplan“: Markierung, Satz, Warnzeichen | `LinePlan.tsx` zeigt für keine Regel Chips oder Warnungen, nur Name, Bedingungssatz und Ziel; auch die vorhandene Markierung „Persönlich“ und „Wird nie erreicht“ fehlen dort | **Bewusste Abweichung von der Spec:** Im Linienplan ändert sich nur der Satz (kommt über `conditionText` von selbst). Markierung und Warnungen stehen in der Regelliste und im Reiter „Verschenkte Subs“ (Task 5). Zeichen im Linienplan wären ein neuer Baustein für alle Regeln und gehören zu #194. Task 9 prüft am Bildschirm, ob das trägt; erst danach berichtigt Task 10 die Spec |
| B7 | „An erste Stelle sortiert“ nach dem Anlegen | `POST /rules` kennt keine Position und fügt vor „Sonst“ ein; `POST /rules/reorder` setzt die ganze Reihenfolge, verlangt `expected_revisions` **und** `expected_record_ids` für jede Regel der Linie und erhöht die Revision jeder verschobenen Regel | Das Dashboard sortiert nach dem Anlegen mit einem zweiten Aufruf um und übernimmt dessen Antwort, damit Editor und beiseitegelegte Entwürfe die neuen Revisionen tragen. Kein Eingriff in `createRule` (Task 7, Vertrag „Speichern“) |
| B8 | Zurückholen: Text zu `media_missing` unterscheidet nicht | Der Server meldet für „endgültig gelöscht“, „abgewählt“ und „kein Video“ denselben Code ohne Grund | Ein Satz, der alle Fälle deckt; kein neuer Code im Server (Task 4) |
| B9 | Verlauf zeigt nur die Zahl der Personen | Stände tragen Medien-IDs, aber keine Mediennamen (`refs` kennt nur Alerts und Listen) | Der Verlauf nennt die geänderten Personen mit der Zahl ihrer Videos und, wo die Mediathek das Video noch kennt, dessen Namen (Task 4) |
| B10 | Namensfeld und „Hinzufügen“ stehen unter den Zeilen | DESIGN.md: „Aktionen … stehen über wachsenden Listen, nie darunter“ | Es gilt die Spec: Die neue Zeile entsteht direkt über dem Feld, wie „+ Bedingung“ im selben Satz. „Person suchen“ steht über der Liste. In DESIGN.md als Ausnahme des Regelsatzes vermerken (Task 10) |
| B11 | Nachträge in `docs/api/` | Dort liegt nur die Topfi-Ergänzung | Task 10 prüft, ob sie Testwege nennt; sonst kein Nachtrag. Die Route steht in `alertwerk-spec.md`, Abschnitt 9 |
| B12 | Die Spec nennt keinen Weg, die Tabelle wieder loszuwerden | Der Schutz aus PR 1 zeigt sie nur lesend, ohne „entfernen“. `src/rules.ts` wertet eine leere Tabelle als Nichttreffer, eine Regel ohne Bedingungen als Treffer für alle | Textaktion „Tabelle entfernen“, nur bei leerer Tabelle; hatte die gespeicherte Regel eine Tabelle, steht bis zum Speichern ein Warnsatz im Abschnitt (siehe „Festlegungen“) |
| B13 | Fehlertexte über `ruleError` | Speichern, Schalter und Umsortieren laufen über `useWrite` ohne eigenes `onError`; dessen Standardweg zeigt den Konfliktdialog und sonst `displayError`. `ruleError` erreicht nur Laden, Prüfen und Testen | `useWrite` bekommt eine optionale Angabe „eigener Fehlertext“, die nur den letzten Schritt (`displayError`) ersetzt; der Konfliktdialog bleibt. `ruleError` bekommt nur den Text zum Test (Task 7) |
| B14 | Videos der Mediathek sind wählbar | `GET /media` liefert auch Einträge, deren Datei fehlt, mit `file_missing: true` (nur gesetzt, wenn der Server es geprüft hat). Die Verweisprüfung beim Speichern kennt das Merkmal nicht | Eigener Zustand „Datei fehlt“ in Zeile und Dialog; ohne das Merkmal gilt die Datei als vorhanden (Tasks 1 und 3) |
| B15 | Hinweis „Zieh diese Regel nach oben“ auch im Reiter „Verschenkte Subs“ | `mergeGiftRules` stellt eigene Geschenk-Regeln immer vor übernommene Sub-Regeln; die übernommene Zeile lässt sich dort nicht ziehen | Im Geschenk-Reiter eigene Sätze je nach Herkunft der Regel darüber (Tasks 1 und 5); Spec in Task 10 berichtigen |

Bestätigt und tragend: `GET /alerts` liefert `doc`, `stripInertMedia` nimmt dabei nur `media_id` von Ebenen ohne Medium weg, die Ziel-Ebene des Dashboards gleicht also der des Servers. `POST /rules/…/preview` übernimmt `user_id` aus `fields` unverändert (`mergeFixtureFields`), `POST /test` ersetzt sie (`makeTestFixture`) und kennt `force_person_id` schon. `JumpTarget` kennt `{ kind: "rule", ruleId }`. `GET /media` und `GET /media/trash` liefern Art, Länge und Zuschnitt. Zu große Anfragen antworten `413 body_too_large`. `E2E_PORT` stellt den Port der E2E-Läufe um. Der Widget-Branch (`feat/widgets-2-hot-words`, Stand `3623f4f`) ändert weder `src/dashboard/` noch `scripts/e2e-groups.json`.

## Sichtbare Texte

Wörtlich aus der Spec, soweit sie dort stehen. In der Oberfläche stehen Namen in „…“ (wie im Entwurf der Spec), die einfachen Anführungszeichen der Spec-Tabellen kommen nur vom Zitat im Zitat. Festlegungen dieses Plans sind mit **(P)** markiert.

| Stelle | Text |
|---|---|
| Kopf des Abschnitts | Wort „für“, „Video je Person“, rechts „3 Personen“ (bei einer „1 Person“) |
| Einstieg ohne Tabelle | „+ Video je Person“ |
| Unter der Tabelle | „Greift nur für diese Personen. Alle anderen prüft Alertwerk mit der nächsten Regel.“ |
| Tabelle leer | „Noch keine Person eingetragen. Die Regel greift nie.“ |
| Leere Tabelle loswerden **(P)** | „Tabelle entfernen“ |
| Tabelle entfernt, gespeicherte Regel hat eine; keine weitere Bedingung **(P)** | „Ohne Tabelle greift diese Regel nach dem Speichern für alle Subs, nicht mehr nur für die eingetragenen Personen.“ |
| Dasselbe, mit weiteren Bedingungen **(P)** | „Ohne Tabelle greift diese Regel nach dem Speichern für alle, auf die die übrigen Bedingungen passen.“ |
| Namensfeld | Platzhalter „Twitch-Name“, Knopf „Hinzufügen“ |
| Während der Abfrage | „wird gesucht …“ |
| Name nicht gefunden | „Kein Twitch-Konto mit dem Namen „…“ gefunden.“ |
| Twitch nicht erreichbar | „Twitch antwortet gerade nicht. Der Name wurde nicht eingetragen.“ |
| Ungültige Eingabe **(P)** | „Ein Twitch-Name hat höchstens 25 Zeichen: Buchstaben, Ziffern und Unterstrich.“ |
| Person steht schon drin | „Person_A steht schon in der Tabelle.“ |
| 100 Personen | „Höchstens 100 Personen je Regel. Lege für weitere eine zweite Regel an.“ |
| Zeile ohne Video | „Video wählen“ |
| Video im Papierkorb | „Video liegt im Papierkorb“, Aktion „Zurückholen“ |
| Video endgültig weg | „Video fehlt“; im Dialog „Medium fehlt“ |
| Datei des Videos fehlt **(P, B14)** | „Datei fehlt“, in Zeile und Dialog hinter dem Namen des Videos |
| Knöpfe der Zeile | sichtbar „Videos“ und „×“; zugängliche Namen „Videos für Person_A wählen“, „Person_A entfernen“ |
| Suche ab acht Personen | „Person suchen“; ohne Treffer **(P)** „Keine Person gefunden.“ |
| Dialog | Titel **(P)** „Videos für Person_A“, „Suchen …“, „2 gewählt“, „Übernehmen“, „Abbrechen“, „Höchstens 10 Videos je Person.“, „Neue Dateien in der Mediathek hochladen“ |
| Dialog, Mediathek ohne Videos **(P)** | „Noch keine Videos hochgeladen.“ |
| Ziel: Liste | „Das Video der Person läuft statt der Medienliste von „Sub-Alerts“.“ |
| Ziel: ein Video | „Das Video der Person läuft statt „jubel.webm“.“ |
| Ziel: mehrere Video-Ebenen | „Das Video der Person läuft statt des Videos der Ebene „Hauptvideo“.“ |
| Kein Ziel | „„Sub-Alerts“ hat keine Video-Ebene. Das Video der Person kann dort nicht laufen, der Alert spielt unverändert.“ |
| Kein Ziel, Liste an Bild-Ebene **(P, B4)** | „Die Medienliste von „Sub-Alerts“ liegt auf einer Bild-Ebene. Das Video der Person kann dort nicht laufen, der Alert spielt unverändert.“ |
| Stumme Ebene | „Die Ebene „Hauptvideo“ ist stumm. Das Video der Person läuft ohne Ton.“ |
| Feste Dauer | „„Sub-Alerts“ läuft fest 8 s. Längere Videos werden abgeschnitten.“ |
| Keine Variante spielt einen Alert | „Diese Regel spielt keinen Alert. Die Videos laufen nicht.“ |
| Variante „Topfi spricht“ | „Übernimmt Topfi, läuft kein persönliches Video.“ |
| Pause eingestellt | „In der Pause läuft für diese Personen nichts, auch nicht die nächste Regel.“ |
| Haken für Geschenke | „Verschenkt eine dieser Personen Subs, läuft ihr Video.“ |
| Regel über 64 KiB | „Die Regel ist zu groß. Verteile die Personen auf zwei Regeln.“ |
| Speichern abgelehnt, Video fehlt **(P, B3)** | „Ein Video in „Video je Person“ fehlt. Öffne die Regel und wähle es ab oder hol es zurück.“ |
| Bedingungssatz | „Video je Person (3 Personen)“, „Video je Person (1 Person)“ |
| Regel darüber geht vor | „„Ab 12 Monaten“ steht darüber und geht vor, wenn sie passt. Zieh diese Regel nach oben, wenn das Video der Person immer laufen soll.“; bei mehreren „„Ab 12 Monaten“ und 2 weitere stehen darüber und gehen vor, wenn sie passen. …“ **(P, Mehrzahl)** |
| Regel darüber, Reiter „Verschenkte Subs“, übernommene Sub-Regel darüber **(P, B15)** | „„Ab 12 Monaten“ steht darüber und geht vor, wenn sie passt. Zieh diese Regel im Reiter „Subs“ nach oben, wenn das Video der Person immer laufen soll.“ |
| Regel darüber, Reiter „Verschenkte Subs“, eigene Geschenk-Regel **(P, B15)** | „„Großes Geschenk“ ist eine Geschenk-Regel und geht bei verschenkten Subs vor, wenn sie passt. Übernommene Sub-Regeln stehen immer dahinter.“; bei mehreren „„Großes Geschenk“ und 2 weitere sind Geschenk-Regeln und gehen bei verschenkten Subs vor, wenn sie passen. …“ |
| Warnung der Regelzeile, Video fehlt **(P)** | „Bei Person_A fehlt ein Video.“; bei mehreren „Bei 3 Personen fehlt ein Video.“ (auch für „Datei fehlt“) |
| Neue Regel ließ sich nicht hochsortieren **(P)** | „Regel gespeichert. Sie steht noch unten: Zieh sie nach oben, damit sie zuerst geprüft wird.“ |
| Test | Feld „Person“ |
| Test, Person nicht in gespeicherter Tabelle **(P)** | „Diese Person steht nicht in der gespeicherten Tabelle. Speichere die Regel und teste erneut.“ |
| Event-Log, Spur | „Abonnent (Nutzer): Video je Person“ (Feldname aus dem Katalog, bei Geschenken der dortige) |
| Event-Log, Detail | „Persönliches Video: a-1.mp4“; „Kein Video der Person vorhanden, der Alert lief unverändert.“; „Der Alert hat keine Video-Ebene, er lief unverändert.“ |
| „Benutzt von“ | „Regel „Persönliche Videos“ · Person_A“; ab zwei Personen „Regel „Persönliche Videos“ · 3 Personen“ |
| Zurückholen, `media_missing` **(P, B8)** | „Das Medium „…“ kommt nicht mit zurück: Es ist endgültig gelöscht oder vom Zurückholen ausgenommen. Es fehlt danach.“ |

## Verträge

### `GET /users/lookup` (Task 2)

- Query: genau eines von `login` (ein Name in der Form von `isLogin`) oder `ids` (1 bis 100 verschiedene Twitch-IDs, durch Komma getrennt). Beides oder keines: `400 validation_failed`, Feld `login`, Code `ambiguous_shape`. Falsche Form: Feld `login` mit Code `member` oder Feld `ids` mit Code `members`. Bei einem Formfehler geht keine Anfrage an Twitch.
- Antwort `200 { users: [{ user_id, login, display_name }], not_found: [...] }`. `users` in der Reihenfolge der Frage; `not_found` nennt den gefragten Namen (klein geschrieben) oder die IDs ohne Treffer. Ein unbekannter Name ist `200` mit leerem `users`, kein Fehler: Das Dashboard braucht beide Fälle in einer Form.
- Twitch nicht erreichbar oder nicht eingerichtet: `502 helix_unavailable`, wie die Listen-Route.
- Jede Rolle des Kanals darf fragen. Die Route liest nur und schreibt keinen Eintrag im Verlauf.
- Der Antworttyp steht in `src/shared/personal-media.ts` und gilt für Server und Dashboard.

### `src/dashboard/rules/personal-media-draft.ts` (neu, Task 1)

Reine Funktionen über einem Regelentwurf, ohne React. Alle Stellen des Dashboards ändern die Tabelle nur hierüber.

- **Lesen:** Zeilen des Entwurfs (über `readPersonalMedia`), ob er eine Tabelle hat, ob sein Regeltyp eine haben darf (`PERSONAL_MEDIA_RULE_TYPES`, nicht „Sonst“, nicht `is_legacy_fallback`).
- **Sichtbare Bedingungen:** die Bedingungen ohne die Tabelle, jede mit ihrem Index in `conditions.all`. Bearbeiten und Entfernen laufen weiter über diesen Index.
- **Ändern**, jeweils als neuer Entwurf: Tabelle anlegen (leere Bedingung am Ende von `all`, nur wenn die Grenze der Bedingungen es zulässt), Person anhängen, Person entfernen, Videos einer Person setzen, Tabelle entfernen. Eine vorhandene Tabelle bleibt an ihrem Platz in `all`; alle anderen Bedingungen und unbekannte Schlüssel bleiben unverändert.
- **Eingabe säubern:** führendes `@` und Leerraum weg, klein schreiben; Ergebnis ist der Name oder „ungültig“.
- **Prüfen vor dem Hinzufügen:** voll (100), schon vorhanden (Vergleich über `user_id`, vor der Abfrage zusätzlich über den Namen, wenn Twitch ihn für die gespeicherte Regel heute bestätigt hat).
- **Speicherbar:** nicht, solange eine Zeile kein Video hat. Eine leere Tabelle ist speicherbar.
- **Tabelle verloren:** für gespeicherte Regel und Entwurf, ob die gespeicherte eine Tabelle hat und der Entwurf keine, und ob der Entwurf dann noch andere Bedingungen hat. Daraus folgt der Warnsatz.
- Die letzte Person zu entfernen lässt die leere Tabelle stehen; nur „Tabelle entfernen“ nimmt die Bedingung weg.
- **Namen auffrischen:** Entwurf plus eine Zuordnung ID → Login und Anzeigename ergibt den Entwurf mit den heutigen Namen; IDs ohne Antwort behalten ihre gespeicherten. Ändert sonst nichts.
- **Satz:** „Video je Person (3 Personen)“. `personalMediaText` in `rule-conditions.ts` nutzt ihn.

### `src/dashboard/rules/personal-media-notes.ts` (neu, Task 1)

Reine Funktionen, die Sätze liefern. Eingaben sind Regel oder Entwurf, die Alerts mit `doc`, und der Stand der Mediathek als zwei Zuordnungen: vorhandene Medien (ID → Name, Art, Länge, Zuschnitt) und Papierkorb (ID → Name). Fehlt die Mediathek noch (lädt oder Fehler), liefern die Funktionen zu Medien nichts, statt Videos für fehlend zu erklären.

- **Zustand einer Zeile:** je Video `ok`, `file_missing` (Eintrag da, `file_missing` ist `true`), `trashed` oder `missing` (auch: kein Video), dazu die Namen der vorhandenen. Fehlt das Merkmal `file_missing`, gilt `ok`.
- **Hinweise zu einem Alert** (für eine Variante): Ziel-Satz oder Warnung nach `personalMediaTarget`, dazu „stumm“ und „feste Dauer“. Ohne `doc` nichts. Der Fall „ein Video“ nennt den Namen des Mediums; ist er unbekannt, gilt der Satz mit dem Namen der Ebene. „Feste Dauer“ heißt `duration.mode === "fixed"`, die Sekunden aus `max_ms`, deutsch formatiert.
- **Ob die Regel überhaupt einen Alert spielt** (Alert oder Topfi mit Ersatz-Alert in irgendeiner Variante).
- **Warnungen der Regelzeile:** fehlende oder im Papierkorb liegende Videos und Videos ohne Datei (ein Satz mit Person oder Anzahl) und jede Warnung „kein Ziel“ der Alerts, die die Regel spielt; jede nur einmal. Ziel-Sätze und Hinweise ohne Warncharakter gehören nicht in die Zeile.
- **Regel darüber geht vor** (`gift-rules-ui.ts`): für eine eingeschaltete Regel mit Tabelle die eingeschalteten Regeln darüber, die Bedingungen haben und nicht „Persönlich“ sind. Gibt es darüber eine Regel ohne Bedingungen, gilt nur die vorhandene Warnung „Wird nie erreicht“. Die Reihenfolge kommt vom Aufrufer (im Reiter „Verschenkte Subs“ die zusammengeführte Liste). Das Ergebnis trennt nach Herkunft: eigene Geschenk-Regeln und Sub-Regeln. Im Geschenk-Reiter gibt es je Herkunft einen Satz (B15), die Geschenk-Regeln zuerst; im Reiter „Subs“ den Satz der Spec.

### Mediathek und Namen im Editor (`personal-media-library.ts`, Task 3)

- Ein Hook liefert den Stand der Mediathek für die Regelseite: Abfragen von `GET /media` und `GET /media/trash` unter den vorhandenen Schlüsseln (`keys.media`, `keys.mediaTrash`), nur wenn die Seite aktiv ist und eine Regel der Linie eine Tabelle hat oder der Abschnitt offen ist. Ergebnis sind die beiden Zuordnungen aus dem Vertrag oben (die vorhandenen Medien mit `file_missing`, wenn der Server es nennt), ein Ladezustand und „neu laden“.
- **Namen auffrischen:** eine Abfrage `ids` für die Personen der **gespeicherten** Regel, Schlüssel `keys.userLookup` mit den sortierten IDs, ohne Wiederholung bei Fehlern. Das Ergebnis ist nur Anzeige und macht den Entwurf nicht ungespeichert; gespeichert werden die Namen mit dem nächsten Speichern (Task 7). Fehler und `not_found` zeigen still die gespeicherten Namen.
- **Name auflösen:** ein Aufruf `login`, Ergebnis gefunden, nicht gefunden oder nicht erreichbar.
- **Zurückholen:** `POST /media/:id/restore` wie im Papierkorb der Mediathek (`MediaTrash.tsx`): Live-Rückfrage, Meldung „Medium zurückgeholt.“, danach `keys.media` neu laden. Wirkt sofort, nicht über den Speicherstand.

### `PersonalMediaSection` und `VideoPickerDialog` (Task 3)

Beide Bausteine bekommen alles über Props und kennen `RulesSection` nicht.

- **Abschnitt**, Props in Worten: Entwurf, „Entwurf ändern“, Kanal, Bearbeitungsstand, „Tabelle verloren“ (aus Task 1), ob die Grenze der Bedingungen erreicht ist, Stand der Mediathek, aufgefrischte Namen. Er rendert nichts, wenn der Regeltyp keine Tabelle haben darf.
  - **„Entwurf ändern“ nimmt eine Änderung, keinen fertigen Entwurf:** eine Funktion vom heutigen Entwurf zum neuen. Der Abschnitt schreibt nie einen Entwurf zurück, den er früher gelesen hat. So gehen Änderungen, die während einer Abfrage oder bei offenem Dialog an anderer Stelle geschehen, nicht verloren.
  - **Bearbeitungsstand:** ein Zähler des Aufrufers. Er wechselt bei jedem Regelwechsel, bei „Verwerfen“, beim Ersetzen durch eine Vorlage (auch derselben Linie), beim Zurückkommen eines beiseitegelegten Entwurfs und nach dem Speichern. Der Schlüssel der Regel (`selectedKey`) genügt dafür nicht: Er bleibt bei „Verwerfen“ und zwischen zwei Vorlagen gleich. Wechselt der Stand, verfallen laufende Abfragen, Eingaben, Fehlertext und offener Dialog; „Tabelle entfernen“ setzt den Abschnitt ebenso zurück.
  - **Nach jeder Antwort von Twitch** prüft der Abschnitt am heutigen Entwurf neu: Tabelle noch da, Person nicht schon drin, Grenze nicht erreicht. Sonst entsteht keine Zeile. „Übernehmen“ im Dialog setzt die Videos nur, wenn die Person noch in der Tabelle steht.
- **Dialog**, Props: Name der Person, Videos der Mediathek, gewählte IDs (auch solche, die es nicht mehr gibt), Ladezustand, Kanal, „Übernehmen“ mit der neuen Liste, „Abbrechen“. Er ändert nichts, bis „Übernehmen“ gedrückt ist; die Reihenfolge der IDs ist die des Anhakens, vorhandene zuerst unverändert.

### Test (Tasks 6 und 7)

- `rule-test-person.ts` (neu): aus einer Regel die wählbaren Personen; die wirksame Wahl (gewählte ID, wenn sie in der Tabelle steht, sonst die erste Zeile, ohne Tabelle keine); die zusätzlichen Testwerte. Für „Nur prüfen“: `user_id`, `user_login`, `user_name`. Für „Testen“: `user_login`, `user_name` und im Rumpf `force_person_id`. Mit „Als Geschenk“ dieselben Felder; `giftTestFields` lässt sie durch.
- `RuleTestPanel` bekommt drei optionale Props: Personen, gewählte ID, „Person gewählt“. Ohne Personen zeigt es nichts Neues.

### Speichern (Task 7)

- Variante „speichern“ von `MutationVariables` bekommt ein optionales Merkmal „an erste Stelle“. `performRuleWrite` legt an, lädt die Liste und schickt dann `POST /rules/reorder` nach dem vorhandenen Vertrag (wie die Variante „umsortieren“): `ids` sind die ziehbaren Regeln mit der neuen vorn, also ohne „Sonst“ und ohne die übernommene Verlängerungsregel; `expected_revisions` und `expected_record_ids` nennen **jede** Regel der Linie aus der eben geladenen Liste. Steht die neue Regel dort nicht mit der Identität aus der Antwort des Anlegens, wird nicht umsortiert.
- Gelingt das Umsortieren, ist seine Antwort das Ergebnis: `rules` ist die Liste daraus, `saved` die neue Regel **aus dieser Liste** (mit der erhöhten Revision), nicht die aus der Antwort des Anlegens. `MutationResult` nennt, ob das Umsortieren gelang. Schlägt es fehl (auch mit Konflikt, weil jemand gleichzeitig sortiert hat), bleibt die Regel gespeichert, es gibt keinen zweiten Versuch, und die Meldung sagt es (Text oben).
- Das Umsortieren verschiebt alle anderen Regeln und erhöht ihre Revision. Der Speicherweg zieht deshalb beiseitegelegte Entwürfe und den Editor mit der Liste nach, über denselben Weg wie das Umsortieren von Hand (`rebaseDrafts` mit der Liste davor und danach).
- **Fehlertexte im Schreibweg (B13):** `rule-write.ts` bekommt eine Funktion, die für einen Schreibfehler einen eigenen Satz liefert oder nichts: `413 body_too_large` und `media_reference` oder `media_kind` an einem Pfad der Tabelle. `useWrite` bekommt dafür eine optionale Angabe, die nur den Standardtext ersetzt; Konflikte behalten ihren Dialog, alle anderen Aufrufer bleiben unverändert. Das gilt für „Speichern“ und für den Ein/Aus-Schalter.
- Das Merkmal gilt für jede **neu** angelegte Regel mit Tabelle, ob aus der Vorlage oder von Hand (siehe „Festlegungen“).

## Gestaltung

Bildschirm des Nutzers: 1519 × 739. Handy ab 360 px. DESIGN.md gilt; neue Farben, Schatten oder Bausteine gibt es nicht.

- **Platz im Satz:** eine eigene `satz-section` zwischen „wenn“ (`ConditionsSection`) und „dann“ (`OutcomesSection`), mit dem Wort „für“ in der linken Spalte wie „und“, „dann“, „danach“. Ohne Tabelle steht dort nur die Textaktion „+ Video je Person“ (unterstrichen, bündig, wie „+ Bedingung“). Hatte die gespeicherte Regel eine Tabelle und der Entwurf keine mehr, steht darüber der Warnsatz „Ohne Tabelle greift diese Regel nach dem Speichern für …“ mit dem Warnzeichen, in der Hinweisfarbe der Oberfläche und als `role="status"`. Er bleibt, bis gespeichert oder verworfen ist; eine Rückfrage beim Klick wäre beim späteren Speichern schon vergessen.
- **Tabelle:** ein `<ul>`, ein Kind der Section (das Wort links spannt nur zwölf Zeilen). Je Zeile Name (Anzeigename, Login als `title`), Videos als Text mit Komma, „Videos“ und „×“. Kein Kasten um die Tabelle, keine Karte in der Karte; Zeilen 44 px, getrennt durch eine Linie in `line`. Namen und Videolisten enden mit Auslassung, voll bei Hover und Fokus.
- **Zustände in der Zeile:** anstelle der Videoliste. „Video wählen“ ist eine Textaktion, die den Dialog öffnet. „Video liegt im Papierkorb“, „Video fehlt“ und „Datei fehlt“ tragen das Warnzeichen der Oberfläche (`Icon`), kein Gelb als Schmuck; hat die Person daneben vorhandene Videos, stehen deren Namen davor.
- **Kein Scrollen im Scrollen, nichts Klebendes:** Die Tabelle hat keine eigene Höhe und kein `overflow`; sie wächst mit der Seite. Ab acht Personen steht darüber „Person suchen“ (filtert nach Anzeigename und Login, ändert nichts am Entwurf).
- **Feld und Fehlerzeile:** Namensfeld 36 px und „Hinzufügen“ unter den Zeilen (B10), darunter eine reservierte Zeile (18 bis 36 px) für „wird gesucht …“ und Fehler, damit nichts springt. Das Feld trägt bei Fehlern `aria-invalid` und verweist mit `aria-describedby` auf die Zeile. Während der Abfrage sind Feld und Knopf gesperrt (`aria-busy`).
- **Hinweise:** die Sätze zu Alert, Topfi, Pause und Geschenken stehen als kleine Hinweiszeilen an ihrer Stelle, in den vorhandenen Klassen der Stelle (`satz-choice-hint`, `satz-gift-note`); an der Pause eine Zeile unter den Knöpfen. Sie erscheinen nur bei einer Regel mit Tabelle.
- **Dialog:** natives `<dialog>` mit `showModal`, bis 520 px breit, `deck`, 12 px, Rand `float-line`, Schatten `--shadow` (Regel aus `float.css`). Von oben: Titel, Suchfeld und Zähler in einer Zeile, Vorschaufläche, Liste, reservierte Fehlerzeile, Fuß mit dem Link zur Mediathek links und „Abbrechen“, „Übernehmen“ (Hauptaktion) rechts. Der Dialog ist höchstens so hoch wie das Fenster abzüglich Rand; **nur die Liste scrollt**.
  - Liste: gewählte zuerst (Stand beim Öffnen, Anhaken sortiert nicht um), dann die neuesten. Je Zeile Haken, Name, Länge oder Zuschnitt, Knopf „… abspielen“ (Icon-Knopf mit `aria-pressed`, kein Pfeil als Text). Nicht mehr vorhandene gewählte IDs stehen oben als „Medium fehlt“ und lassen sich abwählen; Videos im Papierkorb ebenso, mit ihrem Namen. Ein Video mit `file_missing` zeigt „Datei fehlt“ statt der Länge und hat keinen Knopf zum Abspielen; ist es gewählt, lässt es sich abwählen, sonst ist sein Haken gesperrt. Ersetzt wird die Datei in der Mediathek, zu der der Link im Fuß führt.
  - Vorschau: eine feste Fläche (16:9, höchstens 150 px hoch) zwischen Suche und Liste; leer mit einem Satz in `muted`. Nichts startet von selbst, erst der Knopf der Zeile spielt das Video dort mit Ton und Bedienleiste. Ein zweiter Druck oder ein anderes Video hält es an. Beim Schließen hält es an.
  - Bei zehn gewählten sind weitere Haken gesperrt, die Fehlerzeile sagt den Grund.
  - Link „Neue Dateien in der Mediathek hochladen“ öffnet die Mediathek des Kanals in einem neuen Tab (`hashOf("media")`), ohne Unterstrich (Dialogfuß). Bekommt das Fenster wieder den Fokus, lädt der Dialog die Medien neu.
- **360 px:** Jede Zeile bricht in zwei: Name, darunter Videos und Knöpfe; Treffflächen 44 px. Feld und „Hinzufügen“ untereinander, wenn sie nicht nebeneinander passen. Der Dialog nimmt die volle Breite.

### Tastatur und Screenreader

- Reihenfolge: „Person suchen“ (wenn da), Zeilen von oben nach unten mit je „Videos“ und „×“, Namensfeld, „Hinzufügen“.
- Enter im Namensfeld fügt hinzu und löst kein Speichern aus. Nach dem Auflösen erscheint die Zeile, und der Dialog öffnet sich sofort. Ist inzwischen eine andere Ansicht offen, entsteht nur die Zeile: kein Dialog, kein Fokuswechsel. „Übernehmen“ oder Enter im Dialog (außer auf einem Knopf) übernimmt, danach liegt der Fokus im Namensfeld. Bei „Abbrechen“ oder Escape nach dem Hinzufügen bleibt die Zeile ohne Video stehen („Video wählen“, Speichern gesperrt), der Fokus geht auf ihren Knopf „Videos“.
- Dialog über „Videos“ einer Zeile geöffnet: Escape und „Abbrechen“ verwerfen, der Fokus geht zurück auf den Knopf der Zeile; „Übernehmen“ ebenso. Die Leertaste hakt an.
- Nach „×“ geht der Fokus auf „Videos“ der nächsten Zeile, sonst der vorigen, sonst ins Namensfeld.
- Person steht schon in der Tabelle: keine Abfrage, wenn der Name passt und Twitch ihn heute für diese Person bestätigt hat; sonst entscheidet nach der Abfrage die ID, denn ein gespeicherter Name kann inzwischen jemand anderem gehören. Der Fokus springt auf „Videos“ der vorhandenen Zeile; ist sie von der Suche ausgeblendet, wird die Suche geleert.
- Ein Live-Bereich (`aria-live="polite"`, nur für Screenreader) meldet Hinzufügen („Person_A hinzugefügt.“), Entfernen („Person_A entfernt.“), den Zähler und Fehler; Fehler stehen zusätzlich sichtbar in der reservierten Zeile.

## Grenzfälle, die die Spec nicht ausschreibt

| Fall | Verhalten |
|---|---|
| Regel wird gewechselt, während ein Name aufgelöst wird | Die Antwort verfällt; in der anderen Regel entsteht keine Zeile |
| „Verwerfen“ oder eine zweite Vorlage derselben Linie, während ein Name aufgelöst wird | Die Antwort verfällt (Bearbeitungsstand), keine Zeile, kein Dialog |
| Andere Bedingung oder Videos einer anderen Person geändert, während ein Name aufgelöst wird | Beides bleibt; die neue Zeile kommt dazu |
| „Tabelle entfernen“, während ein Name aufgelöst wird | Die Abfrage bricht ab; auch in einer danach neu angelegten Tabelle entsteht keine Zeile |
| Anderer Bereich des Dashboards geöffnet, während ein Name aufgelöst wird | Die Zeile entsteht ohne Video („Video wählen“, Speichern gesperrt); kein Dialog, kein Fokuswechsel, auch nicht beim Zurückkommen |
| Name eines gelöschten Kontos neu vergeben, die alte Person steht noch in der Tabelle | Der neue Besitzer bekommt eine eigene Zeile |
| Letzte Person entfernt, „Tabelle entfernen“, speichern; die gespeicherte Regel hatte Personen | Vor dem Speichern steht der Warnsatz; „Verwerfen“ bringt die Tabelle zurück |
| Person hinzugefügt, während „Person suchen“ filtert | Die Suche wird geleert, die neue Zeile ist sichtbar; nach „Abbrechen“ liegt der Fokus auf ihrem Knopf „Videos“ |
| „Nur prüfen“ läuft für Person_A, dann wird Person_B gewählt | Das Ergebnis für Person_A verfällt und erscheint nicht mehr |
| Zweimal Enter während der Abfrage | Eine Abfrage, eine Zeile |
| Eingabe mit Großbuchstaben, `@` oder Leerraum | gesäubert; die Fehlermeldung nennt den gesäuberten Namen |
| Twitch liefert einen anderen Login als gefragt (Umbenennung zwischen Tippen und Antwort) | Es zählt die Antwort |
| Person hinzugefügt, Dialog abgebrochen, Regel gewechselt | Der Entwurf wird wie jeder andere beiseitegelegt, samt Zeile ohne Video |
| Tabelle hat 13 Bedingungen neben sich nicht mehr Platz | „+ Video je Person“ ist gesperrt, wie „+ Bedingung“ |
| „+ Bedingung“ bei Regel mit Tabelle | zählt die Tabelle mit (Grenze 13); die Liste der Bedingungen zeigt sie nicht, „und“ richtet sich nach den sichtbaren. Ist keine sichtbar, steht dort „Ohne weitere Bedingung.“, ohne Tabelle „Immer bei …, ohne weitere Bedingung.“ |
| Regeltyp außerhalb der Liste trägt eine Tabelle (Daten einer späteren Version) | kein Abschnitt; die Nur-Lese-Zeile aus PR 1 bleibt dafür stehen |
| Mediathek lädt oder ist nicht erreichbar | Zeilen zeigen die Zahl der Videos statt Namen, keine Warnung „fehlt“; der Dialog zeigt den Ladezustand oder den Fehler mit „Neu laden“ |
| Dasselbe Video bei zwei Personen | erlaubt, ohne Hinweis |
| Video in der Mediathek gelöscht, während der Dialog offen ist | nach dem Neuladen steht es als „Medium fehlt“ oben, wenn es gewählt war |
| „Zurückholen“ scheitert | Meldung mit dem Grund, die Zeile bleibt |
| Namen auffrischen liefert einen neuen Namen, Entwurf unverändert | Zeile zeigt den neuen Namen, Speicherstand bleibt „gespeichert“; Regelliste und Test zeigen bis zum Speichern den alten |
| Speichern aus einem anderen Grund | Die heutigen Namen gehen mit; der Verlauf zeigt die Personen als geändert |
| Getestete Person im Entwurf entfernt | Die Auswahl fällt auf die erste Zeile; „Testen“ ist bei ungespeichertem Entwurf ohnehin gesperrt |
| Person ohne Video im Test gewählt | Test läuft, der Alert spielt unverändert, das Event-Log nennt den Grund |
| Neue Regel mit Tabelle, es gibt nur „Sonst“ | kein Umsortieren nötig, kein zweiter Aufruf |
| Umsortieren nach dem Anlegen bei laufendem Stream | Die Live-Rückfrage des Speicherns deckt beide Schritte, es fragt nicht zweimal |
| Neue Regel angelegt und hochsortiert, dann sofort wieder gespeichert | gelingt ohne Konflikt; ebenso das Speichern eines beiseitegelegten Entwurfs einer anderen Regel der Linie |
| Regel mit fehlendem Video soll ausgeschaltet werden | Der Server lehnt ab wie bei fehlendem Alert oder fehlender Liste (B3); die Meldung nennt den Weg: Regel öffnen, Video abwählen oder zurückholen |
| Verlauf: nur Namen einer Person geändert | Zeile nennt die Person vorher und nachher |
| Verlauf: mehr als fünf geänderte Personen | fünf, dann „und 3 weitere“ |
| „Benutzt von“: Video in Alert und Tabelle | beide Stellen, je einmal |

## Global Constraints

- Ein PR, `Closes #277`. **Agenten mergen nie, pushen nicht und veröffentlichen kein Release.** Den PR legt der Orchestrator erst an, wenn der Nutzer es sagt.
- Keine Schemamigration. Im Server genau eine neue Route und keine neue öffentliche Methode. Nichts bauen, was die Spec nicht verlangt.
- Logik steht in kleinen Modulen ohne React und wird dort getestet. `RulesSection.tsx` (953 Zeilen) bekommt nur Verdrahtung und wächst um höchstens 45 Zeilen; `admin.ts` (1.849) um höchstens 6. Wird eine Grenze gerissen: stoppen und melden.
- **Dateien der Parallelsitzung** (`feat/widgets-2-hot-words`): `src/index.ts`, `src/channel/base.ts` gar nicht anfassen. In `src/channel/admin.ts`, `tests/worker/changes-coverage.test.ts`, `AGENTS.md` und `docs/designs/alertwerk-spec.md` nur neue, eigene Zeilen an den im Task genannten Stellen; keine vorhandene Zeile umbrechen, verschieben oder umformatieren.
- Jeder Task ändert nur Dateien aus seinem Dateibesitz. Braucht er eine andere: stoppen und melden, nicht anfassen.
- Regeln ohne Tabelle sehen aus und verhalten sich wie zuvor. Muss ein vorhandener Test angepasst werden, steht der Grund im Commit.
- Neue UI nutzt Tokens und Bausteine aus DESIGN.md. Texte wörtlich aus der Tabelle „Sichtbare Texte“.
- Das Repo ist öffentlich: erfundene Namen (`Person_A`, `person_a`), kurze IDs (`1001`), keine Ziffernfolgen ab sechs Stellen. Twitch wird in Tests nur nachgestellt.
- Je Task: Tests schreiben und rot sehen, umsetzen, grün, `pnpm typecheck`, `pnpm lint`, Commit. `pnpm typecheck` ist nach jedem Task grün; neue Props an vorhandenen Komponenten sind deshalb bis Task 7 optional.

## Reihenfolge, Modelle, parallele Gruppen

| Task | Inhalt | Modell | Braucht | Gruppe |
|---|---|---|---|---|
| 1 | Verträge und reine Helfer | **Opus** | – | allein |
| 3 | Abschnitt und Videoauswahl als Bausteine | **Opus** | 1 | A |
| 5 | Regelliste, Hinweise, Vorlage | Sonnet | 1 | A |
| 6 | Test mit Person | Sonnet | 1 | A |
| 7 | Einbau in den Regel-Editor | **Opus** | 3, 5, 6 | B |
| 2 | Server: `GET /users/lookup` | Sonnet | 1 | B |
| 4 | Event-Log, „Benutzt von“, Verlauf | Sonnet | 1 | B |
| 8 | E2E | Sonnet | 2, 4, 7 | allein |
| 9 | Prüfung am laufenden Dashboard | **Opus** | 8 | allein |
| 10 | Doku | Sonnet | 8, 9 | allein |
| 11 | Abschluss | Opus, Codex Sol | 10 | allein |

- Die Tasks einer Gruppe laufen gleichzeitig, jeder in einem eigenen Worktree, abgezweigt vom Stand des Branches nach der vorigen Gruppe. Höchstens drei gleichzeitig. Ihre Dateien überschneiden sich nicht (siehe Dateibesitz je Task); der Orchestrator führt die Commits danach auf `feat/persoenliche-videos-ui` zusammen und fährt `pnpm typecheck` und `pnpm test` einmal auf dem zusammengeführten Stand.
- Jeder Worktree braucht `pnpm install`. E2E-Läufe in parallelen Worktrees bekommen je einen eigenen `E2E_PORT`; 22175 kann die Parallelsitzung belegen.
- Die Nummern folgen dem Inhalt, die Tabelle der Reihenfolge. Task 2 und 4 liegen in Gruppe B, weil A den kritischen Weg zu Task 7 freimacht. Die Doku (Task 10) läuft erst nach E2E und Sichtprüfung, weil sie deren Ergebnisse und Abweichungen festhält.
- Opus bei 1, 3, 7 und 9: Ein falscher Vertrag in Task 1 vergiftet sechs Tasks; Fokus, Abfragen mit Regelwechsel und der Dialog in Task 3 sind fehleranfällig; Task 7 fasst die größte Datei an, an der Entwürfe und Speichern hängen; Task 9 urteilt.

### Task 1: Verträge und reine Helfer (Opus)

**Dateibesitz:** `src/shared/personal-media.ts` (nur der Antworttyp der Route), `src/dashboard/rules/personal-media-draft.ts` (neu), `src/dashboard/rules/personal-media-notes.ts` (neu), `src/dashboard/rules/rule-conditions.ts` (`personalMediaText`), `src/dashboard/rules/gift-rules-ui.ts`, `src/dashboard/data/keys.ts`. Tests: `tests/dashboard/personal-media-draft.test.ts`, `tests/dashboard/personal-media-notes.test.ts` (beide neu), `tests/dashboard/personal-media-guard.test.tsx` (nur der erwartete Satz). Vorbilder: `tests/dashboard/rule-line.test.tsx`, `tests/dashboard/gift-rules.test.tsx`.

Verträge oben unter „`personal-media-draft.ts`“ und „`personal-media-notes.ts`“. Dazu: `isPersonalRule` kennt den Operator `personal_media`; `keys.userLookup(channelId, ids)`.

- [ ] Tests Entwurf: Anlegen, Anhängen, Entfernen, Videos setzen, Tabelle entfernen lassen andere Bedingungen und deren Reihenfolge unverändert und die Eingabe unberührt; Anlegen an der Grenze der Bedingungen ändert nichts; sichtbare Bedingungen tragen die ursprünglichen Indizes, mit Tabelle am Anfang, in der Mitte und am Ende.
- [ ] Tests Eingabe und Prüfen: `@Person_A `, Großbuchstaben, 26 Zeichen, leere Eingabe, Sonderzeichen; voll bei 100; doppelt über ID und über Namen.
- [ ] Tests speicherbar: Zeile ohne Video sperrt, leere Tabelle nicht, Regel ohne Tabelle nicht.
- [ ] Tests „Tabelle verloren“: letzte Person entfernen lässt die leere Bedingung stehen; gespeicherte Regel mit Tabelle und Entwurf ohne ergibt den Satz „für alle Subs“, mit weiterer Bedingung den anderen; neue Regel und gespeicherte Regel ohne Tabelle ergeben nichts.
- [ ] Tests Namen auffrischen: neue Namen eingesetzt, unbekannte IDs behalten ihre, ohne Änderung kommt derselbe Entwurf zurück (gleiche Referenz), Videos und Reihenfolge bleiben.
- [ ] Tests Hinweise zu einem Alert: jede Zeile der Tabelle in Spec „Ziel-Ebene“ mit ihrem Satz, dazu B4, stumme Ebene (über Liste und über Ebene), feste Dauer mit ganzen und halben Sekunden, unbekannter Medienname, Alert ohne `doc`.
- [ ] Tests Zustand und Warnungen: vorhanden, Datei fehlt (`file_missing` wahr; ohne das Merkmal vorhanden), Papierkorb, fehlt, kein Video; eine Person und mehrere; Mediathek noch nicht geladen ergibt keine Warnung; Regel ohne Alert; zwei Varianten mit demselben Alert ergeben eine Warnung.
- [ ] Tests „Regel darüber“: eine und drei Regeln darüber, ausgeschaltete und persönliche zählen nicht, Regel ohne Bedingungen darüber ergibt hier nichts, ausgeschaltete Regel mit Tabelle ergibt nichts. Geschenk-Reihenfolge (B15): Die persönliche Regel ist die erste Sub-Regel, eine eigene Geschenk-Regel geht trotzdem vor und bekommt den Satz ohne „Zieh“; eine übernommene Sub-Regel darüber bekommt den Satz mit „im Reiter „Subs““; beides zugleich ergibt zwei Sätze.
- [ ] Tests Satz und Markierung: „Video je Person (1 Person)“, „(3 Personen)“; `isPersonalRule` für eine Regel nur mit Tabelle.
- [ ] Umsetzen. Commit: `✨ feat(rules): Helfer und Texte für Videos je Person`

Fertig, wenn beide Module ohne React-Import auskommen, die Tests grün sind und Regelzeile, Linienplan und Prüfergebnis den neuen Satz zeigen.

### Task 2: Server, `GET /users/lookup` (Sonnet)

**Dateibesitz:** `src/channel/user-lookup.ts` (neu), `src/channel/admin.ts`, `tests/worker/changes-coverage.test.ts`, `tests/worker/user-lookup.test.ts` (neu). Vorbild für das Nachstellen von Twitch: die Fälle zu `logins` der Listen in `tests/worker/index.test.ts`.

Vertrag oben. Die freie Funktion bekommt die Query und die zwei Abfragen (`getUsersByLogins`, `getUsersByIds`) als schmalen Kontext und gibt die `Response` zurück. Sie prüft die Form der Twitch-Antwort selbst; `isHelixUserRecord` am Ende von `admin.ts` bleibt, wo es ist.

Eingriffe in fremde Dateien, so klein wie möglich:

- `admin.ts`: eine eigene Importzeile, nicht direkt neben dem Import von `./media-usage` (dort fügt der Widget-Branch ein), und der Aufruf in `handleRulesCrud` direkt vor dem Zweig `GET /lists`. Der Widget-Branch ändert `admin.ts` um die Zeilen 48, 100, 361, 1015 bis 1125 und ab 1782.
- `changes-coverage.test.ts`: ein Eintrag `GET /users/lookup` in `CHANNEL_ROUTES`, als eigene Zeile hinter der Zeile mit `GET /voices`, mit der vorhandenen Begründung `CACHE`. Der Widget-Branch ändert dort `WORKER_ROUTES` und den Block „Wirkung“.

- [ ] Tests über den öffentlichen Weg (`handleRequest` mit Session): Name gefunden; Name nicht gefunden (`200`, `not_found`); `ids` mit einem bekannten und einem unbekannten Konto, Reihenfolge der Frage; Großschreibung im Namen.
- [ ] Tests Form: beides, keines, 101 IDs, doppelte ID, ID mit Buchstaben, Name mit 26 Zeichen. Jeweils `400` mit Feld und Code, und keine Anfrage an Twitch.
- [ ] Tests Fehler: Twitch antwortet mit Fehler ergibt `502 helix_unavailable`; ohne Session `401`; fremder Kanal `404`.
- [ ] Test: Die Route schreibt keinen Eintrag im Verlauf; die Inventur ist grün.
- [ ] Umsetzen. Commit: `✨ feat(rules): Twitch-Namen für Videos je Person auflösen`

Fertig, wenn die Tests grün sind, `git diff --stat` für `admin.ts` höchstens 6 und für `changes-coverage.test.ts` höchstens 2 neue Zeilen zeigt und `src/index.ts` unberührt ist.

### Task 3: Abschnitt und Videoauswahl als Bausteine (Opus)

**Dateibesitz:** `src/dashboard/rules/PersonalMediaSection.tsx`, `src/dashboard/rules/VideoPickerDialog.tsx`, `src/dashboard/rules/personal-media-library.ts` (alle neu), `src/dashboard/styles/rules.css`. Tests: `tests/dashboard/personal-media-section.test.tsx`, `tests/dashboard/video-picker-dialog.test.tsx` (neu). Vorbilder: `tests/dashboard/video-trim-dialog.test.tsx` (Dialog und Fokus), `tests/dashboard/lists-media.test.tsx` (nachgestellte Antworten), `tests/dashboard/media-checklist.test.tsx`.

Spec: „Regel-Editor“, „Namen und Twitch“, „Tastatur, Screenreader, Größen“. Verträge und Gestaltung oben. Die Bausteine werden hier noch nicht in `RulesSection` eingehängt; die Tests rendern sie mit einem Entwurf und einem Bearbeitungsstand im Zustand des Tests. Die Route aus Task 2 stellt der Test nach.

- [ ] Tests Einstieg: ohne Tabelle nur „+ Video je Person“; ein Klick legt die leere Tabelle an und zeigt „Noch keine Person eingetragen. Die Regel greift nie.“ und „Tabelle entfernen“; „Tabelle entfernen“ fehlt, solange eine Person eingetragen ist; mit „Tabelle verloren“ steht der Warnsatz über dem Einstieg; bei Geschenk-Regel, „Sonst“ und `is_legacy_fallback` rendert der Abschnitt nichts; an der Grenze der Bedingungen ist der Einstieg gesperrt.
- [ ] Tests Hinzufügen: Name, Enter, „wird gesucht …“ mit gesperrtem Feld, Zeile erscheint, Dialog ist offen; „Übernehmen“ setzt die Videos, Fokus im Namensfeld, Feld leer. Nicht gefunden, nicht erreichbar (Name bleibt im Feld), ungültige Eingabe, schon vorhanden (Fokus auf der vorhandenen Zeile), 100 Personen (Feld gesperrt mit Satz): je der Text aus der Tabelle, `aria-invalid`, keine Zeile.
- [ ] Tests Abläufe mit Zeit: Der Bearbeitungsstand wechselt während der Abfrage, die Antwort legt keine Zeile an und öffnet keinen Dialog. Der Entwurf ändert sich während der Abfrage an anderer Stelle (weitere Bedingung, Videos einer anderen Person), beides bleibt nach der Antwort erhalten. Die Tabelle wird während der Abfrage entfernt, es entsteht keine Zeile. Zweites Enter während der Abfrage bleibt ohne Wirkung.
- [ ] Tests Zeilen: Namen der Videos, Zeile ohne Video, Papierkorb mit „Zurückholen“ (ruft die Route, lädt neu, Fehler als Meldung), „Video fehlt“; aufgefrischter Name wird gezeigt, ohne dass „Entwurf ändern“ gerufen wird; Mediathek lädt: Zahl statt Namen, keine Warnung.
- [ ] Tests Entfernen und Fokus: nächste Zeile, vorige Zeile, Namensfeld. Live-Bereich meldet Hinzufügen, Entfernen und Fehler.
- [ ] Tests Suche: erscheint ab acht Personen, filtert nach Anzeigename und Login, „Keine Person gefunden.“, wird geleert, wenn eine ausgeblendete Zeile den Fokus bekommen soll. Mit aktivem Filter eine Person hinzufügen: Die Suche ist leer, die Zeile sichtbar, der Dialog offen; nach „Abbrechen“ liegt der Fokus auf „Videos“ dieser Zeile, nach „Übernehmen“ im Namensfeld.
- [ ] Tests Dialog: Sortierung (gewählte zuerst, dann neueste; Anhaken sortiert nicht um), Suche, Zähler, elfter Haken gesperrt mit Satz, „Medium fehlt“ und Video im Papierkorb abwählbar, „Datei fehlt“ (gewählt: abwählbar; nicht gewählt: gesperrt; in beiden Fällen kein Abspielen), nur Videos (keine Bilder, kein Audio), leere Mediathek, Ladezustand und Fehler mit „Neu laden“; Leertaste hakt an, Enter übernimmt, Escape verwirft ohne Änderung und gibt den Fokus zurück; Vorschau startet erst auf Knopfdruck und hält beim Schließen an; Fenster bekommt den Fokus zurück, die Medien laden neu; der Link zeigt mit `target="_blank"` auf die Mediathek.
- [ ] Umsetzen, mit dem CSS für 1519 × 739 und 360 px nach „Gestaltung“. Commit: `✨ feat(rules): Abschnitt „Video je Person“ und Videoauswahl`

Fertig, wenn die Tests grün sind und keiner der Bausteine etwas aus `RulesSection.tsx` importiert.

### Task 5: Regelliste, Hinweise, Vorlage (Sonnet)

**Dateibesitz:** `src/dashboard/rules/RuleListPanel.tsx`, `src/dashboard/rules/InheritedRuleRow.tsx`, `src/dashboard/rules/RuleRow.tsx`, `src/dashboard/rules/rule-draft.ts`. Test: `tests/dashboard/personal-media-list.test.tsx` (neu). Vorbilder: `tests/dashboard/gift-rules.test.tsx`, `tests/dashboard/rules-review.test.tsx`.

Spec: „Regelliste und Linienplan“, „Verdeckte Regel“, „Einstieg“. B5 und B6.

- `rule-draft.ts` bekommt die Tabelle der Vorlagen (Name, erlaubter Regeltyp) und den Inhalt von „Persönliche Videos“: Sub-Regel mit diesem Namen, leerer Tabelle als einziger Bedingung und dem ersten Alert. Der letzte Zweig von `makeTemplateRule` füllt nur noch „Stammraider“.
- `RuleListPanel` liest Namen und Sperre des Menüs aus dieser Tabelle und bekommt eine optionale Prop mit dem Stand der Mediathek. Die Warnung einer Zeile setzt sich zusammen aus der vorhandenen („Wird nie erreicht“, sonst „Regel darüber geht vor“) und den Warnungen der Tabelle, in dieser Reihenfolge. Ohne die Prop gibt es nur die Warnungen, die keine Medien brauchen.
- Im Reiter „Verschenkte Subs“ bekommt die übernommene Regel die Warnungen der Tabelle und die Hinweise des Geschenk-Reiters (B15) über die zusammengeführte Reihenfolge.

- [ ] Tests Markierung: Regel nur mit Tabelle trägt „Persönlich“ im Reiter „Subs“ und als übernommene Regel.
- [ ] Tests Hinweise: „Regel darüber geht vor“ mit einer und mit mehreren Regeln im Reiter „Subs“; nicht bei ausgeschalteter Regel; „Wird nie erreicht“ verdrängt ihn. Im Reiter „Verschenkte Subs“ (B15): eigene Geschenk-Regel darüber, obwohl die persönliche Regel die erste Sub-Regel ist, ergibt den Satz ohne „Zieh“; übernommene Sub-Regel darüber ergibt den Satz mit „im Reiter „Subs““.
- [ ] Tests Warnungen: fehlendes Video, Video im Papierkorb, Alert ohne Ziel-Ebene, je mit dem Satz aus Task 1; ohne Stand der Mediathek keine Medienwarnung; Regeln ohne Tabelle unverändert.
- [ ] Tests Vorlage: „Persönliche Videos“ steht im Menü, ist außerhalb der Sub-Linie gesperrt, ergibt eine Sub-Regel mit leerer Tabelle; die vorhandenen Vorlagen ergeben dieselben Entwürfe wie zuvor.
- [ ] Umsetzen. Commit: `✨ feat(rules): Hinweise und Vorlage für Videos je Person`

Fertig, wenn die Tests grün sind und `tests/dashboard/rules-section.test.tsx` unverändert grün bleibt.

### Task 6: Test mit Person (Sonnet)

**Dateibesitz:** `src/dashboard/rules/rule-test-person.ts` (neu), `src/dashboard/rules/RuleTestPanel.tsx`. Test: `tests/dashboard/rule-test-person.test.tsx` (neu). Vorbild: `tests/dashboard/rule-test-fields.test.ts`.

Spec: „Test“. Vertrag oben. Die Auswahl „Person“ steht im Fenster der Testzeile über „Ausgang erzwingen“, als beschriftetes Auswahlfeld mit den Anzeigenamen. Keine Umbenennung von Knöpfen und Haken (#274).

- [ ] Tests Helfer: Personen aus Regel mit und ohne Tabelle; wirksame Wahl bei gültiger, entfernter und fehlender ID; Felder für „Nur prüfen“ und für „Testen“, auch gefiltert durch `giftTestFields`; der Zusatz im Rumpf fehlt ohne Tabelle.
- [ ] Test Fehlertext: `force_person_id` mit `not_in_table` ergibt den Satz aus der Tabelle, jeder andere Fehler nichts.
- [ ] Tests Panel: zeigt „Person“ nur mit Personen, vorbelegt mit der ersten Zeile, meldet die Wahl; ohne die neuen Props sieht es aus wie zuvor.
- [ ] Umsetzen. Commit: `✨ feat(rules): Person für den Regeltest wählen`

Fertig, wenn die Tests grün sind und `RulesSection.tsx` unberührt ist.

### Task 7: Einbau in den Regel-Editor (Opus)

**Dateibesitz:** `src/dashboard/rules/RulesSection.tsx`, `ConditionsSection.tsx`, `ConditionEditor.tsx`, `OutcomesSection.tsx`, `PauseSection.tsx`, `GiftRuleOption.tsx`, `rule-write.ts`, `rule-types.ts`, `src/dashboard/data/writes.tsx` (nur die optionale Angabe „eigener Fehlertext“). Tests: `tests/dashboard/personal-media-editor.test.tsx` (neu), `tests/dashboard/personal-media-guard.test.tsx` (umbauen). Vorbilder: `tests/dashboard/rules-section.test.tsx`, `tests/dashboard/rule-drafts.test.tsx`.

In `RulesSection.tsx` nur Verdrahtung, in dieser Reihenfolge prüfbar:

1. Abschnitt zwischen `ConditionsSection` und `OutcomesSection`, mit Bearbeitungsstand, „Tabelle verloren“ (gespeicherte Regel gegen Entwurf) und dem Stand der Mediathek aus dem Hook; derselbe Stand geht an `RuleListPanel`. „Entwurf ändern“ wendet die Änderung auf den heutigen Entwurf an (`draftRef`). Der Bearbeitungsstand ist ein Zähler, der dort hochzählt, wo heute `selectionGeneration` wechselt, dazu in `onDiscard` des Entwurfs, beim Öffnen eines beiseitegelegten Entwurfs und nach dem Speichern.
2. `validate` des Entwurfs fragt zusätzlich „speicherbar“ aus Task 1.
3. Beim Speichern gehen die aufgefrischten Namen in den Entwurf, bevor er geschickt wird; eine neue Regel mit Tabelle trägt „an erste Stelle“. Nach einem Speichern mit Umsortieren zieht der Speicherweg Entwürfe und Editor mit der Liste davor und danach nach (`rebaseDrafts`), und der Editor übernimmt die Regel aus der Antwort des Umsortierens.
4. `makeTemplate` liest die Sperre aus der Tabelle der Vorlagen.
5. Zustand „Person“ für den Test: zurückgesetzt wie „Ausgang erzwingen“ bei jedem Regelwechsel; die Testwerte aus Task 6 fließen in `testValues` für „Nur prüfen“ und in den Rumpf von `sendRuleTest`. Eine Änderung der wirksamen Person verwirft das Prüfergebnis **und** macht laufende Prüfungen ungültig, wie „Ausgang erzwingen“ es über `ruleCheckGeneration` tut.

Daneben:

- `ConditionsSection` zeigt bei Regeltypen mit Abschnitt nur die sichtbaren Bedingungen (der Index bleibt der aus `conditions.all`); „und“, der Satz ohne Bedingung und die Sperre von „+ Bedingung“ nach „Grenzfälle“. Die Nur-Lese-Zeile in `ConditionEditor.tsx` bleibt für andere Regeltypen.
- `OutcomesSection`, `PauseSection`, `GiftRuleOption`: die Hinweiszeilen aus „Sichtbare Texte“, nur bei Regel mit Tabelle. Die Sätze kommen aus Task 1; Hinweise zum Alert stehen je Variante unter ihrer Alert-Auswahl, bei „Topfi spricht“ zum Ersatz-Alert und dazu der Topfi-Satz. „Diese Regel spielt keinen Alert. Die Videos laufen nicht.“ steht im Abschnitt selbst, unter der Tabelle.
- `rule-write.ts`: das Umsortieren nach dem Anlegen und die Fehlertexte im Schreibweg (beides Vertrag „Speichern“, B13); in `ruleError` nur der Fehlertext zum Test aus Task 6. `writes.tsx`: die optionale Angabe, sonst nichts.

- [ ] Tests Ablauf: Vorlage wählen, Person hinzufügen, Video wählen, speichern. Der gesendete Entwurf trägt die Tabelle in der Form der Spec; danach folgt genau ein `reorder` mit der neuen Regel vorn, ohne „Sonst“ in `ids` und mit Revision und Identität jeder Regel der Linie. Schlägt `reorder` fehl (auch mit `409`), bleibt die Regel gespeichert, die Meldung sagt es, und es folgt kein zweiter Versuch. Eine bestehende Regel mit Tabelle löst beim Speichern kein `reorder` aus.
- [ ] Tests Revisionen nach dem Umsortieren: Der nächste Speichervorgang derselben Regel schickt die Revision aus der Antwort des Umsortierens. Ein beiseitegelegter Entwurf einer anderen Regel der Linie schickt danach deren neue Revision.
- [ ] Tests Tabelle verloren: gespeicherte Regel mit einer Person; „×“, dann „Tabelle entfernen“: Der Warnsatz steht da, bevor „Speichern“ gedrückt wird; „Verwerfen“ bringt die Tabelle zurück; nach dem Speichern trägt der gesendete Entwurf keine Tabelle, und der Satz ist weg.
- [ ] Tests verspätete Antwort im eingebauten Editor: Name eintragen, vor der Antwort „Verwerfen“, danach entsteht keine Zeile; ebenso beim Ersetzen durch eine zweite Vorlage derselben Linie.
- [ ] Tests Speichern: Zeile ohne Video sperrt „Speichern“; unbekannte Bedingungen und die Tabelle gehen unverändert zurück, wenn nur der Name der Regel geändert wurde; aufgefrischte Namen gehen mit dem nächsten Speichern mit und machen allein nichts ungespeichert; `413` und `media_reference` zeigen ihre Sätze als Meldung, beim Speichern und beim Ein/Aus-Schalter der Regelzeile; ein `409` beim Speichern zeigt weiter den Konfliktdialog mit „Neu laden“.
- [ ] Tests Bedingungen: Die Tabelle steht nicht in der Liste der Bedingungen und der Operator in keiner Auswahl; Bearbeiten und Entfernen einer Bedingung hinter der Tabelle trifft die richtige; „+ Bedingung“ zählt die Tabelle mit.
- [ ] Tests Hinweise im Editor: Ziel-Satz, Warnung, stumm, feste Dauer unter der richtigen Variante; Topfi, Pause, Geschenke, „spielt keinen Alert“; nichts davon bei Regel ohne Tabelle.
- [ ] Tests Entwürfe: Regelwechsel mit offener Tabelle legt den Entwurf beiseite und bringt ihn zurück; „Verwerfen“ stellt die gespeicherte Tabelle wieder her; Wechsel der Regel schließt den Dialog.
- [ ] Tests Test: „Nur prüfen“ schickt die ID der gewählten Person als Testwert, „Testen“ schickt `force_person_id` und die Namen, aber kein `user_id` in `fields`, mit „Als Geschenk“ ebenso; ohne Tabelle sind beide Anfragen wie zuvor. Zwei Personen und eine verzögerte Antwort: Prüfung für Person_A starten, Person_B wählen, Antwort trifft ein, es wird kein Ergebnis gezeigt.
- [ ] Umsetzen. Zeilen zählen: `wc -l src/dashboard/rules/RulesSection.tsx`, höchstens 998; `git diff --stat` für `writes.tsx` höchstens 4 neue Zeilen. Commit: `✨ feat(rules): Videos je Person im Regel-Editor`

Fertig, wenn die Tests grün sind, alle vorhandenen Dashboard-Tests unverändert grün bleiben und die Zeilengrenze hält.

### Task 4: Event-Log, „Benutzt von“, Änderungsverlauf (Sonnet)

**Dateibesitz:** `src/dashboard/event-log/condition-text.ts`, `src/dashboard/event-log/EventLogSection.tsx`, `src/dashboard/sections/MediaSection.tsx`, `src/dashboard/changes/texts.ts`, `src/dashboard/changes/Detail.tsx`, `src/dashboard/changes/personal-media-text.ts` (neu). Test: `tests/dashboard/personal-media-around.test.tsx` (neu); vorhandene Tests nur anpassen, wo ein Text sich ändert (`changes.test.tsx`, `condition-text.test.ts`). Vorbilder: `tests/dashboard/event-log.test.tsx`, `media-section.test.tsx`, `changes.test.tsx`.

Spec: „Was PR 2 zusätzlich lösen muss“, „Event-Log“, „Löschen, Mediathek, Alerts“. B8 und B9.

- **Event-Log:** `expectedText` sagt für den Operator den Satz aus der Tabelle, ohne „(ID steht in der Regel)“. Im Detail heißt die Zeile bei `media_choice.personal` „Persönliches Video“, sonst wie bisher „Medium“; `personal_media_issue` ergibt den passenden Satz.
- **„Benutzt von“:** Einträge der Art `rule` tragen `people`. Text nach der Tabelle, Sprung zur Regel (`{ kind: "rule", ruleId }`), zugänglicher Name „Regel … öffnen“. Die Meldung beim abgelehnten Löschen nennt die Regel ebenso mit „Regel „…““.
- **Verlauf:** `personal-media-text.ts` vergleicht die Tabellen zweier Stände und liefert Vorher und Nachher nur für die geänderten Personen (hinzugekommen, entfernt, andere Videos, anderer Name): je Person der Name und ihre Videos, mit Namen aus der heutigen Mediathek und sonst „Video Nr. 12“. `changedRows` nutzt das für das Feld `conditions`, wenn sich nur die Tabelle unterscheidet oder zusätzlich zu den übrigen Bedingungen. Die Mediennamen lädt `Detail.tsx` über `keys.media`, nur wenn ein Stand eine Tabelle hat; ohne sie stehen die Nummern da.
- **Zurückholen:** der Satz zu `media_missing` aus der Tabelle.

- [ ] Tests Event-Log: Spur einer Sub-Regel und einer Geschenk-Prüfung; Detail mit persönlichem Video, mit `no_video`, mit `no_layer`, mit Listeneintrag wie zuvor.
- [ ] Tests „Benutzt von“: eine Person, drei Personen, Sprung, Video in Alert und Regel; Löschmeldung.
- [ ] Tests Verlauf: Tausch eines Videos bei gleicher Zahl ist sichtbar; Person hinzugefügt und entfernt; mehr als fünf Änderungen; unbekanntes Video; Stände ohne Tabelle wie zuvor; unlesbarer Stand wirft nicht.
- [ ] Test Zurückholen: neuer Satz mit und ohne Namen.
- [ ] Umsetzen. Commit: `✨ feat(dashboard): Videos je Person in Event-Log, Mediathek und Verlauf`

Fertig, wenn die Tests grün sind und kein Text mehr „ID steht in der Regel“ für die Tabelle sagt.

### Task 8: E2E (Sonnet)

**Dateibesitz:** `tests/e2e/persoenliche-videos.spec.ts` (neu), `scripts/e2e-groups.json` (Gruppe `d`). Vorbilder: `tests/e2e/rules-editor.spec.ts` (Anmeldung, Aufräumen der Regeln), `zuschnitt-helpers.ts` und `recorded-video.ts` (Videos im Browser aufnehmen und hochladen, Aufräumen bis in den Papierkorb), `zuschnitt-queue.spec.ts` und `stage.spec.ts` (Overlay-Seite beobachten).

Twitch ist nur nachgestellt: `GET …/users/lookup` beantwortet der Test über `page.route`; der Server prüft beim Speichern nur die Form. Die Spec räumt Regeln, Alerts und Medien wieder ab.

Einrichtung, über die API: Der erste Alert eines frischen Kanals („Standard“) hat keine Video-Ebene, und die Vorlage wählt den ersten Alert. Die Spec legt deshalb einen eigenen Alert mit Video-Ebene an und wählt ihn in der Regel aus; „Sonst“ spielt einen anderen, am Namen unterscheidbaren Alert. So ist „persönliche Regel“ von „Regel für alle“ zu unterscheiden.

Was der Test belegt und was nicht: „Testen“ erzwingt die Regel (`force_rule_id`) und überspringt die Bedingungen; `/test` ohne Vorgabe ersetzt die Nutzer-ID. Die normale Regelauswahl belegt deshalb „Nur prüfen“, das die Bedingungen wirklich auswertet und die ID der Person durchreicht. Die Auswahl über den EventSub-Eingang decken die Worker-Tests aus PR 1; gibt es in den E2E-Helfern schon einen nachgestellten EventSub-Eingang, kommt je ein Fall für eingetragene und fremde ID dazu, sonst nicht.

Wenige Tests, jeder ein echter Ablauf:

- [ ] **Anlegen bis Overlay** (1519 × 739): zwei Videos aufnehmen und hochladen; Vorlage „Persönliche Videos“; „person_a“ eintragen, Video im Dialog wählen, den Alert mit Video-Ebene wählen, speichern; die Regel steht an erster Stelle und trägt „Persönlich“; ein zweites Speichern (Name ändern) gelingt ohne Konflikt. „Nur prüfen“ mit dieser Person nennt die persönliche Regel. „Testen“ mit dieser Person: Die Overlay-Seite spielt ihr Video und zeigt ihren Namen. Ein Test-Sub ohne Regelvorgabe (fremde Person) spielt den Alert von „Sonst“, und das Event-Log nennt „Sonst“ als Regel. Bildschirmfotos von Abschnitt und offenem Dialog nach `.gstack/tmp/shots`.
- [ ] **Nur Tastatur:** dieselbe Strecke vom Namensfeld bis „Übernehmen“ ohne Maus; der Fokus liegt danach im Namensfeld; Escape im Dialog gibt ihn an die Zeile zurück; „×“ entfernt die Person.
- [ ] **Fehler:** nicht gefundener Name und `502` zeigen ihre Sätze, es entsteht keine Zeile, und das Layout springt nicht (Lage des Namensfelds vorher und nachher gleich).
- [ ] **360 × 740:** Abschnitt mit drei Personen und offener Dialog; die Seite ist nicht breiter als das Fenster, und außer der Liste im Dialog scrollt kein Element in sich. Bildschirmfotos.
- [ ] `node scripts/check-e2e-groups.mjs` grün. Commit: `🧪 test(rules): Videos je Person im Browser`

Fertig, wenn die neue Spec dreimal hintereinander grün läuft (eigener `E2E_PORT`) und in genau einer Gruppe steht.

### Task 10: Doku (Sonnet)

**Dateibesitz:** `AGENTS.md`, `docs/designs/alertwerk-spec.md`, `docs/designs/persoenliche-videos.md`, `DESIGN.md`.

- [ ] `AGENTS.md`, Landkarte: `src/channel/user-lookup.ts` als eigene Zeile am Ende der Liste der freien Module unter `src/channel/`; bei `src/dashboard/` nichts Neues, solange die Zeile „`rules/`: Linienplan und Regel-Editor“ stimmt. Zeitlos formuliert, keine vorhandene Zeile ändern (der Widget-Branch ändert die Landkarte).
- [ ] `alertwerk-spec.md`: 3.4 (Medien aus Tabellen als eigener Listenpunkt), 4.1 (Operator `personal_media` als Absatz nach der Tabelle), 5.6 (`force_person_id`), 9 (`GET /users/lookup` als eigener Listenpunkt **am Ende** der Liste der kanalbezogenen Unterpfade, nach den Zählern). Der Widget-Branch ändert in Abschnitt 9 die Zeilen um Widgets, Listen und die Rollenmatrix; dort nichts anfassen.
- [ ] `persoenliche-videos.md` berichtigen: B2 (keine Wiederverwendung der Anhakliste), B3 (Ausschalten erst nach der Reparatur), B4 (eigener Satz), B6 (Linienplan nur mit Satz; nur wenn Task 9 das bestätigt hat), B7 (Umsortieren durch das Dashboard), B12 mit Warnsatz, B14 („Datei fehlt“), B15 (Hinweise im Geschenk-Reiter) und die Festlegungen, dazu alles, was die Tasks 1 bis 9 als Abweichung melden.
- [ ] `DESIGN.md`: in „Mengen“ eine Zeile „Personen je Regel“ (typisch 3 bis 10, voll entworfen 30, Grenze 100) und „Videos je Person“ (1 bis 3, 10); unter „Regelsatz“ ein Satz zur Ausnahme B10.
- [ ] `docs/api/`: prüfen, ob die Topfi-Ergänzung Testwege nennt; wenn nicht, im Bericht vermerken und nichts ändern.
- [ ] Commit: `📝 docs(rules): Oberfläche der Videos je Person nachtragen`

### Task 9: Prüfung am laufenden Dashboard (Opus)

**Dateibesitz:** `src/dashboard/styles/rules.css`; alles andere nur lesen und melden.

Lokalen Stand starten (wie die E2E, eigener Port), eine Sub-Regel mit einer, drei, zwölf und hundert Personen über die API anlegen (erfundene Namen), dazu je einen Alert mit Liste, ohne Video-Ebene und mit fester Dauer. Bei **1519 × 739** und **360 × 740** Bildschirmfotos nach `.gstack/tmp/shots` und gegen DESIGN.md und die Vorlieben des Nutzers prüfen:

- [ ] Kein seitliches Scrollen, kein Scrollen im Scrollen (nur die Liste im Dialog), nichts Neues klebt, Karten und Kanten bündig mit „wenn“, „dann“, „danach“.
- [ ] Nichts springt: Fehlerzeile, „wird gesucht …“, Hinweise beim Wechsel der Alert-Auswahl, Öffnen des Dialogs.
- [ ] Jeder Zustand aus „Sichtbare Texte“ einmal gesehen, Texte wörtlich; lange Namen und zehn Videos enden mit Auslassung.
- [ ] Ganzer Ablauf nur mit der Tastatur, sichtbarer Fokus an jeder Stelle; `prefers-reduced-motion`.
- [ ] Regelliste mit Warnung und Hinweis in beiden Reitern; Event-Log, Mediathek und Verlauf nach einem Test.
- [ ] B6 beurteilen: Reicht im Linienplan der Satz „Video je Person (3 Personen)“, oder fehlt dort die Warnung so, dass ein fehlendes Video übersehen wird? Das Urteil mit Bildschirmfoto in den Bericht; gebaut wird im Linienplan nichts.
- [ ] Kleine Korrekturen am CSS selbst beheben und committen (`💄 style(rules): …`); alles andere mit Bildschirmfoto an den Orchestrator melden, der es dem passenden Task zurückgibt.

Fertig, wenn die Liste abgehakt ist und der Bericht die Pfade der Bildschirmfotos beider Größen nennt.

### Task 11: Abschluss

- [ ] Prüfbefehle aus `AGENTS.md` im Worktree: `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm e2e` grün; `grep -rnE '[0-9]{6,}' src tests wrangler.jsonc .dev.vars.example` findet nichts Neues; `node scripts/check-e2e-groups.mjs`. Zeilen zählen: `wc -l src/channel.ts src/channel/*.ts src/dashboard/rules/RulesSection.tsx`, keine Datei unter `src/channel*` ab 2.000.
- [ ] Rebase-Probe gegen den Stand von `feat/widgets-2-hot-words` (nur lesen, in einem Wegwerf-Worktree): Lassen sich beide Branches ohne Konflikt zusammenführen? Ergebnis in den Bericht.
- [ ] Abnahmekriterien der Spec durchgehen; für jedes, das die Oberfläche betrifft, den Test oder das Bildschirmfoto nennen.
- [ ] Opus-Review über das ganze Diff, mit diesen Fragen: Kann das Dashboard eine Tabelle verlieren oder verfälschen (Regelwechsel, beiseitegelegter Entwurf, „Verwerfen“, Konflikt, Bearbeiten anderer Bedingungen, Namen auffrischen)? Kann eine Regel, die eine Tabelle hatte, ohne ausdrückliche Handlung und ohne den Warnsatz für alle greifen? Kann nach dem Anlegen mit Umsortieren ein Speichern an einer alten Revision scheitern? Trifft eine verspätete Antwort von Twitch je die falsche Regel? Verlässt eine echte Twitch-ID Alertwerk beim Testen oder Prüfen, und fragt „Nur prüfen“ mit der echten ID bei Twitch nach, wenn die Regel entfernte Bedingungen hat? Kann das Umsortieren nach dem Anlegen eine fremde, gleichzeitig geänderte Reihenfolge überschreiben? Stimmen Ziel-Satz und Warnung im Editor mit dem überein, was der Server spielt? Gibt es Scrollen im Scrollen oder einen Fokus, der ins Leere fällt? Ist in `admin.ts`, `changes-coverage.test.ts`, `AGENTS.md` und `alertwerk-spec.md` mehr geändert als im Plan genannt?
- [ ] `/codex:review --model gpt-6.2-sol` über den Branch, einmal. Widersprechen sich die beiden Reviews, entscheidet Fable über die strittigen Stellen.
- [ ] PR-Beschreibung vorbereiten (anlegen erst auf Wunsch des Nutzers): `Closes #277`, was die Oberfläche kann, Bildschirmfotos beider Größen, die Lücke beim Rückfall aus Spec „Migration und alte Seiten“, Berührung mit #274, die Festlegungen, und als bekannter Bestand: Eine Regel mit fehlendem Verweis (Video, Alert, Liste) lässt sich erst nach der Reparatur ausschalten (B3).

## Festlegungen

Die Spec lässt beides offen; entschieden ist:

1. **Tabelle wieder entfernen (B12).** „Tabelle entfernen“ erscheint nur, wenn keine Person mehr eingetragen ist. So wird eine Regel nie mit einem Klick von „nur diese Personen“ zu „alle“. Hatte die gespeicherte Regel eine Tabelle, steht nach dem Entfernen bis zum Speichern der Warnsatz im Abschnitt, dass die Regel danach für alle gilt. Tasks 1, 3 und 7.
2. **Erste Stelle.** Jede neu angelegte Regel mit Tabelle kommt an die erste Stelle, ob aus der Vorlage oder von Hand; sonst erschiene bei ihr sofort der Hinweis „… steht darüber und geht vor“. Task 7.

## Risiken

- **`RulesSection.tsx`.** 953 Zeilen, an denen Entwürfe, Speichern und Test hängen. Nur Task 7 fasst sie an, mit Zeilengrenze; die Logik ist vorher in Modulen getestet.
- **Verspätete Antworten.** Eine Antwort von Twitch, die nach Regelwechsel, „Verwerfen“ oder Vorlagenwechsel eintrifft, darf nichts ändern, und keine darf einen alten Entwurf zurückschreiben. Dafür stehen Bearbeitungsstand und „Entwurf ändern“ als Änderung im Vertrag; Task 3 und Task 7 testen es, das Opus-Review fragt danach.
- **Zwei Schritte beim Anlegen.** Speichern und Umsortieren sind zwei Aufrufe und zwei Einträge im Verlauf. Scheitert der zweite, steht die Regel unten und sagt es; verloren geht nichts. Das Umsortieren erhöht die Revision aller verschobenen Regeln; werden Editor und beiseitegelegte Entwürfe nicht nachgezogen, endet das nächste Speichern im Konflikt.
- **Speichern mit fehlendem Video (B3).** Der Server lehnt ab, bis das Video abgewählt oder zurückgeholt ist, auch das Ausschalten über den Schalter der Regelzeile. Das ist Bestand wie bei fehlendem Alert oder fehlender Liste und bleibt so; der Satz dazu muss stimmen und den Weg nennen.
- **Linienplan (B6).** Die Spec verlangt Markierung und Warnzeichen auch dort, der Plan baut sie nicht. Task 9 urteilt am Bildschirm; verlangt der Nutzer die Zeichen, ist das ein eigener kleiner Task an `LinePlan.tsx` nach Task 7.
- **Parallelsitzung.** `admin.ts`, die Inventur, `AGENTS.md` und `alertwerk-spec.md` ändern beide. Die Eingriffe hier sind einzelne neue Zeilen an genannten Stellen; Task 11 probt das Zusammenführen.
- **Parallele Worktrees.** Jeder braucht eigene Abhängigkeiten und einen eigenen E2E-Port; ein vergessener Port lässt einen Lauf abbrechen, nicht rot werden.
- **#274.** Landet es zuerst, ändert sich das Fenster der Testzeile; Task 6 ist dann der einzige Task mit Konflikt.
