# Stellwerk: Prüfliste „nichts fällt weg“

Prototyp `mockups/stellwerk/` gegen das Inventar des heutigen Dashboards, Stand 25.12.2026.

**So geprüft:** Im Browser bedient wurden nur die beanstandeten Punkte und Stichproben, nicht jede Zeile; 430 Felddeskriptoren per Skript gegen `src/shared/catalog.ts` verglichen; alle übrigen Zeilen per Skript oder Codelesen. Nicht beurteilt: S-05 und H-17 (Zwischenablage), Ton und Video (A-59, A-181), Server und echte Speicherläufe. Änderungen am Prototyp nach der letzten Browserprüfung sind nur gelesen.

- **vorhanden**: Bedienelement oder Zustand ist da und tut, was heute passiert (Wortlaut darf abweichen).
- **vereinfacht**: da, aber etwas fehlt oder verhält sich anders.
- **fehlt**: nicht da oder im Entwurf defekt.
- **nur Anzeige, wie heute**: der Entwurf zeigt den Wert, ändern lässt er sich nur über den Server. So entschieden: nicht bedienbar machen.
- **bewusst nicht: Grenze oder Recht**: Server-Grenze, Systemgrenze oder Rollenprüfung; nichts zum Bedienen.
- **bewusst nicht: intern**: Protokoll, Datenschema oder Technik ohne eigenes Bedienelement.
- **bewusst nicht: zurückgestellt**: Discord-Ziele verwalten (C-53).

Absichtlich anders als heute: A-66 (Löschen ist ein Entwurf bis „Speichern“), S-17 (Einrasten in px), S-45 (Namensschild nur am gewählten oder überfahrenen Ziel).

## Abgleich mit dem Code (26.12.2026)

Die Spalte „Stand“ bewertet den Prototyp. Die Spalte „Code“ unter „Alle Einträge“ bewertet das Dashboard in `src/`:

- **✓** mit Datei (188): Selektor, Katalogfeld oder Oberflächentext aus der Zeile steht im Code. Das belegt das Vorhandensein, nicht das Verhalten.
- **✗** mit Grund (1): am Code geprüft, nicht so umgesetzt.
- leer (686): nicht einzeln belegt. Das heißt nicht, dass etwas fehlt.

## Zahlen je Bereich

| Bereich | vorhanden | vereinfacht | fehlt | nur Anzeige | Grenze oder Recht | intern | zurückgestellt | gesamt |
|---|--:|--:|--:|--:|--:|--:|--:|--:|
| Regeln | 280 | 4 | 0 | 4 | 1 | 1 | 0 | 290 |
| Regeln: nur Server | 5 | 0 | 0 | 9 | 2 | 7 | 0 | 23 |
| Ereignisse (Event-Log) | 36 | 0 | 0 | 0 | 1 | 1 | 0 | 38 |
| Alert-Editor | 171 | 9 | 0 | 0 | 2 | 1 | 0 | 183 |
| Szene | 40 | 8 | 0 | 0 | 0 | 0 | 0 | 48 |
| Alert-Schema ohne Oberfläche | 8 | 0 | 0 | 0 | 8 | 3 | 0 | 19 |
| Rahmen und Kopf | 41 | 4 | 0 | 0 | 1 | 0 | 0 | 46 |
| Kanalübersicht | 14 | 2 | 0 | 0 | 1 | 1 | 0 | 18 |
| Medien | 47 | 5 | 0 | 0 | 4 | 1 | 0 | 57 |
| Listen | 36 | 1 | 0 | 0 | 3 | 1 | 0 | 41 |
| Zähler | 28 | 1 | 0 | 0 | 2 | 0 | 0 | 31 |
| Stimme | 12 | 1 | 0 | 0 | 1 | 0 | 0 | 14 |
| Topfi | 28 | 3 | 0 | 0 | 3 | 1 | 0 | 35 |
| Verbindung, Team, Status | 44 | 6 | 0 | 0 | 1 | 3 | 1 | 55 |
| **Summe** | **790** | **44** | **0** | **13** | **30** | **20** | **1** | **898** |

## Fehlt

Keine.

## Vereinfacht

### Regeln

- **R-246**: Eingabe als JSON-Liste
- **R-249**: „wird geladen“ und Hinweis „Lege zuerst eine Liste unter „Listen“ an.“
- **R-271**: Kein Bestätigungsdialog: sofort gelöscht, mit „Rückgängig“
- **R-288**: Auf-/Zuklapp-Zustand der Seitenspalte

### Alert-Editor

- **A-56**: Variante „Ohne Haupttext entfällt KI.“
- **A-59, A-181**: Schalter schaltet um; der Entwurf bleibt stumm, ob die Vorschau tönt, ist nicht beurteilt
- **A-76**: Vollständige Schema-Prüfung; keine Speichersperre
- **A-77**: „Weitere Änderungen sind noch ungespeichert.“
- **A-78**: Rückfrage „Ungespeicherte Änderungen verwerfen und zur Alert-Übersicht zurückkehren?“
- **A-86**: Kein Abspielen mit Ton; nur „in der Vorschau zeigen“ (schließt die Auswahl)
- **A-151**: Vollständige Schema-Prüfung der Effekte
- **A-172**: Fangbereich 6 px statt 1 %

### Szene

- **S-13**: Sperre ohne URL und eigener Fehlertext
- **S-17**: Absichtlich: Einrasten bei 6 px statt 1 %
- **S-25**: Die einzelnen Warntexte beim Beschneiden
- **S-37**: „Topfi ausgelastet“ und „Kein Overlay mit Topfi verbunden“ werden nie gesetzt
- **S-38**: Status-Abfragetakt nicht nachgebildet (Technik, kein Bedienelement)
- **S-39, S-40, S-41**: Eigene Texte „Alerts konnten nicht geladen werden. Topfi lässt sich trotzdem platzieren.“, „Szenenplatzierungen konnten nicht geladen werden.“; Feldsperre nur im Konflikt

### Rahmen und Kopf

- **H-01**: Zehn Reiter sind in fünf Orte mit Unterreitern aufgeteilt
- **H-02**: Pfeile bewegen nur den Fokus, wechseln nicht den Bereich
- **H-23**: Schließen bei Fokusverlust
- **H-45**: Scroll-Verlauf entfällt, weil nichts mehr seitlich scrollt

### Kanalübersicht

- **K-01**: Kein Einleitungssatz unter der Überschrift (Gestaltungsregel: keine erklärenden Absätze)
- **K-02**: Zeile „Kanalauswahl“

### Medien

- **M-26**: Echte Video-Vorschau (im Entwurf ohne Bewegtbild)
- **M-30**: „Speichert …“ steht nur im Kopf, nicht am Namensfeld
- **M-48**: Zustand „Speichert …“
- **M-54**: Offener Namensentwurf im Speicherstand
- **M-55**: Neuladen vom Server beim Öffnen nicht nachgebildet

### Listen

- **L-01**: Intro-Text gekürzt/geändert

### Zähler

- **Z-27**: Regelmäßiges Nachladen vom Server

### Stimme

- **V-01**: Intro-Text geändert

### Topfi

- **T-01**: Intro-Text geändert
- **T-11, T-12**: Gesperrt nur beim Speichern; beim Laden und Entfernen keine Sperre gefunden

### Verbindung, Team, Status

- **C-01**: Überschrift/Intro „Verbindung und Status“
- **C-19**: Grenzfelder während des Speicherns nicht gesperrt
- **C-35**: Aufklappzeile unter 1280 px
- **C-37, C-38, C-39**: Abfragetakt und Zeitgrenzen nicht nachgebildet (Technik)

## Alle Einträge

### Regeln

| ID | Heutige Funktion | Neuer Platz | Stand | Code |
|---|---|---|---|---|
| R-01 | Raid (channel.raid) | Regeln → Linienplan, eine Linie je Ereignis (Spurwahl bei Familien) | vorhanden | ✓ `labels.ts` |
| R-02 | Neuer Follower (channel.follow) | Regeln → Linienplan, eine Linie je Ereignis (Spurwahl bei Familien) | vorhanden | ✓ `labels.ts` |
| R-03 | Sub (alertwerk.sub, Sammel-Tab) | Regeln → Linienplan, eine Linie je Ereignis (Spurwahl bei Familien) | vorhanden | ✓ `labels.ts` |
| R-04 | Verschenkte Subs (channel.subscription.gift) | Regeln → Linienplan, eine Linie je Ereignis (Spurwahl bei Familien) | vorhanden | ✓ `labels.ts` |
| R-05 | Cheer (channel.cheer) | Regeln → Linienplan, eine Linie je Ereignis (Spurwahl bei Familien) | vorhanden | ✓ `labels.ts` |
| R-06 | Bits (channel.bits.use) | Regeln → Linienplan, eine Linie je Ereignis (Spurwahl bei Familien) | vorhanden | ✓ `labels.ts` |
| R-07 | Kanalpunkte (channel.channel_points_custom_reward_redemption.add) | Regeln → Linienplan, eine Linie je Ereignis (Spurwahl bei Familien) | vorhanden | ✓ `labels.ts` |
| R-08 | Shoutout gestartet (channel.shoutout.create) | Regeln → Linienplan, eine Linie je Ereignis (Spurwahl bei Familien) | vorhanden | ✓ `labels.ts` |
| R-09 | Shoutout erhalten (channel.shoutout.receive) | Regeln → Linienplan, eine Linie je Ereignis (Spurwahl bei Familien) | vorhanden | ✓ `labels.ts` |
| R-10 | Hype Train gestartet (channel.hype_train.begin) | Regeln → Linienplan, eine Linie je Ereignis (Spurwahl bei Familien) | vorhanden | ✓ `labels.ts` |
| R-11 | Hype Train läuft (channel.hype_train.progress) | Regeln → Linienplan, eine Linie je Ereignis (Spurwahl bei Familien) | vorhanden | ✓ `labels.ts` |
| R-12 | Hype Train beendet (channel.hype_train.end) | Regeln → Linienplan, eine Linie je Ereignis (Spurwahl bei Familien) | vorhanden | ✓ `labels.ts` |
| R-13 | Chatnachricht (channel.chat.message) | Regeln → Linienplan, eine Linie je Ereignis (Spurwahl bei Familien) | vorhanden | ✓ `labels.ts` |
| R-14 | Follow-Welle (alertwerk.follow_wave) | Regeln → Linienplan, eine Linie je Ereignis (Spurwahl bei Familien) | vorhanden | ✓ `labels.ts` |
| R-15 | Test (alertwerk.test) | Regeln → Linie „Test“ (nur Rolle Super-Admin) | vorhanden | ✓ `labels.ts` |
| R-16 | Stream gestartet (stream.online) | Live → Ereignisse → Filter „Alle Ereignistypen“; keine Regellinie (wie heute) | vorhanden |  |
| R-17 | Stream beendet (stream.offline) | Live → Ereignisse → Filter „Alle Ereignistypen“; keine Regellinie (wie heute) | vorhanden |  |
| R-18 | Neuer Sub (channel.subscribe) | Regeln → Linie „Sub“ (Art Sub/Resub im Test) | vorhanden | ✓ `labels.ts` |
| R-19 | Resub (channel.subscription.message) | Regeln → Linie „Sub“ (Art Sub/Resub im Test) | vorhanden | ✓ `labels.ts` |
| R-20 | Feldtyp id | Werkbank → Bedingung: Wertfeld je Typ | vorhanden |  |
| R-21 | Feldtyp text | Werkbank → Bedingung: Wertfeld je Typ | vorhanden |  |
| R-22 | Feldtyp int | Werkbank → Bedingung: Wertfeld je Typ | vorhanden |  |
| R-23 | Feldtyp enum | Werkbank → Bedingung: Wertfeld je Typ | vorhanden |  |
| R-24 | Feldtyp bool | Werkbank → Bedingung: Umschalter Ja/Nein | vorhanden |  |
| R-25 | Feldtyp time | Werkbank → Bedingung: Datum/Zeit „Weltzeit (UTC)“, Von/Bis | vorhanden |  |
| R-26 | Operator "ist" (eq) | Werkbank → Bedingung → Vergleich | vorhanden |  |
| R-27 | Operator "ist nicht" (neq) | Werkbank → Bedingung → Vergleich | vorhanden | ✓ `labels.ts` |
| R-28 | Operator "mindestens" (gte) | Werkbank → Bedingung → Vergleich | vorhanden | ✓ `labels.ts` |
| R-29 | Operator "höchstens" (lte) | Werkbank → Bedingung → Vergleich | vorhanden | ✓ `labels.ts` |
| R-30 | Operator "zwischen" (between) | Werkbank → Bedingung → Vergleich | vorhanden | ✓ `labels.ts` |
| R-31 | Operator "ist einer von" (in) | Werkbank → Bedingung → Vergleich | vorhanden | ✓ `labels.ts` |
| R-32 | Operator "ist keiner von" (nin) | Werkbank → Bedingung → Vergleich | vorhanden | ✓ `labels.ts` |
| R-33 | Operator "enthält" (contains) | Werkbank → Bedingung → Vergleich | vorhanden | ✓ `labels.ts` |
| R-34 | Operator "ist in Liste" (in_list) | Werkbank → Bedingung → Vergleich | vorhanden | ✓ `labels.ts` |
| R-35 | Operator "ist nicht in Liste" (not_in_list) | Werkbank → Bedingung → Vergleich | vorhanden | ✓ `labels.ts` |
| R-36 | Auf Sperrliste (ctx.blocked) | Werkbank → „Bedingung hinzufügen“ → Feld (Häufig, Suche, „Alle Felder“); ausgeblendete Felder nur lesbar | vorhanden | ✓ `rules/rule-draft.ts` |
| R-37 | Uhrzeit und Wochentag (ctx.local_time) | Werkbank → „Bedingung hinzufügen“ → Feld (Häufig, Suche, „Alle Felder“); ausgeblendete Felder nur lesbar | vorhanden | ✓ `rules/rule-draft.ts` |
| R-38 | Nur wenn live (ctx.is_live) | Werkbank → „Bedingung hinzufügen“ → Feld (Häufig, Suche, „Alle Felder“); ausgeblendete Felder nur lesbar | vorhanden | ✓ `rules/rule-line.ts` |
| R-39 | Nachricht enthält (ctx.message) | Werkbank → „Bedingung hinzufügen“ → Feld (Häufig, Suche, „Alle Felder“); ausgeblendete Felder nur lesbar | vorhanden | ✓ `rules/rule-line.ts` |
| R-40 | Befehl (ctx.command) | Werkbank → „Bedingung hinzufügen“ → Feld (Häufig, Suche, „Alle Felder“); ausgeblendete Felder nur lesbar | vorhanden | ✓ `shared/catalog.ts` |
| R-41 | Befehlsargumente (ctx.command_args) | Werkbank → „Bedingung hinzufügen“ → Feld (Häufig, Suche, „Alle Felder“); ausgeblendete Felder nur lesbar | vorhanden | ✓ `shared/catalog.ts` |
| R-42 | Erster Sub (ctx.first_sub) | Werkbank → „Bedingung hinzufügen“ → Feld (Häufig, Suche, „Alle Felder“); ausgeblendete Felder nur lesbar | vorhanden | ✓ `rules/rule-draft.ts` |
| R-43 | Ist ein Upgrade (ctx.upgrade) | Werkbank → „Bedingung hinzufügen“ → Feld (Häufig, Suche, „Alle Felder“); ausgeblendete Felder nur lesbar | vorhanden | ✓ `labels.ts` |
| R-44 | Upgrade-Art (ctx.upgrade_kind) | Werkbank → „Bedingung hinzufügen“ → Feld (Häufig, Suche, „Alle Felder“); ausgeblendete Felder nur lesbar | vorhanden | ✓ `labels.ts` |
| R-45 | Vorherige Stufe (ctx.previous_tier) | Werkbank → „Bedingung hinzufügen“ → Feld (Häufig, Suche, „Alle Felder“); ausgeblendete Felder nur lesbar | vorhanden | ✓ `labels.ts` |
| R-46 | Monate im Voraus (ctx.duration_months) | Werkbank → „Bedingung hinzufügen“ → Feld (Häufig, Suche, „Alle Felder“); ausgeblendete Felder nur lesbar | vorhanden | ✓ `labels.ts` |
| R-47 | Kontoalter in Tagen (ctx.account_age_days) | Werkbank → „Bedingung hinzufügen“ → Feld (Häufig, Suche, „Alle Felder“); ausgeblendete Felder nur lesbar | vorhanden | ✓ `shared/catalog.ts` |
| R-48 | Events pro Minute (ctx.event_rate) | Werkbank → „Bedingung hinzufügen“ → Feld (Häufig, Suche, „Alle Felder“); ausgeblendete Felder nur lesbar | vorhanden |  |
| R-49 | Ereigniskombination (ctx.combo) | Werkbank → „Bedingung hinzufügen“ → Feld (Häufig, Suche, „Alle Felder“); ausgeblendete Felder nur lesbar | vorhanden | ✓ `rules/rule-draft.ts` |
| R-50 | Frühere Raids (ctx.raid_count) | Werkbank → „Bedingung hinzufügen“ → Feld (Häufig, Suche, „Alle Felder“); ausgeblendete Felder nur lesbar | vorhanden | ✓ `rules/rule-line.ts` |
| R-51 | Rolle (ctx.role) | Werkbank → „Bedingung hinzufügen“ → Feld (Häufig, Suche, „Alle Felder“); ausgeblendete Felder nur lesbar | vorhanden | ✓ `shared/catalog.ts` |
| R-52 | Kategorie (ID) (ctx.category_id) | Werkbank → „Bedingung hinzufügen“ → Feld (Häufig, Suche, „Alle Felder“); ausgeblendete Felder nur lesbar | vorhanden |  |
| R-53 | Kategorie (ctx.category_name) | Werkbank → „Bedingung hinzufügen“ → Feld (Häufig, Suche, „Alle Felder“); ausgeblendete Felder nur lesbar | vorhanden |  |
| R-54 | Gleiches Spiel (ctx.same_game) | Werkbank → „Bedingung hinzufügen“ → Feld (Häufig, Suche, „Alle Felder“); ausgeblendete Felder nur lesbar | vorhanden | ✓ `shared/catalog.ts` |
| R-55 | Events in dieser Session (ctx.session_count) | Werkbank → „Bedingung hinzufügen“ → Feld (Häufig, Suche, „Alle Felder“); ausgeblendete Felder nur lesbar | vorhanden |  |
| R-56 | Summe in dieser Session (ctx.session_amount) | Werkbank → „Bedingung hinzufügen“ → Feld (Häufig, Suche, „Alle Felder“); ausgeblendete Felder nur lesbar | vorhanden |  |
| R-57 | Art (ctx.sub_kind) | Werkbank → „Bedingung hinzufügen“ → Feld (Häufig, Suche, „Alle Felder“); ausgeblendete Felder nur lesbar | vorhanden | ✓ `rules/rule-draft.ts` |
| R-58 | Monate dabei (ctx.sub_months) | Werkbank → „Bedingung hinzufügen“ → Feld (Häufig, Suche, „Alle Felder“); ausgeblendete Felder nur lesbar | vorhanden | ✓ `rules/rule-line.ts` |
| R-59 | Monate am Stück (ctx.sub_streak_months) | Werkbank → „Bedingung hinzufügen“ → Feld (Häufig, Suche, „Alle Felder“); ausgeblendete Felder nur lesbar | vorhanden | ✓ `rules/rule-line.ts` |
| R-60 | Raid: Anzahl Raider (twitch.viewers) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden | ✓ `rules/rule-draft.ts` |
| R-61 | Raid: Raider (Nutzer) (twitch.from_broadcaster_user_id) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-62 | Raid: Raider (Login) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-63 | Raid: Raider (Anzeigename) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-64 | Raid: Ziel-Kanal (Nutzer-ID / Login / Anzeigename) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-65 | Follow: Follower (Nutzer) (twitch.user_id) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden | ✓ `rules/gift-rules-ui.ts` |
| R-66 | Follow: Follower (Login) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-67 | Follow: Follower (Anzeigename) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-68 | Follow: Follow-Zeitpunkt (followed_at) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-69 | Follow: +broadcaster | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-70 | Sub (channel.subscribe): Sub-Stufe (tier) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden | ✓ `labels.ts` |
| R-71 | Sub: Abonnent (Nutzer) (user_id) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-72 | Sub: Ist ein Geschenk-Sub (is_gift) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-73 | Sub: Abonnent (Login) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-74 | Sub: Abonnent (Anzeigename) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-75 | Sub: +broadcaster | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-76 | Resub (channel.subscription.message): Monate insgesamt (cumulative_months) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden | ✓ `labels.ts` |
| R-77 | Resub: Streak (Monate in Folge) (streak_months) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-78 | Resub: Nachricht (message.text) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-79 | Resub: Gekaufte Monate (duration_months) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-80 | Resub: Emote-ID (message.emotes[*].id) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-81 | Resub: Emote-Anfang (message.emotes[*].begin) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-82 | Resub: Emote-Ende (message.emotes[*].end) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-83 | Gift: Gift-Anzahl (total) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-84 | Gift: Gift-Stufe (tier) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-85 | Gift: Verschenker (Nutzer) (user_id) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-86 | Gift: Anonym (is_anonymous) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-87 | Gift: Insgesamt verschenkt (Kanal) (cumulative_total) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-88 | Gift: Verschenker (Login) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-89 | Gift: Verschenker (Anzeigename) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-90 | Gift: +broadcaster | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-91 | Cheer: Anzahl Bits (bits) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-92 | Cheer: Nachricht (message) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-93 | Cheer: Anonym (is_anonymous) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-94 | Cheer: Cheerer (Nutzer) (user_id) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-95 | Cheer: Cheerer (Login) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-96 | Cheer: Cheerer (Anzeigename) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-97 | Cheer: +broadcaster | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-98 | Bits: Anzahl Bits (bits) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-99 | Bits: Bits-Art (type) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-100 | Bits: Nachricht (message.text) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-101 | Bits: Nutzer (user_id) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-102 | Bits: Power-up-Art (power_up.type) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-103 | Bits: Power-up-Emote-ID (power_up.emote.id) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-104 | Bits: Power-up-Emote-Name (power_up.emote.name) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-105 | Bits: Nachrichteneffekt-ID (power_up.message_effect_id) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-106 | Bits: Eigenes Power-up (custom_power_up.title) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-107 | Bits: Belohnungs-ID (custom_power_up.reward_id) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-108 | Bits: Nachrichtenteil-Art (message.fragments[*].type) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-109 | Bits: Nachrichtenteil-Text (message.fragments[*].text) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-110 | Bits: Cheermote-Präfix | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-111 | Bits: Cheermote-Bits | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-112 | Bits: Cheermote-Stufe | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-113 | Bits: Emote-ID (fragments emote.id) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-114 | Bits: Emote-Set-ID | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-115 | Bits: Emote-Besitzer-ID | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-116 | Bits: Emote-Format (format[*]) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-117 | Bits: Nutzer (Login) / Nutzer (Anzeigename) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-118 | Bits: +broadcaster | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-119 | Kanalpunkte: Belohnung (reward.title) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-120 | Kanalpunkte: Kanalpunkte-Kosten (reward.cost) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-121 | Kanalpunkte: Eingabe des Zuschauers (user_input) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-122 | Kanalpunkte: Einlöser (Nutzer) (user_id) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-123 | Kanalpunkte: Belohnungs-ID (reward.id) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-124 | Kanalpunkte: Belohnungs-Beschreibung (reward.prompt) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-125 | Kanalpunkte: Status (status) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-126 | Kanalpunkte: Einlösungs-ID (id) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-127 | Kanalpunkte: Einlösezeitpunkt (redeemed_at) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-128 | Kanalpunkte: Einlöser (Login) / (Anzeigename) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-129 | Kanalpunkte: +broadcaster | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-130 | Shoutout gestartet: Empfänger (Nutzer) (to_broadcaster_user_id) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-131 | Shoutout gestartet: Zuschauer des eigenen Kanals (viewer_count) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-132 | Shoutout gestartet: Empfänger (Login) / (Anzeigename) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-133 | Shoutout gestartet: Auslösender Moderator (Nutzer) / (Login) / (Anzeigename) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-134 | Shoutout gestartet: Start / Cooldown-Ende / Ziel-Cooldown-Ende | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-135 | Shoutout gestartet: +broadcaster | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-136 | Shoutout erhalten: Absender (Nutzer) (from_broadcaster_user_id) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-137 | Shoutout erhalten: Zuschauer des Absenders (viewer_count) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-138 | Shoutout erhalten: Absender (Login) / (Anzeigename) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-139 | Shoutout erhalten: Start (started_at) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-140 | Shoutout erhalten: +broadcaster | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-141 | Hype Train (begin/progress/end): Hype-Train-Level (level) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-142 | Hype Train: Gesamtpunkte (total) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-143 | Hype Train: Hype-Train-Art (type) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-144 | Hype Train: Geteilter Train (is_shared_train) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-145 | Hype Train: Train-ID (id) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-146 | Hype Train: Start (started_at) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-147 | Hype Train: Top-Beitragender (Nutzer / Login / Name) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-148 | Hype Train: Beitragsart (top_contributions[*].type) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-149 | Hype Train: Beitragshöhe (top_contributions[*].total) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-150 | Hype Train: Letzter Beitrag (Nutzer / Login / Name) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-151 | Hype Train: Letzte Beitragsart (last_contribution.type) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-152 | Hype Train: Letzte Beitragshöhe (last_contribution.total) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-153 | Hype Train: Teilnehmender Kanal (Nutzer / Login / Name) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-154 | Hype Train begin/progress: Fortschritt im Level (progress) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-155 | Hype Train begin/progress: Ziel des Levels (goal) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-156 | Hype Train begin/progress: Ablauf (expires_at) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-157 | Hype Train end: Ende (ended_at) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-158 | Hype Train end: Cooldown-Ende (cooldown_ends_at) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-159 | Hype Train: +broadcaster | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-160 | Chat: Nachrichtentext (message.text) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-161 | Chat: Chatter (Nutzer) (chatter_user_id) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-162 | Chat: Chatter (Login) / (Anzeigename) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-163 | Chat: Nachrichtenart (message_type) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-164 | Chat: Abzeichen (badges[*].set_id) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-165 | Chat: Bits in der Nachricht (cheer.bits) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-166 | Chat: Antwort auf Nachricht (reply.parent_message_id) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-167 | Chat: Belohnungs-ID (channel_points_custom_reward_id) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-168 | Chat: Namensfarbe (color) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-169 | Chat: Nachrichten-ID (message_id) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-170 | Chat: Nachrichtenteil-Art (message.fragments[*].type) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-171 | Chat: Nachrichtenteil (message.fragments[*].text) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-172 | Chat: +broadcaster | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-173 | Follow-Welle: Anzahl ignorierter Follows (count) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-174 | Follow-Welle: Beginn der Welle / Ende der Welle (started_at, ended_at) | Werkbank → „Bedingung hinzufügen“ → Feld (Katalog mit src/shared/catalog.ts abgeglichen) | vorhanden |  |
| R-175 | Test: Testtext (message) | Regeln → Linie „Test“ (nur Rolle Super-Admin) | vorhanden |  |
| R-176 | Test: Testereignis (is_test) | Regeln → Linie „Test“ (nur Rolle Super-Admin) | vorhanden |  |
| R-177 | Alert abspielen (type alert) | Werkbank → Ausgang → „Alert abspielen“ (Galerie) | vorhanden |  |
| R-178 | Topfi spricht (type topfi) | Werkbank → Ausgang → „Topfi spricht“ | vorhanden |  |
| R-179 | Topfi: Ersatz-Alert ("Ersatz: name") | Werkbank → Topfi-Ausgang: „Ersatz-Alert“, „Wenn Topfi belegt ist“ | vorhanden |  |
| R-180 | Topfi: Wenn Topfi belegt (after_busy) | Werkbank → Topfi-Ausgang: „Ersatz-Alert“, „Wenn Topfi belegt ist“ | vorhanden |  |
| R-181 | Im Chat antworten (type chat_reply) | Werkbank → Aktion „Im Chat antworten“ (500 Zeichen, Platzhalter-Chips) | vorhanden |  |
| R-182 | Chat-Antwort: max_chars | Werkbank → Chat-Aktion: Zeile „Nur über den Server einstellbar“ | nur Anzeige, wie heute |  |
| R-183 | Chat-Antwort: reply_to_trigger | Werkbank → Chat-Aktion: Zeile „Nur über den Server einstellbar“ | nur Anzeige, wie heute |  |
| R-184 | Chat reply rendering | Werkbank → Chat-Aktion: Hinweis zu Sperrbegriffen | vorhanden |  |
| R-185 | An Discord senden (type webhook) | Werkbank → Aktion „An Discord senden“: Ziel + Nachricht | vorhanden |  |
| R-186 | Discord webhook URL rules (actions/webhook.ts) | Server (URL-Regeln, keine Oberfläche heute) | bewusst nicht: Grenze oder Recht |  |
| R-187 | Discord template: viewer placeholders | Werkbank → Discord-Nachricht: Chips | vorhanden |  |
| R-188 | OBS-Szene wechseln (type obs_scene) | Werkbank → Aktion „OBS-Szene wechseln“ + „Andere Szene …“ | vorhanden |  |
| R-189 | OBS: return_scene | Werkbank → OBS-Aktion: Server-Hinweis „zurück zu … nach … ms“ | nur Anzeige, wie heute |  |
| R-190 | OBS: return_after_ms | Werkbank → OBS-Aktion: Server-Hinweis „zurück zu … nach … ms“ | nur Anzeige, wie heute |  |
| R-191 | OBS message | Protokoll zu OBS, kein Bedienelement | bewusst nicht: intern |  |
| R-192 | Zähler erhöhen (type counter) | Werkbank → Aktion „Zähler erhöhen“: wählen oder „Anlegen“; Schlüssel gelöschter Zähler bekommt -2 | vorhanden |  |
| R-193 | Zähler: delta | Werkbank → Zähler-Aktion: „Schrittweite“, „Ändern um“ | vorhanden |  |
| R-194 | Ignorieren (type ignore) | Werkbank → „Ignorieren“ / „Nichts abspielen“ | vorhanden |  |
| R-195 | Nichts abspielen (dashboard playback option) | Werkbank → „Ignorieren“ / „Nichts abspielen“ | vorhanden |  |
| R-196 | Sprachausgabe (tts) | Werkbank: nur Anzeige (nicht anlegbar, wie heute) | vorhanden |  |
| R-197 | Zusatzaktionen pro Immer-Liste | Werkbank → „Zusätzlich jedes Mal“ / je Ausgang / „Weiterer Ausgang“ (Grenzen 8) | vorhanden |  |
| R-198 | Zusatzaktionen pro Variante | Werkbank → „Zusätzlich jedes Mal“ / je Ausgang / „Weiterer Ausgang“ (Grenzen 8) | vorhanden |  |
| R-199 | Varianten (choices) | Werkbank → „Zusätzlich jedes Mal“ / je Ausgang / „Weiterer Ausgang“ (Grenzen 8) | vorhanden |  |
| R-200 | Ein Alert oder Topfi pro Variante | Werkbank → „Zusätzlich jedes Mal“ / je Ausgang / „Weiterer Ausgang“ (Grenzen 8) | vorhanden |  |
| R-201 | Playback nicht in Immer-Liste | Werkbank → „Zusätzlich jedes Mal“ / je Ausgang / „Weiterer Ausgang“ (Grenzen 8) | vorhanden |  |
| R-202 | Mindestens eine Aktion | Werkbank: Warnung „Füge mindestens eine Aktion hinzu.“ | vorhanden |  |
| R-203 | Aktion Immer ausführen label (section) | Werkbank: Block „dazu“, Aktionsauswahl je Ausgang | vorhanden |  |
| R-204 | Aktionen-Auswahl in Variante (Playback select) | Werkbank: Block „dazu“, Aktionsauswahl je Ausgang | vorhanden |  |
| R-205 | Variante Zusatzaktion-Typen | Werkbank: Block „dazu“, Aktionsauswahl je Ausgang | vorhanden |  |
| R-206 | Name der Regel (name) | Werkbank: Namensfeld (80 Zeichen) | vorhanden |  |
| R-207 | Aktiviert (enabled) | Weichenliste: Schalter je Weiche | vorhanden |  |
| R-208 | Vorrang in der Warteschlange (priority) | Werkbank → „Mehr einstellen“ → Vorrang Normal/Hoch | vorhanden |  |
| R-209 | Anteil pro Variante (weight_pct) | Werkbank → Anteile: Zahlenfelder und Balkengriffe (Pfeiltasten) | vorhanden |  |
| R-210 | Gleichmäßig verteilen | Werkbank → „Gleichmäßig verteilen“, Anteilsmeldung, Zeile „Test: …“ → Testwerte „Ausgang erzwingen“ | vorhanden |  |
| R-211 | Anteil-Statustext | Werkbank → „Gleichmäßig verteilen“, Anteilsmeldung, Zeile „Test: …“ → Testwerte „Ausgang erzwingen“ | vorhanden |  |
| R-212 | Neue Variante: Anteil | Werkbank → „Gleichmäßig verteilen“, Anteilsmeldung, Zeile „Test: …“ → Testwerte „Ausgang erzwingen“ | vorhanden |  |
| R-213 | Variante zufällig (draw) | Werkbank → „Gleichmäßig verteilen“, Anteilsmeldung, Zeile „Test: …“ → Testwerte „Ausgang erzwingen“ | vorhanden |  |
| R-214 | Variante erzwingen (force choice) | Werkbank → „Gleichmäßig verteilen“, Anteilsmeldung, Zeile „Test: …“ → Testwerte „Ausgang erzwingen“ | vorhanden |  |
| R-215 | Pause danach: Keine | Werkbank → „Pause danach“ (Vorgaben, eigene Zeit, Einheit, Für alle/Pro Zuschauer, Testhinweis) | vorhanden |  |
| R-216 | Pause danach: 1 Min | Werkbank → „Pause danach“ (Vorgaben, eigene Zeit, Einheit, Für alle/Pro Zuschauer, Testhinweis) | vorhanden |  |
| R-217 | Pause danach: 1 Std | Werkbank → „Pause danach“ (Vorgaben, eigene Zeit, Einheit, Für alle/Pro Zuschauer, Testhinweis) | vorhanden |  |
| R-218 | Pause danach: 1× pro Tag | Werkbank → „Pause danach“ (Vorgaben, eigene Zeit, Einheit, Für alle/Pro Zuschauer, Testhinweis) | vorhanden |  |
| R-219 | Eigene Pause (cooldown_s) | Werkbank → „Pause danach“ (Vorgaben, eigene Zeit, Einheit, Für alle/Pro Zuschauer, Testhinweis) | vorhanden |  |
| R-220 | Pause-Einheit | Werkbank → „Pause danach“ (Vorgaben, eigene Zeit, Einheit, Für alle/Pro Zuschauer, Testhinweis) | vorhanden |  |
| R-221 | Pause Grenzen (server) | Werkbank → „Pause danach“ (Vorgaben, eigene Zeit, Einheit, Für alle/Pro Zuschauer, Testhinweis) | vorhanden |  |
| R-222 | Pause-Zusammenfassung | Werkbank → „Pause danach“ (Vorgaben, eigene Zeit, Einheit, Für alle/Pro Zuschauer, Testhinweis) | vorhanden |  |
| R-223 | Pause gilt: für alle (scope rule) | Werkbank → „Pause danach“ (Vorgaben, eigene Zeit, Einheit, Für alle/Pro Zuschauer, Testhinweis) | vorhanden |  |
| R-224 | Pause gilt: pro Zuschauer (scope user) | Werkbank → „Pause danach“ (Vorgaben, eigene Zeit, Einheit, Für alle/Pro Zuschauer, Testhinweis) | vorhanden |  |
| R-225 | Pause nicht im Test | Werkbank → „Pause danach“ (Vorgaben, eigene Zeit, Einheit, Für alle/Pro Zuschauer, Testhinweis) | vorhanden |  |
| R-226 | Zuschauertext (tts_user_text) | Werkbank → „Mehr einstellen“ → Zuschauertext | vorhanden |  |
| R-227 | Eigener Text (text_override) | Werkbank → „Eigener Text“ (500 Zeichen, Vorschau) | vorhanden |  |
| R-228 | Gilt auch für verschenkte Subs (include_gifts) | Werkbank → „Mehr einstellen“ → „Gilt auch für verschenkte Subs“ | vorhanden |  |
| R-229 | Chip "auch Geschenke" | Chip „auch Geschenke“ im Werkbankkopf | vorhanden | ✓ `rules/RuleRow.tsx` |
| R-230 | Chip "Persönlich" | Chip „Persönlich“ an der Weiche, aus den Bedingungen abgeleitet | vorhanden | ✓ `rules/RuleRow.tsx` |
| R-231 | Testen als: Als Sub / Als Geschenk | Zeile „Test: …“ → Testwerte „Als Sub / Als Geschenk“; Weiche „Sonst“; Marke „Umstellung“ | vorhanden |  |
| R-232 | Sonst (is_fallback) | Zeile „Test: …“ → Testwerte „Als Sub / Als Geschenk“; Weiche „Sonst“; Marke „Umstellung“ | vorhanden |  |
| R-233 | Alle Verlängerungen (is_legacy_fallback) | Zeile „Test: …“ → Testwerte „Als Sub / Als Geschenk“; Weiche „Sonst“; Marke „Umstellung“ | vorhanden |  |
| R-234 | Reihenfolge verschieben | Weichenliste: ziehen/Pfeiltasten/„Nach oben, unten, an Position“; „Neue Weiche“ bis 100 | vorhanden |  |
| R-235 | Auswertungsreihenfolge | Weichenliste: ziehen/Pfeiltasten/„Nach oben, unten, an Position“; „Neue Weiche“ bis 100 | vorhanden |  |
| R-236 | Regeln pro Ereignistyp | Weichenliste: ziehen/Pfeiltasten/„Nach oben, unten, an Position“; „Neue Weiche“ bis 100 | vorhanden |  |
| R-237 | Bedingungen max | Werkbank: max. 12/13 Bedingungen, „und“, Feld, Vergleich | vorhanden |  |
| R-238 | Bedingungen-Logik | Werkbank: max. 12/13 Bedingungen, „und“, Feld, Vergleich | vorhanden |  |
| R-239 | Bedingung: Feld | Werkbank: max. 12/13 Bedingungen, „und“, Feld, Vergleich | vorhanden |  |
| R-240 | Bedingung: Operator | Werkbank: max. 12/13 Bedingungen, „und“, Feld, Vergleich | vorhanden |  |
| R-241 | Bedingung: Wert (number int) | Werkbank → Bedingung: Wertfelder mit Einheit | vorhanden |  |
| R-242 | Bedingung: Wert (int between) | Werkbank → Bedingung: Wertfelder mit Einheit | vorhanden |  |
| R-243 | Bedingung: Wert (time) | Werkbank → Bedingung: Wertfelder mit Einheit | vorhanden |  |
| R-244 | Bedingung: Wert (text / id) | Werkbank → Bedingung: Wertfelder mit Einheit | vorhanden |  |
| R-245 | Bedingung: Wert (enum / bool) | Werkbank → Bedingung: Wertfelder mit Einheit | vorhanden |  |
| R-246 | Bedingung: Wert (in/nin/between) | Werkbank → Bedingung „ist einer von“: Häkchen bzw. Chips | vereinfacht |  |
| R-247 | Bedingung: Wert (combo) | Werkbank → Kombination; Uhrzeit mit Tagesbalken und Wochentagen | vorhanden |  |
| R-248 | Bedingung: Wert (local_time) | Werkbank → Kombination; Uhrzeit mit Tagesbalken und Wochentagen | vorhanden |  |
| R-249 | Bedingung: Wert (in_list / not_in_list) | Werkbank → Bedingung „Liste“: Auswahl | vereinfacht |  |
| R-250 | Bedingung entfernen | Bedingungs-Popover → „Bedingung entfernen“ | vorhanden |  |
| R-251 | Vorlagen "Aus Vorlage" | „Vorlage wählen“ (5 Vorlagen) | vorhanden | ✓ `rules/rule-draft.ts` |
| R-252 | Neue Regel | „Neue Weiche“ und „+“ zwischen Stationen | vorhanden |  |
| R-253 | Regel bearbeiten / Bearbeiten | Klick auf die Station öffnet die Werkbank | vorhanden |  |
| R-254 | Sonstige Chips in row | Zeichen/Marken an der Station | vorhanden |  |
| R-255 | Satz-Zusammenfassung | Werkbank als Satz; „Mehr einstellen“; Discord-Editor | vorhanden |  |
| R-256 | Erweitert (Advanced toggle) | Werkbank als Satz; „Mehr einstellen“; Discord-Editor | vorhanden |  |
| R-257 | Discord template editor | Werkbank als Satz; „Mehr einstellen“; Discord-Editor | vorhanden |  |
| R-258 | Platzhalter-Chips (TextTemplateEditor) | Platzhalter-Chips an Textfeldern | vorhanden |  |
| R-259 | Template token syntax | Vorschau unter dem Textfeld | vorhanden |  |
| R-260 | Regel prüfen (data-rule-check) | Werkbank → Prüfen „Nur diese Weiche“, auch aus oder verdeckt; prüft auch den Entwurf und sagt das | vorhanden | ✓ „Nur prüfen“ nimmt den ungespeicherten Entwurf, auch einer neuen Regel, und sagt das (`RuleTestPanel.tsx`, `src/channel/rule-check.ts`), dazu „12 von 40 hätten gepasst“. |
| R-261 | Prüfergebnis je Bedingung | „Nur prüfen“: je Bedingung wahr/falsch | vorhanden |  |
| R-262 | Test senden (Regel, Aside, data-rule-test-send) | Werkbank → „Diese Weiche testen“ → „Im Overlay testen“ (nur diese Weiche); ganze Linie: „Signal fahren lassen“ | vorhanden | ✓ `rules/RuleTestPanel.tsx` |
| R-263 | Test senden (Regel, Editor, data-editor-test) | Werkbank → „Diese Weiche testen“ → „Im Overlay testen“ (nur diese Weiche); ganze Linie: „Signal fahren lassen“ | vorhanden | ✓ `rules/RulesSection.tsx` |
| R-264 | Aktionen wirklich ausführen (run_fx) | Zeile „Test: …“ → Testwerte: „Aktionen wirklich ausführen“ (mit Rückfrage), Testfelder | vorhanden |  |
| R-265 | Testfelder (fixtures) | Zeile „Test: …“ → Testwerte: „Aktionen wirklich ausführen“ (mit Rückfrage), Testfelder | vorhanden |  |
| R-266 | Generic test: Ereignis (data-test-type) | Live → Testpult: Ereigniswahl + „Test senden“; Schnellsuche | vorhanden | ✓ `sections/ConnectionSection.tsx` |
| R-267 | Generic test: Test senden (data-test-send) | Live → Testpult: Ereigniswahl + „Test senden“; Schnellsuche | vorhanden | ✓ `sections/ConnectionSection.tsx` |
| R-268 | Editor: Verwerfen | Kopf → „Verwerfen“ | vorhanden |  |
| R-269 | Editor: Speichern | Kopf → „Speichern“ | vorhanden |  |
| R-270 | Dirty guard on switching | Entwürfe bleiben beim Regelwechsel erhalten; Rückfrage beim Ortswechsel | vorhanden | ✓ Entwürfe bleiben je Regel im Speicher der Seite und sind im Linienplan markiert (`kept-drafts.ts`). Rückfrage nur beim Neuladen oder Verlassen der Seite; ein Wechsel des Orts in der App verwirft nichts. |
| R-271 | Delete confirmation | Löschen sofort, Toast „Rückgängig“ | vereinfacht | ✓ Löscht sofort, Meldung mit „Rückgängig“ stellt Platz und Inhalt wieder her; Rückfrage nur bei laufendem Stream oder ungespeichertem Entwurf (`RulesSection.tsx`, `changes.spec.ts`). |
| R-272 | Toggle locks | Werkbank/Weichenliste: gesperrte Zustände mit Grund | vorhanden |  |
| R-273 | Move locks | Werkbank/Weichenliste: gesperrte Zustände mit Grund | vorhanden |  |
| R-274 | Template locks | Werkbank/Weichenliste: gesperrte Zustände mit Grund | vorhanden |  |
| R-275 | Choice weight locks | Werkbank/Weichenliste: gesperrte Zustände mit Grund | vorhanden |  |
| R-276 | Choice side-effect add lock | Werkbank/Weichenliste: gesperrte Zustände mit Grund | vorhanden |  |
| R-277 | Add choice lock | Werkbank/Weichenliste: gesperrte Zustände mit Grund | vorhanden |  |
| R-278 | Gift checkbox lock | Werkbank/Weichenliste: gesperrte Zustände mit Grund | vorhanden |  |
| R-279 | Testen als lock | Werkbank/Weichenliste: gesperrte Zustände mit Grund | vorhanden |  |
| R-280 | Name lock | Werkbank/Weichenliste: gesperrte Zustände mit Grund | vorhanden |  |
| R-281 | Topfi lock | Werkbank/Weichenliste: gesperrte Zustände mit Grund | vorhanden |  |
| R-282 | Counter-create lock and message | Werkbank → Zähler-Aktion | vorhanden |  |
| R-283 | Counter delta amount lock | Werkbank: Mengen-Schrittweite und Szenenfeld mit Sperren | vorhanden |  |
| R-284 | Scene field lock | Werkbank: Mengen-Schrittweite und Szenenfeld mit Sperren | vorhanden |  |
| R-285 | Webhook target lock | Werkbank → Discord-Ziel | vorhanden |  |
| R-286 | Erweitert hidden | „Mehr einstellen“; Vorschaubild in der Werkbank | vorhanden |  |
| R-287 | Vorschau (Aside) | „Mehr einstellen“; Vorschaubild in der Werkbank | vorhanden |  |
| R-288 | Aside sections open state | Seitenspalte aufgelöst; Inhalte fest in Werkbank/Live/Kanal | vereinfacht |  |
| R-289 | OBS-Hilfe (Aside, connection) | Live → „OBS-Hilfe“; Kanal → Verbindung → Status | vorhanden |  |
| R-290 | Status (Aside, connection) | Live → „OBS-Hilfe“; Kanal → Verbindung → Status | vorhanden |  |

### Regeln: nur Server

| ID | Heutige Funktion | Neuer Platz | Stand | Code |
|---|---|---|---|---|
| S-01 (Server) | Remote conditions not offered in dashboard: ctx.role (in, nin) | Bedingung nur lesbar („bietet das Dashboard nicht an“) bzw. nicht angeboten | nur Anzeige, wie heute |
| S-02 (Server) | ctx.account_age_days | Bedingung nur lesbar („bietet das Dashboard nicht an“) bzw. nicht angeboten | nur Anzeige, wie heute |
| S-03 (Server) | ctx.category_id | Bedingung nur lesbar („bietet das Dashboard nicht an“) bzw. nicht angeboten | nur Anzeige, wie heute |
| S-04 (Server) | ctx.category_name | Bedingung nur lesbar („bietet das Dashboard nicht an“) bzw. nicht angeboten | nur Anzeige, wie heute |
| S-05 (Server) | ctx.same_game | Bedingung nur lesbar („bietet das Dashboard nicht an“) bzw. nicht angeboten | nur Anzeige, wie heute |
| S-06 (Server) | ctx.upgrade, upgrade_kind, previous_tier, duration_months on types other than … | Bedingung nur lesbar („bietet das Dashboard nicht an“) bzw. nicht angeboten | vorhanden |
| S-07 (Server) | Chat reply mode "claude" | Werkbank: Server-Zeile „Nur über den Server einstellbar“ | nur Anzeige, wie heute |
| S-08 (Server) | Chat reply: reply_to_trigger | Werkbank: Server-Zeile „Nur über den Server einstellbar“ | nur Anzeige, wie heute |
| S-09 (Server) | Chat reply: max_chars | Werkbank: Server-Zeile „Nur über den Server einstellbar“ | nur Anzeige, wie heute |
| S-10 (Server) | OBS: return_scene (≤80) and return_after_ms (0-600 000) | Werkbank: Server-Zeile „Nur über den Server einstellbar“ | nur Anzeige, wie heute |
| S-11 (Server) | Rule type alertwerk.test and alertwerk.follow_wave as rule types | Regeln: Linien „Test“ (Super-Admin) und „Follow-Welle“ | vorhanden |
| S-12 (Server) | Stream events (stream.online, stream.offline) as test events | Server, heute ohne Bedienelement | bewusst nicht: intern |
| S-13 (Server) | Choices up to 10 and always actions up to 8 on server | Server, heute ohne Bedienelement | bewusst nicht: Grenze oder Recht |
| S-14 (Server) | Rule create and update fields: expected_revision, expected_record_id, … | Server, heute ohne Bedienelement | bewusst nicht: intern |
| S-15 (Server) | Preview request fields: "event" (raw payload object, exclusive with "fields"), "as", … | Server, heute ohne Bedienelement | bewusst nicht: intern |
| S-16 (Server) | Test request fields | Server, heute ohne Bedienelement | bewusst nicht: intern |
| S-17 (Server) | Rule export/import keys | Kanalübersicht → „Verwaltung“ (Super-Admin): Konfiguration exportieren/importieren | vorhanden |
| S-18 (Server) | Counter reserved names | Server, heute ohne Bedienelement | bewusst nicht: Grenze oder Recht |
| S-19 (Server) | Event-log filter "limit" | Server, heute ohne Bedienelement | bewusst nicht: intern |
| S-20 (Server) | Event-log filter "before" (cursor) | Ereignisse: „Ältere laden“ | vorhanden |
| S-21 (Server) | Event-log filter "user" max 80 chars | Ereignisse: Filter „Name, Login, ID“, höchstens 80 Zeichen | vorhanden |
| S-22 (Server) | Uncovered chat fields | Server, heute ohne Bedienelement | bewusst nicht: intern |
| S-23 (Server) | tts action label | Server, heute ohne Bedienelement | bewusst nicht: intern |

### Ereignisse (Event-Log)

| ID | Heutige Funktion | Neuer Platz | Stand | Code |
|---|---|---|---|---|
| E-01 | Ereignistyp (type filter) | Live → Ereignisse → Filter „Alle Ereignistypen“ | vorhanden |  |
| E-02 | Status (status filter) | Live → Ereignisse: Filterzeile (Status, Quelle, Zeitraum, Von/Bis, Nutzer, Zurücksetzen, Anzahl), dazu Zeitleiste | vorhanden |  |
| E-03 | Quelle (origin filter, param test) | Live → Ereignisse: Filterzeile (Status, Quelle, Zeitraum, Von/Bis, Nutzer, Zurücksetzen, Anzahl), dazu Zeitleiste | vorhanden |  |
| E-04 | Zeitraum (period) | Live → Ereignisse: Filterzeile und Zeitleiste; Klick auf einen Abschnitt engt die Liste ein, „Ganzer Zeitraum“ hebt es auf | vorhanden |  |
| E-05 | Von / Bis (custom range) | Live → Ereignisse: Filterzeile (Status, Quelle, Zeitraum, Von/Bis, Nutzer, Zurücksetzen, Anzahl), dazu Zeitleiste | vorhanden |  |
| E-06 | Nutzer (user filter) | Live → Ereignisse: Filterzeile (Status, Quelle, Zeitraum, Von/Bis, Nutzer, Zurücksetzen, Anzahl), dazu Zeitleiste | vorhanden |  |
| E-07 | Zurücksetzen | Live → Ereignisse: Filterzeile (Status, Quelle, Zeitraum, Von/Bis, Nutzer, Zurücksetzen, Anzahl), dazu Zeitleiste | vorhanden |  |
| E-08 | Filter apply trigger | Live → Ereignisse: Filterzeile (Status, Quelle, Zeitraum, Von/Bis, Nutzer, Zurücksetzen, Anzahl), dazu Zeitleiste | vorhanden |  |
| E-09 | Ereignisliste: Anzahl | Live → Ereignisse: Filterzeile (Status, Quelle, Zeitraum, Von/Bis, Nutzer, Zurücksetzen, Anzahl), dazu Zeitleiste | vorhanden |  |
| E-10 | Tabellenspalten | Liste: Nutzer/Typ/Inhalt, Regel, Zeit, Status | vorhanden |  |
| E-11 | Ältere laden | Ereignisliste → „Ältere laden“; Detail rechts: Erneut abspielen, So wurde entschieden, Abspielen, Eingang, Payload, Abo-Wechsel | vorhanden |  |
| E-12 | Details öffnen / schließen | Ereignisliste → „Ältere laden“; Detail rechts: Erneut abspielen, So wurde entschieden, Abspielen, Eingang, Payload, Abo-Wechsel | vorhanden |  |
| E-13 | Erneut abspielen (replay) | Ereignis → „Erneut abspielen“: gespeicherte Szene, Sperren von heute, eigene Fehlertexte | vorhanden |  |
| E-14 | Replay error messages | Ereignis → „Erneut abspielen“: gespeicherte Szene, Sperren von heute, eigene Fehlertexte | vorhanden |  |
| E-15 | Eingang: Quelle / Version | Ereignisliste → „Ältere laden“; Detail rechts: Erneut abspielen, So wurde entschieden, Abspielen, Eingang, Payload, Abo-Wechsel | vorhanden |  |
| E-16 | Eingang: Nachrichten-ID | Ereignisliste → „Ältere laden“; Detail rechts: Erneut abspielen, So wurde entschieden, Abspielen, Eingang, Payload, Abo-Wechsel | vorhanden |  |
| E-17 | Eingang: Empfangen, Ereigniszeit, Nutzer, Quelle (Test/Echt), Gesperrt (Ja/Nein), … | Ereignisliste → „Ältere laden“; Detail rechts: Erneut abspielen, So wurde entschieden, Abspielen, Eingang, Payload, Abo-Wechsel; bei Gesperrten maskiert | vorhanden |  |
| E-18 | Abo-Wechsel (sub upgrade summary) | Ereignisliste → „Ältere laden“; Detail rechts: Erneut abspielen, So wurde entschieden, Abspielen, Eingang, Payload, Abo-Wechsel | vorhanden |  |
| E-19 | Payload anzeigen | Ereignisliste → „Ältere laden“; Detail rechts: Erneut abspielen, So wurde entschieden, Abspielen, Eingang, Payload, Abo-Wechsel | vorhanden |  |
| E-20 | Routing: Grund | Ereignisliste → „Ältere laden“; Detail rechts: Erneut abspielen, So wurde entschieden, Abspielen, Eingang, Payload, Abo-Wechsel | vorhanden |  |
| E-21 | Routing: Variante | Ereignisliste → „Ältere laden“; Detail rechts: Erneut abspielen, So wurde entschieden, Abspielen, Eingang, Payload, Abo-Wechsel | vorhanden |  |
| E-22 | Routing per rule step | Detail → „So wurde entschieden“: Schritte je Regel; „Zur Regel“ folgt der Kennung der Regel („Seitdem geändert“, „Regel gelöscht“, „Regel nicht eindeutig“) | vorhanden |  |
| E-23 | Routing per condition | Detail → „So wurde entschieden“: je Bedingung Soll, Ergebnis und Ist in den Worten des Katalogs | vorhanden |  |
| E-24 | Abspielen: Status | Ereignisliste → „Ältere laden“; Detail rechts: Erneut abspielen, So wurde entschieden, Abspielen, Eingang, Payload, Abo-Wechsel | vorhanden |  |
| E-25 | Abspielen: Medium | Ereignisliste → „Ältere laden“; Detail rechts: Erneut abspielen, So wurde entschieden, Abspielen, Eingang, Payload, Abo-Wechsel | vorhanden |  |
| E-26 | Abspielen: Abgespielt um, Abspiel-ID | Detail → Abspielen | vorhanden |  |
| E-27 | Abspielen: KI-Ursprung | Detail → „KI-Ursprung“ | vorhanden |  |
| E-28 | Abspielen: TTS-Text, Stimme, Cache-Treffer | Detail → Abspielen, „Szenen-Daten anzeigen“, Verlauf, Aktionen, Grundtexte | vorhanden |  |
| E-29 | Szenen-Daten anzeigen; replay note | Detail → Abspielen, „Szenen-Daten anzeigen“, Verlauf, Aktionen, Grundtexte; bei Gesperrten maskiert | vorhanden |  |
| E-30 | Verlauf (history) | Detail → Abspielen, „Szenen-Daten anzeigen“, Verlauf, Aktionen, Grundtexte | vorhanden |  |
| E-31 | Aktionen | Detail → Abspielen, „Szenen-Daten anzeigen“, Verlauf, Aktionen, Grundtexte | vorhanden |  |
| E-32 | Grund labels (reasonLabels, labels.ts:36-45) | Detail → Abspielen, „Szenen-Daten anzeigen“, Verlauf, Aktionen, Grundtexte | vorhanden |  |
| E-33 | Phasen labels | Detail → Status | vorhanden |  |
| E-34 | Ereignis-Status-Chip | Statusmarke in der Liste, Zeitformat, Fokus aufs Detail | vorhanden |  |
| E-35 | Ereigniszeit format | Statusmarke in der Liste, Zeitformat, Fokus aufs Detail | vorhanden |  |
| E-36 | Fokus und Sprung | Statusmarke in der Liste, Zeitformat, Fokus aufs Detail | vorhanden |  |
| E-37 | Server filter list (not all shown in UI) | Server, heute ohne Bedienelement | bewusst nicht: intern |  |
| E-38 | Row limit in server SQL | Server, heute ohne Bedienelement | bewusst nicht: Grenze oder Recht |  |

### Alert-Editor

| ID | Heutige Funktion | Neuer Platz | Stand | Code |
|---|---|---|---|---|
| A-01 | Alert-Name (sr-only label "Alert-Name") | Alerts → Editor: Namensfeld im Kopf (80) | vorhanden | ✓ `editor/AlertsSection.tsx` |
| A-02 | Rückgängig / Wiederholen (aria "Rückgängig", "Wiederholen") | Editor: Rückgängig/Wiederholen, Tasten | vorhanden | ✓ `editor/AlertEditor.tsx` |
| A-03 | Vorschau (Select, Label "Vorschau") | Editor → eigene Vorschau-Auswahl „Ereignis“ | vorhanden | ✓ `sections/TopfiSection.tsx` |
| A-04 | Zustand (Segment, aria "Zustand") | Editor: Umschalter Normal/Neutral | vorhanden | ✓ `sections/ConnectionSection.tsx` |
| A-05 | Test senden | Editor → „Testen“: genau dieser Alert, Regeln bleiben unberührt | vorhanden |  |
| A-06 | Zoom (Label "Zoom") | Zoom-Leiste; „Mehr: Rahmen“ → Format, Breite, Höhe | vorhanden |  |
| A-07 | Format (Rahmen) | Zoom-Leiste; „Mehr: Rahmen“ → Format, Breite, Höhe | vorhanden |  |
| A-08 | Breite (Rahmen, px) | Zoom-Leiste; „Mehr: Rahmen“ → Format, Breite, Höhe | vorhanden |  |
| A-09 | Höhe (Rahmen, px) | Zoom-Leiste; „Mehr: Rahmen“ → Format, Breite, Höhe | vorhanden |  |
| A-10 | Rahmen-Startwerte | „Mehr: Rahmen“ → „Eigen“ | vorhanden |  |
| A-11 | An Inhalt anpassen (Rahmen) | „An Inhalt anpassen“ | vorhanden |  |
| A-12 | Canvas-Maße (Anzeige) | Maßanzeige; Einfüge-Leiste links (max. 24 Ebenen) | vorhanden |  |
| A-13 | "+ Ebene" Menü | Maßanzeige; Einfüge-Leiste links (max. 24 Ebenen) | vorhanden |  |
| A-14 | Ebenenliste: Auswahl und Umbenennen | Ebenenliste: Doppelklick auf den Namen; Enter übernimmt, Escape verwirft | vorhanden |  |
| A-15 | Ebenen-Aktionen: nach oben, nach unten, duplizieren, löschen | Ebene: hoch/runter, duplizieren, löschen (Rückgängig) | vorhanden |  |
| A-16 | Ebene ausblenden / anzeigen (Auge) | Auge je Ebene (nur im Editor) | vorhanden |  |
| A-17 | Ebene sperren / entsperren (Schloss) | Schloss je Ebene | vorhanden |  |
| A-18 | Ebene verschieben (Griff, Drag & Drop) | Ziehen in der Ebenenliste | vorhanden |  |
| A-19 | Bausteine (Select, "Einfügen") | „Bausteine“, Beispiele, Ebenenname, x/y/w/h, Reihenfolge, Deckkraft | vorhanden | ✓ `editor/LayerList.tsx` |
| A-20 | Beispiele (Select, "Importieren") | „Bausteine“, Beispiele, Ebenenname, x/y/w/h, Reihenfolge, Deckkraft | vorhanden | ✓ `editor/LayerList.tsx` |
| A-21 | Ebenenname (Label "Ebenenname") | „Bausteine“, Beispiele, Ebenenname, x/y/w/h, Reihenfolge, Deckkraft | vorhanden | ✓ `editor/Inspector.tsx` |
| A-22 | x %, y %, w %, h % | „Bausteine“, Beispiele, Ebenenname, x/y/w/h, Reihenfolge, Deckkraft | vorhanden |  |
| A-23 | Reihenfolge (z) | „Bausteine“, Beispiele, Ebenenname, x/y/w/h, Reihenfolge, Deckkraft | vorhanden |  |
| A-24 | Deckkraft (%) | „Bausteine“, Beispiele, Ebenenname, x/y/w/h, Reihenfolge, Deckkraft | vorhanden |  |
| A-25 | Größe im Rahmen (Bild, Video, Avatar) | Inspektor → „Füllen / Ganz zeigen“ | vorhanden |  |
| A-26 | Sichtbar im Zustand: Normal | Inspektor: sichtbar Normal/Neutral; Eingang/Ausgang (Bewegung, Verzögerung, Dauer, Richtung) | vorhanden |  |
| A-27 | Sichtbar im Zustand: Neutral | Inspektor: sichtbar Normal/Neutral; Eingang/Ausgang (Bewegung, Verzögerung, Dauer, Richtung) | vorhanden |  |
| A-28 | Eingang: Bewegung | Inspektor: sichtbar Normal/Neutral; Eingang/Ausgang (Bewegung, Verzögerung, Dauer, Richtung) | vorhanden |  |
| A-29 | Eingang: Verzögerung | Inspektor: sichtbar Normal/Neutral; Eingang/Ausgang (Bewegung, Verzögerung, Dauer, Richtung) | vorhanden |  |
| A-30 | Eingang: Dauer | Inspektor: sichtbar Normal/Neutral; Eingang/Ausgang (Bewegung, Verzögerung, Dauer, Richtung) | vorhanden |  |
| A-31 | Eingang: Richtung (nur bei Hochgleiten) | Inspektor: sichtbar Normal/Neutral; Eingang/Ausgang (Bewegung, Verzögerung, Dauer, Richtung) | vorhanden |  |
| A-32 | Ausgang: Bewegung | Inspektor: sichtbar Normal/Neutral; Eingang/Ausgang (Bewegung, Verzögerung, Dauer, Richtung) | vorhanden |  |
| A-33 | Ausgang: Verzögerung | Inspektor: sichtbar Normal/Neutral; Eingang/Ausgang (Bewegung, Verzögerung, Dauer, Richtung) | vorhanden |  |
| A-34 | Ausgang: Dauer | Inspektor: sichtbar Normal/Neutral; Eingang/Ausgang (Bewegung, Verzögerung, Dauer, Richtung) | vorhanden |  |
| A-35 | Ausgang: Richtung | Inspektor: sichtbar Normal/Neutral; Eingang/Ausgang (Bewegung, Verzögerung, Dauer, Richtung) | vorhanden |  |
| A-36 | Alert-Text-Block: Haupttext-Feld (textarea, Label "Text" bzw. "Ersatztext (falls die KI … | Tab „Alert“: Text, Platzhalter, Beispiel, KI-Text, KI-Prompt, Lautstärke, Sound | vorhanden |  |
| A-37 | "Haupttext anlegen" (wenn keine Haupttext-Ebene) | Tab „Alert“: Text, Platzhalter, Beispiel, KI-Text, KI-Prompt, Lautstärke, Sound | vorhanden | ✓ `editor/AlertSettings.tsx` |
| A-38 | Platzhalter-Chips (Text, TTS-Text) | Tab „Alert“: Text, Platzhalter, Beispiel, KI-Text, KI-Prompt, Lautstärke, Sound | vorhanden |  |
| A-39 | Beispiel-Vorschau (Text) | Tab „Alert“: Text, Platzhalter, Beispiel, KI-Text, KI-Prompt, Lautstärke, Sound | vorhanden |  |
| A-40 | Hinweis unter Text | Tab „Alert“: Text, Platzhalter, Beispiel, KI-Text, KI-Prompt, Lautstärke, Sound | vorhanden |  |
| A-41 | KI-Text (Checkbox "KI-Text") | Tab „Alert“: Text, Platzhalter, Beispiel, KI-Text, KI-Prompt, Lautstärke, Sound | vorhanden | ✓ `sections/ConnectionSection.tsx` |
| A-42 | KI-Prompt (textarea "KI-Prompt") | Tab „Alert“: Text, Platzhalter, Beispiel, KI-Text, KI-Prompt, Lautstärke, Sound | vorhanden | ✓ `editor/AlertSettings.tsx` |
| A-43 | Lautstärke | Tab „Alert“: Text, Platzhalter, Beispiel, KI-Text, KI-Prompt, Lautstärke, Sound | vorhanden |  |
| A-44 | Sound (Select) | Tab „Alert“: Text, Platzhalter, Beispiel, KI-Text, KI-Prompt, Lautstärke, Sound | vorhanden |  |
| A-45 | Dauer (Select, "Wie Medium" / "Feste Dauer") | Tab „Alert“ → Dauer „Wie Medium“ / „Genau“ / „Fest“, Regler; Zeitleiste „Dauer“ | vorhanden | ✓ `editor/AlertSettings.tsx` |
| A-46 | Mindestdauer ms | Tab „Alert“ → Dauer „Wie Medium“ / „Genau“ / „Fest“, Regler; Zeitleiste „Dauer“ | vorhanden |  |
| A-47 | Höchstdauer ms | Tab „Alert“ → Dauer „Wie Medium“ / „Genau“ / „Fest“, Regler; Zeitleiste „Dauer“ | vorhanden |  |
| A-48 | Bilder und GIFs zeigen (Sekunden) | Tab „Alert“: Bilderdauer, genaue Dauer, Vorlesen, Stimme, gesprochener Text | vorhanden |  |
| A-49 | Genaue Dauer ("exact") | Tab „Alert“ → Dauer „Genau“ | vorhanden | ✓ „Dauer“ → „Genau so lang wie das Medium“, daneben „Wie das Medium, mit Grenzen“ und „Feste Dauer“; bestehende Alerts ändern sich nur durch die Wahl (`AlertSettings.tsx`, `setDurationChoice`). |
| A-50 | Text vorlesen (Google) (Checkbox) | Tab „Alert“: Bilderdauer, genaue Dauer, Vorlesen, Stimme, gesprochener Text | vorhanden |  |
| A-51 | Hinweis Stimme spricht über Videoton | Tab „Alert“: Bilderdauer, genaue Dauer, Vorlesen, Stimme, gesprochener Text | vorhanden |  |
| A-52 | Stimme (Select) | Tab „Alert“: Bilderdauer, genaue Dauer, Vorlesen, Stimme, gesprochener Text | vorhanden |  |
| A-53 | Zuschauertext vorlesen (Checkbox) | Tab „Alert“: Bilderdauer, genaue Dauer, Vorlesen, Stimme, gesprochener Text | vorhanden |  |
| A-54 | Gesprochener Text (optional, textarea) | Tab „Alert“: Bilderdauer, genaue Dauer, Vorlesen, Stimme, gesprochener Text | vorhanden |  |
| A-55 | Hinweistext "KI-Text und Regel-Text haben Vorrang." | Tab „Alert“: Bilderdauer, genaue Dauer, Vorlesen, Stimme, gesprochener Text | vorhanden | ✓ `editor/AlertSettings.tsx` |
| A-56 | Komposition-Statuszeile | Statuszeile im Inspektor | vereinfacht |  |
| A-57 | Abschnitt "Alert-Einstellungen" (aufklappbar) | Tab „Alert“; Abspielen in der Zeitleiste | vorhanden |  |
| A-58 | Abspielen / Stoppen (Timeline) | Tab „Alert“; Abspielen in der Zeitleiste | vorhanden |  |
| A-59 | Ton (Icon-Toggle, "Ton einschalten/ausschalten") | Ton-Knopf in der Zeitleiste | vereinfacht |  |
| A-60 | Schleife (Checkbox) | Zeitleiste „Wiederholen“ | vorhanden |  |
| A-61 | Zeitleisten-Balken: Verzögerung und Dauer ziehen | Zeitleisten-Balken ziehen | vorhanden |  |
| A-62 | Abspielkopf | Abspielkopf (Regler), Umschalt mit Pfeiltasten: zehnfache Schritte | vorhanden |  |
| A-63 | Sprachausgabe-Zeile (nur Anzeige) | Sprachzeile und Zeitanzeige | vorhanden |  |
| A-64 | Zeitanzeige (Readout) | Sprachzeile und Zeitanzeige | vorhanden |  |
| A-65 | Duplizieren (Kachel) | Galerie Mehrfachwahl / Editor „Duplizieren“ | vorhanden |  |
| A-66 | Löschen (Kachel) | Galerie Mehrfachwahl / Editor: Löschen mit Regelhinweis, zurückholbar | vorhanden |  |
| A-67 | + Alert (Neuanlage) | „Neuer Alert“ → Vorlagenwahl; Klick auf Kachel | vorhanden |  |
| A-68 | Alert öffnen (Kachel, Doppelklick in Szene) | „Neuer Alert“ → Vorlagenwahl; Klick auf Kachel | vorhanden |  |
| A-69 | Verwendet von (Kachel, Anzeige) | Editor → Tab „Alert“ (Verwendet in) | vorhanden |  |
| A-70 | Speichern: Namenspflicht und Länge | Fehlermeldungen in der Statuszeile | vorhanden |  |
| A-71 | Speichern: Geometrie | Fehlermeldungen in der Statuszeile | vorhanden |  |
| A-72 | Speichern: Medien | Fehlermeldungen in der Statuszeile | vorhanden |  |
| A-73 | Speichern: Ebenen-IDs | Feste Ebenen-IDs | vorhanden |  |
| A-74 | Speichern: Sound | Fehlermeldungen in der Statuszeile | vorhanden |  |
| A-75 | Speichern: Haupttext | Fehlermeldungen in der Statuszeile | vorhanden |  |
| A-76 | Speichern: Schema-Prüfung | Teilprüfung in der Statuszeile | vereinfacht |  |
| A-77 | Speichern: Erfolg / Konflikt | Kopf „Speichern“, Konfliktdialog | vereinfacht |  |
| A-78 | Verwerfen / Schließen | Kopf „Verwerfen“ | vereinfacht |  |
| A-79 | Neu laden (Alert, Konflikt) | „Neu laden“ im Konfliktfall | vorhanden |  |
| A-80 | Typ: Video | Ebene „Bild und Video“: Ton des Videos, Wiederholen | vorhanden |  |
| A-81 | Ton aktivieren (Video) | Ebene „Bild und Video“: Ton des Videos, Wiederholen | vorhanden |  |
| A-82 | Video wiederholen | Ebene „Bild und Video“: Ton des Videos, Wiederholen | vorhanden |  |
| A-83 | Typ: Bild | Jede Bild-/Video-Ebene hat ihr Medium, eine Ebene dazu eine Liste | vorhanden |  |
| A-84 | Medienliste (Video/Bild): Checkliste "Medien" | „Medien wählen“ je Ebene (bis 100, Suche, Sortierung) | vorhanden | ✓ Sortierung „Videos zuerst“, „Neueste zuerst“, „Name“, „Gewählte zuerst“; Ankreuzen sortiert nicht um (`MediaChecklist.tsx`). |
| A-85 | Typ wechselt mit Medium | Ebene „Bild und Video“: folgt dem gewählten Medium | vorhanden |  |
| A-86 | Medium in Vorschau (Play-Knopf je Medium) | Dialog „Medien wählen“ → Knopf je Medium; Blätterpfeile in der Leinwand | vereinfacht |  |
| A-87 | Zuschneiden (Schere, nur Video) | Schere (Zuschneiden), Längenhinweise, Grenzen, Pflichtmeldung | vorhanden |  |
| A-88 | Hinweis "wird nach 30 s abgeschnitten" | Schere (Zuschneiden), Längenhinweise, Grenzen, Pflichtmeldung | vorhanden |  |
| A-89 | Hinweis "Länge unbekannt, läuft <s> s" | Schere (Zuschneiden), Längenhinweise, Grenzen, Pflichtmeldung | vorhanden |  |
| A-90 | Liste voll | Schere (Zuschneiden), Längenhinweise, Grenzen, Pflichtmeldung | vorhanden |  |
| A-91 | Pflicht | Schere (Zuschneiden), Längenhinweise, Grenzen, Pflichtmeldung | vorhanden |  |
| A-92 | Andere Liste vorhanden | Meldung im Dialog „Medien wählen“ | vorhanden |  |
| A-93 | Hinweis Auswahl | Hinweis im Medienbereich | vorhanden |  |
| A-94 | Medium fehlt / kein Bild oder Video | „Medium fehlt“ / „Ersetzen“ | vorhanden | ✓ `ReplaceMediaFile.tsx`. Fehlt nur die Datei: „Datei fehlt“ und „Ersetzen“ in der Medienliste und im Mediendetail. Ist das Medium gelöscht oder unpassend: nennen und abwählen. |
| A-95 | Upload-Link | „Hochladen“-Link; Textebene mit Textfeld | vorhanden |  |
| A-96 | Typ: Text | „Hochladen“-Link; Textebene mit Textfeld | vorhanden |  |
| A-97 | Text (Feld) | „Hochladen“-Link; Textebene mit Textfeld | vorhanden |  |
| A-98 | Haupttext (Checkbox "Haupttext") | Schalter „Haupttext“ | vorhanden | ✓ `editor/Inspector.tsx` |
| A-99 | Schrift (Select) | Inspektor Text: Schrift, Stärke, Größe, Farbe, Kontur, Schatten | vorhanden |  |
| A-100 | Schriftstärke | Inspektor Text: Schrift, Stärke, Größe, Farbe, Kontur, Schatten | vorhanden |  |
| A-101 | Schriftgröße (% der Höhe) | Inspektor Text: Schrift, Stärke, Größe, Farbe, Kontur, Schatten | vorhanden |  |
| A-102 | Schriftfarbe | Inspektor Text: Schrift, Stärke, Größe, Farbe, Kontur, Schatten | vorhanden |  |
| A-103 | Kontur aktivieren | Inspektor Text: Schrift, Stärke, Größe, Farbe, Kontur, Schatten | vorhanden |  |
| A-104 | Konturfarbe / Konturstärke (% Höhe) | Inspektor Text: Schrift, Stärke, Größe, Farbe, Kontur, Schatten | vorhanden |  |
| A-105 | Schatten aktivieren | Inspektor Text: Schrift, Stärke, Größe, Farbe, Kontur, Schatten | vorhanden |  |
| A-106 | Schattenfarbe / Unschärfe (% Höhe) / Versatz X (% Breite) / Versatz Y (% Höhe) | Inspektor Text: Schattenfarbe, Unschärfe, Versatz X/Y | vorhanden |  |
| A-107 | Ausrichtung | Inspektor Text: Ausrichtung, Vertikal, Zeilen | vorhanden |  |
| A-108 | Vertikal | Inspektor Text: Ausrichtung, Vertikal, Zeilen | vorhanden |  |
| A-109 | Maximale Zeilen | Inspektor Text: Ausrichtung, Vertikal, Zeilen | vorhanden |  |
| A-110 | Hinterlegung aktivieren | Farbfeld „Flächenfarbe“ (keine/Farbe) | vorhanden |  |
| A-111 | Flächenfarbe / Eckenradius (% Höhe) / Innenabstand (% Höhe) | Inspektor: Fläche, Form, Füllung, Verlauf, Rand, Leuchten, Avatar, Sprechanzeige, Effekte | vorhanden |  |
| A-112 | Typ: Form | Inspektor: Fläche, Form, Füllung, Verlauf, Rand, Leuchten, Avatar, Sprechanzeige, Effekte | vorhanden |  |
| A-113 | Form (Select) | Inspektor: Fläche, Form, Füllung, Verlauf, Rand, Leuchten, Avatar, Sprechanzeige, Effekte | vorhanden |  |
| A-114 | Eckenradius (% kleinere Seite) | Inspektor: Fläche, Form, Füllung, Verlauf, Rand, Leuchten, Avatar, Sprechanzeige, Effekte | vorhanden |  |
| A-115 | Füllung (Select) | Inspektor: Fläche, Form, Füllung, Verlauf, Rand, Leuchten, Avatar, Sprechanzeige, Effekte | vorhanden |  |
| A-116 | Füllfarbe | Inspektor: Fläche, Form, Füllung, Verlauf, Rand, Leuchten, Avatar, Sprechanzeige, Effekte | vorhanden |  |
| A-117 | Verlauf von / Verlauf nach | Inspektor: Fläche, Form, Füllung, Verlauf, Rand, Leuchten, Avatar, Sprechanzeige, Effekte | vorhanden |  |
| A-118 | Verlaufswinkel | Inspektor: Fläche, Form, Füllung, Verlauf, Rand, Leuchten, Avatar, Sprechanzeige, Effekte | vorhanden |  |
| A-119 | Rand anzeigen | Inspektor: Fläche, Form, Füllung, Verlauf, Rand, Leuchten, Avatar, Sprechanzeige, Effekte | vorhanden |  |
| A-120 | Randfarbe / Randbreite (% Leinwandhöhe) | Inspektor: Fläche, Form, Füllung, Verlauf, Rand, Leuchten, Avatar, Sprechanzeige, Effekte | vorhanden |  |
| A-121 | Äußeres Leuchten (Checkbox) | Inspektor: Fläche, Form, Füllung, Verlauf, Rand, Leuchten, Avatar, Sprechanzeige, Effekte | vorhanden |  |
| A-122 | Leuchtfarbe / Unschärfe (% Leinwandhöhe) / Ausbreitung (% Leinwandhöhe) | Inspektor: Fläche, Form, Füllung, Verlauf, Rand, Leuchten, Avatar, Sprechanzeige, Effekte | vorhanden |  |
| A-123 | Typ: Avatar | Inspektor: Fläche, Form, Füllung, Verlauf, Rand, Leuchten, Avatar, Sprechanzeige, Effekte | vorhanden |  |
| A-124 | Form (Avatar) | Inspektor: Fläche, Form, Füllung, Verlauf, Rand, Leuchten, Avatar, Sprechanzeige, Effekte | vorhanden |  |
| A-125 | Ring anzeigen | Inspektor: Fläche, Form, Füllung, Verlauf, Rand, Leuchten, Avatar, Sprechanzeige, Effekte | vorhanden |  |
| A-126 | Ringfarbe / Ringbreite (% Leinwandhöhe) | Inspektor: Fläche, Form, Füllung, Verlauf, Rand, Leuchten, Avatar, Sprechanzeige, Effekte | vorhanden |  |
| A-127 | Avatar nicht in Neutral | Inspektor: Fläche, Form, Füllung, Verlauf, Rand, Leuchten, Avatar, Sprechanzeige, Effekte | vorhanden |  |
| A-128 | Typ: Sprechanzeige | Inspektor: Fläche, Form, Füllung, Verlauf, Rand, Leuchten, Avatar, Sprechanzeige, Effekte | vorhanden |  |
| A-129 | Stil (Select) | Inspektor: Fläche, Form, Füllung, Verlauf, Rand, Leuchten, Avatar, Sprechanzeige, Effekte | vorhanden |  |
| A-130 | Farbe (Sprechanzeige) | Inspektor: Fläche, Form, Füllung, Verlauf, Rand, Leuchten, Avatar, Sprechanzeige, Effekte | vorhanden |  |
| A-131 | Effekt (Select "Effekt") | Inspektor: Fläche, Form, Füllung, Verlauf, Rand, Leuchten, Avatar, Sprechanzeige, Effekte | vorhanden | ✓ `editor/LayerList.tsx` |
| A-132 | Glanz · Lichtfarbe | Inspektor: Fläche, Form, Füllung, Verlauf, Rand, Leuchten, Avatar, Sprechanzeige, Effekte | vorhanden |  |
| A-133 | Glanz · Tempo | Inspektor: Fläche, Form, Füllung, Verlauf, Rand, Leuchten, Avatar, Sprechanzeige, Effekte | vorhanden |  |
| A-134 | Glanz · Richtung ("Richtung") | Inspektor: Fläche, Form, Füllung, Verlauf, Rand, Leuchten, Avatar, Sprechanzeige, Effekte | vorhanden | ✓ `editor/Inspector.tsx` |
| A-135 | Buchstaben einblenden · Dauer | Inspektor: Fläche, Form, Füllung, Verlauf, Rand, Leuchten, Avatar, Sprechanzeige, Effekte | vorhanden |  |
| A-136 | Buchstaben einblenden · Reihenfolge | „Mehr: Effekt einstellen“ mit Werten, Grenzen, Fehlermeldungen | vorhanden |  |
| A-137 | Entschlüsseln · Dauer | „Mehr: Effekt einstellen“ mit Werten, Grenzen, Fehlermeldungen | vorhanden |  |
| A-138 | Entschlüsseln · Reihenfolge | „Mehr: Effekt einstellen“ mit Werten, Grenzen, Fehlermeldungen | vorhanden |  |
| A-139 | Welle · Wellenhöhe | „Mehr: Effekt einstellen“ mit Werten, Grenzen, Fehlermeldungen | vorhanden |  |
| A-140 | Welle · Tempo | „Mehr: Effekt einstellen“ mit Werten, Grenzen, Fehlermeldungen | vorhanden |  |
| A-141 | Welle · Reihenfolge | „Mehr: Effekt einstellen“ mit Werten, Grenzen, Fehlermeldungen | vorhanden |  |
| A-142 | Polarlicht · Farbe A | „Mehr: Effekt einstellen“ mit Werten, Grenzen, Fehlermeldungen | vorhanden |  |
| A-143 | Polarlicht · Farbe B | „Mehr: Effekt einstellen“ mit Werten, Grenzen, Fehlermeldungen | vorhanden |  |
| A-144 | Polarlicht · Tempo | „Mehr: Effekt einstellen“ mit Werten, Grenzen, Fehlermeldungen | vorhanden |  |
| A-145 | Polarlicht · Richtung | „Mehr: Effekt einstellen“ mit Werten, Grenzen, Fehlermeldungen | vorhanden |  |
| A-146 | Partikel · Partikelfarbe | „Mehr: Effekt einstellen“ mit Werten, Grenzen, Fehlermeldungen | vorhanden |  |
| A-147 | Partikel · Anzahl | „Mehr: Effekt einstellen“ mit Werten, Grenzen, Fehlermeldungen | vorhanden |  |
| A-148 | Partikel · Tempo | „Mehr: Effekt einstellen“ mit Werten, Grenzen, Fehlermeldungen | vorhanden |  |
| A-149 | Partikel · Richtung | „Mehr: Effekt einstellen“ mit Werten, Grenzen, Fehlermeldungen | vorhanden |  |
| A-150 | Effekt-Fehlermeldungen | „Mehr: Effekt einstellen“ mit Werten, Grenzen, Fehlermeldungen | vorhanden |  |
| A-151 | Effekt-Grenzen Schema | Grenzen je Feld | vereinfacht |  |
| A-152 | Surface-Skalierung (nicht einstellbar) | Systemgrenzen, nicht einstellbar | bewusst nicht: Grenze oder Recht |  |
| A-153 | Systemgrenzen Effekte | Systemgrenzen, nicht einstellbar | bewusst nicht: Grenze oder Recht |  |
| A-154 | Animation Ein/Aus, Verzögerung und Dauer in Zeitleiste | Zeitleiste; „Bausteine“ (Textstile, Rahmen, Ringe, Sprechanzeigen, Animationen, Effekte); Beispiele | vorhanden |  |
| A-155 | Gruppe Textstile: Titel · Schatten, Name · Akzent, Betrag · Mono, Nachricht · Fläche | Zeitleiste; „Bausteine“ (Textstile, Rahmen, Ringe, Sprechanzeigen, Animationen, Effekte); Beispiele | vorhanden |  |
| A-156 | Gruppe Formrahmen: Panel dunkel, Rahmen Akzent · doppelt, Rahmen Kante, Unterkante · … | Zeitleiste; „Bausteine“ (Textstile, Rahmen, Ringe, Sprechanzeigen, Animationen, Effekte); Beispiele | vorhanden |  |
| A-157 | Gruppe Avatar-Ringe: Kreis · Akzent, Quadrat · Hell, Kreis · Dunkel | Zeitleiste; „Bausteine“ (Textstile, Rahmen, Ringe, Sprechanzeigen, Animationen, Effekte); Beispiele | vorhanden |  |
| A-158 | Gruppe Sprechanzeigen: Balken, Punkt · Puls, Ring | Zeitleiste; „Bausteine“ (Textstile, Rahmen, Ringe, Sprechanzeigen, Animationen, Effekte); Beispiele | vorhanden |  |
| A-159 | Gruppe Animationen: Einblenden · 300 ms, Hochgleiten · 400 ms, Aufploppen · 400 ms | Zeitleiste; „Bausteine“ (Textstile, Rahmen, Ringe, Sprechanzeigen, Animationen, Effekte); Beispiele | vorhanden |  |
| A-160 | Gruppe Texteffekte: Titelglanz, Buchstabenfolge, Terminal, Welle | Zeitleiste; „Bausteine“ (Textstile, Rahmen, Ringe, Sprechanzeigen, Animationen, Effekte); Beispiele | vorhanden |  |
| A-161 | Gruppe Flächeneffekte: Polarlicht, Sternenstaub | Zeitleiste; „Bausteine“ (Textstile, Rahmen, Ringe, Sprechanzeigen, Animationen, Effekte); Beispiele | vorhanden |  |
| A-162 | Einfügen (Bausteine) | Zeitleiste; „Bausteine“ (Textstile, Rahmen, Ringe, Sprechanzeigen, Animationen, Effekte); Beispiele | vorhanden |  |
| A-163 | Beispiel · Raid | Zeitleiste; „Bausteine“ (Textstile, Rahmen, Ringe, Sprechanzeigen, Animationen, Effekte); Beispiele | vorhanden |  |
| A-164 | Beispiel · Sub | Zeitleiste; „Bausteine“ (Textstile, Rahmen, Ringe, Sprechanzeigen, Animationen, Effekte); Beispiele | vorhanden |  |
| A-165 | Standard-Dokumente (Server) | Standard-Dokumente des Servers | bewusst nicht: intern |  |
| A-166 | Canvas-Hinweis Video/Bild | „Hilfe zur Leinwand“; ziehen, 8 Griffe, Seitenverhältnis, Alt | vorhanden |  |
| A-167 | Canvas-Hinweis übrige Typen | „Hilfe zur Leinwand“; ziehen, 8 Griffe, Seitenverhältnis, Alt | vorhanden |  |
| A-168 | Ziehen (Canvas) | „Hilfe zur Leinwand“; ziehen, 8 Griffe, Seitenverhältnis, Alt | vorhanden |  |
| A-169 | Seitenverhältnis Video/Bild | „Hilfe zur Leinwand“; ziehen, 8 Griffe, Seitenverhältnis, Alt | vorhanden |  |
| A-170 | Seitenverhältnis übrige Typen | „Hilfe zur Leinwand“; ziehen, 8 Griffe, Seitenverhältnis, Alt | vorhanden |  |
| A-171 | Alt beim Ziehen | „Hilfe zur Leinwand“; ziehen, 8 Griffe, Seitenverhältnis, Alt | vorhanden |  |
| A-172 | Einrasten (Snapping) | Einrasten mit Hilfslinien | vereinfacht |  |
| A-173 | Ebene per Pfeiltaste verschieben | Pfeiltasten 0,5/5 % | vorhanden |  |
| A-174 | Begrenzung Geometrie beim Ziehen | Grenzen beim Ziehen, Auswahllabel, Zoom, Konflikt, Undo/Redo | vorhanden |  |
| A-175 | Auswahl-Label auf Canvas | Grenzen beim Ziehen, Auswahllabel, Zoom, Konflikt, Undo/Redo | vorhanden |  |
| A-176 | Zoom-Anzeige | Grenzen beim Ziehen, Auswahllabel, Zoom, Konflikt, Undo/Redo | vorhanden |  |
| A-177 | Schiebe-Einblenden Tooltip Ebene | Grenzen beim Ziehen, Auswahllabel, Zoom, Konflikt, Undo/Redo | vorhanden |  |
| A-178 | Ungespeichert-Hinweis | Grenzen beim Ziehen, Auswahllabel, Zoom, Konflikt, Undo/Redo | vorhanden |  |
| A-179 | Entwurf-Konflikt | Grenzen beim Ziehen, Auswahllabel, Zoom, Konflikt, Undo/Redo | vorhanden |  |
| A-180 | Undo/Redo-Schaltflächen | Grenzen beim Ziehen, Auswahllabel, Zoom, Konflikt, Undo/Redo | vorhanden |  |
| A-181 | Editor-Vorschau-Ton | Ton-Knopf in der Zeitleiste | vereinfacht |  |
| A-182 | Editor-Vorschau Schleife | Zeitleiste „Wiederholen“ | vorhanden |  |
| A-183 | Test senden mit dem gerade gezeigten Medium (force_media_id) | Editor → „Testen“ mit dem gezeigten Medium (nur aus der gespeicherten Liste) | vorhanden |  |

### Szene

| ID | Heutige Funktion | Neuer Platz | Stand | Code |
|---|---|---|---|---|
| S-01 | Format (Select "Format") | Alerts → Szene: Format, Breite/Höhe, Größe kopieren, Speichern, Konflikt; Editor „Szene w × h“ | vorhanden | ✓ `sections/ConnectionSection.tsx` |
| S-02 | Breite (px, Label "Breite") | Alerts → Szene: Format, Breite/Höhe, Größe kopieren, Speichern, Konflikt; Editor „Szene w × h“ | vorhanden | ✓ `sections/ConnectionSection.tsx` |
| S-03 | Höhe (px, Label "Höhe") | Alerts → Szene: Format, Breite/Höhe, Größe kopieren, Speichern, Konflikt; Editor „Szene w × h“ | vorhanden |  |
| S-04 | OBS-Quellgröße (Anzeige "w × h") | Alerts → Szene: Format, Breite/Höhe, Größe kopieren, Speichern, Konflikt; Editor „Szene w × h“ | vorhanden |  |
| S-05 | Größe kopieren | Alerts → Szene: Format, Breite/Höhe, Größe kopieren, Speichern, Konflikt; Editor „Szene w × h“ | vorhanden |  |
| S-06 | Szenengröße speichern | Alerts → Szene: Format, Breite/Höhe, Größe kopieren, Speichern, Konflikt; Editor „Szene w × h“ | vorhanden |  |
| S-07 | Alert-Box-Konflikt | Alerts → Szene: Format, Breite/Höhe, Größe kopieren, Speichern, Konflikt; Editor „Szene w × h“ | vorhanden |  |
| S-08 | Alert-Box im Editor | Alerts → Szene: Format, Breite/Höhe, Größe kopieren, Speichern, Konflikt; Editor „Szene w × h“ | vorhanden |  |
| S-09 | Hintergrund (Select "Hintergrund") | Szene: Hintergrund der Vorschau, Bild aus Medien | vorhanden | ✓ `search/entries.ts` |
| S-10 | Bild aus Medien (Select) | Szene: Hintergrund der Vorschau, Bild aus Medien | vorhanden |  |
| S-11 | Hintergrund-Darstellung | Szene: Hintergrund der Vorschau, Bild aus Medien | vorhanden |  |
| S-12 | Hintergrund speichern | Szene: Hintergrund der Vorschau, Bild aus Medien | vorhanden |  |
| S-13 | Overlay-URL kopieren | Szene → „Overlay-URL kopieren“ | vereinfacht |  |
| S-14 | Hilfe zur Platzierung ("?") | Szene „?“-Hilfe | vorhanden |  |
| S-15 | Alle einblenden | Szene: „Alle einblenden“ | vorhanden |  |
| S-16 | Ziel in Szene ausblenden / einblenden (Auge) | Auge je Eintrag (nur Ansicht, wird nicht gespeichert) | vorhanden |  |
| S-17 | Ziehen (Verschieben) | Ziehen in der Szene | vereinfacht |  |
| S-18 | Ecken skalieren | Szene: Griffe an den vier Ecken | vorhanden |  |
| S-19 | Pfeiltasten (fokussiertes Ziel) | Pfeiltasten auf dem gewählten Ziel | vorhanden |  |
| S-20 | Alt beim Ziehen | Ziehen in der Szene: Alt schaltet Einrasten ab | vorhanden |  |
| S-21 | Alt+Klick | Alt+Klick, Doppelklick, Auswahl, „An Inhalt anpassen“ | vorhanden |  |
| S-22 | Doppelklick / Öffnen | Alt+Klick, Doppelklick, Auswahl, „An Inhalt anpassen“ | vorhanden |  |
| S-23 | Auswahl | Alt+Klick, Doppelklick, Auswahl, „An Inhalt anpassen“ | vorhanden |  |
| S-24 | An Inhalt anpassen (Szenenzeile) | Alt+Klick, Doppelklick, Auswahl, „An Inhalt anpassen“ | vorhanden |  |
| S-25 | Warnungstexte beim Beschneiden | Ein Hinweis im Dialog / „abgeschnitten“-Zeile | vereinfacht |  |
| S-26 | Alert-Platzierung X % | Szenenliste: X/Y/Breite für Alert bzw. Topfi | vorhanden |  |
| S-27 | Alert-Platzierung Y % | Szenenliste: X/Y/Breite für Alert bzw. Topfi | vorhanden |  |
| S-28 | Alert-Platzierung Breite % | Szenenliste: X/Y/Breite für Alert bzw. Topfi | vorhanden |  |
| S-29 | Topfi X % | Szenenliste: X/Y/Breite für Alert bzw. Topfi | vorhanden |  |
| S-30 | Topfi Y % | Szenenliste: X/Y/Breite für Alert bzw. Topfi | vorhanden |  |
| S-31 | Topfi Breite % | Szenenliste: X/Y/Breite für Alert bzw. Topfi | vorhanden |  |
| S-32 | Topfi "Festes Widget" | Topfi als Ziel in der Szene | vorhanden | ✓ `editor/SceneView.tsx` |
| S-33 | Topfi-Standardlage (ohne Daten) | Standardlage, Topfi-Einstellungen, Beispiel-Untertitel, Vorschaubild | vorhanden |  |
| S-34 | Topfi-Einstellungen-Link | Standardlage, Topfi-Einstellungen, Beispiel-Untertitel, Vorschaubild | vorhanden |  |
| S-35 | Topfi-Vorschau-Untertitel | Standardlage, Topfi-Einstellungen, Beispiel-Untertitel, Vorschaubild | vorhanden |  |
| S-36 | Topfi-Vorschaubild | Standardlage, Topfi-Einstellungen, Beispiel-Untertitel, Vorschaubild | vorhanden |  |
| S-37 | Topfi-Status-Text (Anzeige) | Statustext in der Szenenliste | vereinfacht |  |
| S-38 | Topfi-Status-Abfrage | – | vereinfacht |  |
| S-39 | Platzierungs-Status | Lade-/Fehlerzeile bzw. Konflikthinweis | vereinfacht |  |
| S-40 | Platzierung blockiert | Lade-/Fehlerzeile bzw. Konflikthinweis | vereinfacht |  |
| S-41 | Platzierungsfelder deaktiviert | Lade-/Fehlerzeile bzw. Konflikthinweis | vereinfacht |  |
| S-42 | Alert-Platzierung Klemme (Speichern) | Speichern der Lage | vorhanden |  |
| S-43 | Topfi-Platzierung Klemme | Topfi-Klemme, Standardrahmen, Labels, Liste „Platzierungen“ | vorhanden |  |
| S-44 | Alert-Rahmen-Standard in Szene | Topfi-Klemme, Standardrahmen, Labels, Liste „Platzierungen“ | vorhanden |  |
| S-45 | Szenen-Labels | Topfi-Klemme, Standardrahmen, Labels, Liste „Platzierungen“ | vorhanden |  |
| S-46 | Szenen-Liste "Platzierungen" | Topfi-Klemme, Standardrahmen, Labels, Liste „Platzierungen“ | vorhanden | ✓ `editor/SceneView.tsx` |
| S-47 | Entwurf-Konflikt Übersicht | Galerie: „Entwurf im Konflikt“ + „Neu laden“ | vorhanden |  |
| S-48 | Szene-Entwurf-Status (Registrierung) | Kopf-Speicherstand „Szene“ | vorhanden |  |

### Alert-Schema ohne Oberfläche

| ID | Heutige Funktion | Neuer Platz | Stand | Code |
|---|---|---|---|---|
| N-01 | v | Nur Datenschema bzw. Server-Regel; heute kein eigenes Bedienelement | bewusst nicht: intern |  |
| N-02 | tts.provider | Nur Datenschema bzw. Server-Regel; heute kein eigenes Bedienelement | bewusst nicht: intern |  |
| N-03 | duration.exact | Tab „Alert“ → Dauer „Genau“ | vorhanden | ✓ „Dauer“ → „Genau so lang wie das Medium“, daneben „Wie das Medium, mit Grenzen“ und „Feste Dauer“; bestehende Alerts ändern sich nur durch die Wahl (`AlertSettings.tsx`, `setDurationChoice`). |
| N-04 | layers[].id | Nur Datenschema bzw. Server-Regel; heute kein eigenes Bedienelement | bewusst nicht: intern |  |
| N-05 | frame.x, frame.y, frame.sw | Szene: Lage und Breite des Elements | vorhanden |  |
| N-06 | frame.w, frame.h | Editor: Format „Eigen“, Breite und Höhe | vorhanden |  |
| N-07 | Dokumentgröße | Nur Datenschema bzw. Server-Regel; heute kein eigenes Bedienelement | bewusst nicht: Grenze oder Recht |  |
| N-08 | fx bei anderen Typen | Nur Datenschema bzw. Server-Regel; heute kein eigenes Bedienelement | bewusst nicht: Grenze oder Recht |  |
| N-09 | shape.radius_pct bei anderen Formen | Nur Datenschema bzw. Server-Regel; heute kein eigenes Bedienelement | bewusst nicht: Grenze oder Recht |  |
| N-10 | shape.media_id, shape.fit | Nur Datenschema bzw. Server-Regel; heute kein eigenes Bedienelement | bewusst nicht: Grenze oder Recht |  |
| N-11 | avatar.ring null | Inspektor Avatar: „Ring anzeigen“ | vorhanden |  |
| N-12 | ai.prompt | Tab „Alert“: Feld „KI-Prompt“ | vorhanden |  |
| N-13 | tts.text | Tab „Alert“: Feld „Gesprochener Text“ | vorhanden |  |
| N-14 | duration.mode fixed | Tab „Alert“ → Dauer: „Feste Dauer“ | vorhanden |  |
| N-15 | Ebenenanzahl / Videos / Hauptext | Nur Datenschema bzw. Server-Regel; heute kein eigenes Bedienelement | bewusst nicht: Grenze oder Recht |  |
| N-16 | Animationssumme | Nur Datenschema bzw. Server-Regel; heute kein eigenes Bedienelement | bewusst nicht: Grenze oder Recht |  |
| N-17 | Medienliste | Nur Datenschema bzw. Server-Regel; heute kein eigenes Bedienelement | bewusst nicht: Grenze oder Recht |  |
| N-18 | Textfelder ohne UI-Grenze | Nur Datenschema bzw. Server-Regel; heute kein eigenes Bedienelement | bewusst nicht: Grenze oder Recht |  |
| N-19 | Editor-only Zustände (nicht im Schema) | Auge/Schloss je Ebene und Szenenziel; erzeugen keine ungespeicherte Änderung | vorhanden |  |

### Rahmen und Kopf

| ID | Heutige Funktion | Neuer Platz | Stand | Code |
|---|---|---|---|---|
| H-01 | Navigation (Einstellungsbereiche, role=tablist, aria-label „Einstellungsbereiche“) | Linke Leiste: Live, Regeln, Alerts, Material, Kanal; Änderungen und Kanäle im Kopf | vereinfacht | ✓ `shell/Rail.tsx` |
| H-02 | Bereichs-Reiter | Pfeiltasten in der Leiste | vereinfacht |  |
| H-03 | Bereichs-Wechsel mit ungespeicherten Änderungen im Alert-Editor oder in der Szene | Rückfrage beim Ortswechsel mit offenen Änderungen | vorhanden |  |
| H-04 | Schutz beim Schließen/Neuladen der Seite | Browser-Rückfrage beim Schließen oder Neuladen mit Entwürfen | vorhanden |  |
| H-05 | Kopfzeile „Alertwerk“ | Kopf: Name, Kanal, Fremdkanal-Hinweis, Titel, Overlay-Status mit Popover (URL kopieren, Hinweise, Link) | vorhanden | ✓ `sections/ConnectionSection.tsx` |
| H-06 | Kanalname im Kopf | Kopf: Name, Kanal, Fremdkanal-Hinweis, Titel, Overlay-Status mit Popover (URL kopieren, Hinweise, Link) | vorhanden |  |
| H-07 | Eigenkennzeichnung „Dein Kanal“ | Kopf: Name, Kanal, Fremdkanal-Hinweis, Titel, Overlay-Status mit Popover (URL kopieren, Hinweise, Link) | vorhanden | ✓ `shell/ChannelMenu.tsx` |
| H-08 | „Fremder Kanal · du bist {Rolle}“ | Kopf: Name, Kanal, Fremdkanal-Hinweis, Titel, Overlay-Status mit Popover (URL kopieren, Hinweise, Link) | vorhanden |  |
| H-09 | Link „Zu deinem Kanal“ / kurz „Zurück“ (aria „Zurück zu deinem Kanal“) | Kopf: Name, Kanal, Fremdkanal-Hinweis, Titel, Overlay-Status mit Popover (URL kopieren, Hinweise, Link) | vorhanden | ✓ `shell/ChannelHeader.tsx` |
| H-10 | Browser-Titel bei fremdem Kanal | Kopf: Name, Kanal, Fremdkanal-Hinweis, Titel, Overlay-Status mit Popover (URL kopieren, Hinweise, Link) | vorhanden |  |
| H-11 | Kopf-Chip Overlay (Zustand „Verbindung wird geprüft“) | Kopf: Name, Kanal, Fremdkanal-Hinweis, Titel, Overlay-Status mit Popover (URL kopieren, Hinweise, Link) | vorhanden | ✓ `sections/TopfiSection.tsx` |
| H-12 | Kopf-Chip „Overlay verbunden · N“ | Kopf: Name, Kanal, Fremdkanal-Hinweis, Titel, Overlay-Status mit Popover (URL kopieren, Hinweise, Link) | vorhanden |  |
| H-13 | Kopf-Chip „Overlay getrennt“ | Kopf: Name, Kanal, Fremdkanal-Hinweis, Titel, Overlay-Status mit Popover (URL kopieren, Hinweise, Link) | vorhanden | ✓ `shell/OverlayStatus.tsx` |
| H-14 | Kopf-Chip „Overlay veraltet“ | Kopf: Name, Kanal, Fremdkanal-Hinweis, Titel, Overlay-Status mit Popover (URL kopieren, Hinweise, Link) | vorhanden | ✓ `sections/ConnectionSection.tsx` |
| H-15 | Kopf-Chip „Overlay-Status nicht verfügbar“ | Kopf: Name, Kanal, Fremdkanal-Hinweis, Titel, Overlay-Status mit Popover (URL kopieren, Hinweise, Link) | vorhanden | ✓ `shell/OverlayStatus.tsx` |
| H-16 | Kopf-Chip „Live seit HH:MM“ | Kopf: Name, Kanal, Fremdkanal-Hinweis, Titel, Overlay-Status mit Popover (URL kopieren, Hinweise, Link) | vorhanden |  |
| H-17 | Overlay-Popover: Button „Overlay-URL kopieren“ | Kopf: Name, Kanal, Fremdkanal-Hinweis, Titel, Overlay-Status mit Popover (URL kopieren, Hinweise, Link) | vorhanden | ✓ `shell/OverlayStatus.tsx` |
| H-18 | Overlay-Popover: Fehler „Die Overlay-URL konnte nicht geladen werden.“ + „Erneut … | Kopf: Name, Kanal, Fremdkanal-Hinweis, Titel, Overlay-Status mit Popover (URL kopieren, Hinweise, Link) | vorhanden | ✓ `shell/OverlayStatus.tsx` |
| H-19 | Overlay-Popover (eingeladener Kanal): „Overlay-URL kopieren“ wie bei aktiven Kanälen (#241) | Kopf: Name, Kanal, Fremdkanal-Hinweis, Titel, Overlay-Status mit Popover (URL kopieren, Hinweise, Link) | vorhanden | ✓ `shell/OverlayStatus.tsx` |
| H-20 | Overlay-Popover: Größenhinweis | Kopf: Name, Kanal, Fremdkanal-Hinweis, Titel, Overlay-Status mit Popover (URL kopieren, Hinweise, Link) | vorhanden |  |
| H-21 | Overlay-Popover: Hinweis veraltet | Kopf: Name, Kanal, Fremdkanal-Hinweis, Titel, Overlay-Status mit Popover (URL kopieren, Hinweise, Link) | vorhanden |  |
| H-22 | Overlay-Popover: Link „Verbindung und Status“ | Kopf: Name, Kanal, Fremdkanal-Hinweis, Titel, Overlay-Status mit Popover (URL kopieren, Hinweise, Link) | vorhanden | ✓ `sections/ConnectionSection.tsx` |
| H-23 | Popover schließen | Popover: Escape, Klick außen | vereinfacht |  |
| H-24 | Button „Abmelden“ | Kanalmenü → „Abmelden“ | vorhanden | ✓ `shell/ChannelMenu.tsx` |
| H-25 | Link „Kanäle“ im Kopf | Kanalmenü „Alle Kanäle“; Einladungsbanner | vorhanden | ✓ `sections/channel-errors.ts` |
| H-26 | Hinweisbanner (eingeladener Kanal) | Kanalmenü „Alle Kanäle“; Einladungsbanner | vorhanden |  |
| H-27 | Savebar: Statustext | Kopf-Speicherstand, Verwerfen/Speichern (ausgeblendet ohne Änderung), Toasts, Konflikt | vorhanden |  |
| H-28 | Savebar-Button „Verwerfen“ | Kopf-Speicherstand, Verwerfen/Speichern (ausgeblendet ohne Änderung), Toasts, Konflikt | vorhanden | ✓ `sections/VoiceSection.tsx` |
| H-29 | Savebar-Button „Speichern“ | Kopf-Speicherstand, Verwerfen/Speichern (ausgeblendet ohne Änderung), Toasts, Konflikt | vorhanden | ✓ `sections/VideoTrimDialog.tsx` |
| H-30 | Savebar in der Szene | Kopf-Speicherstand, Verwerfen/Speichern (ausgeblendet ohne Änderung), Toasts, Konflikt | vorhanden |  |
| H-31 | Savebar in Medien und Event-Log | Kopf-Speicherstand, Verwerfen/Speichern (ausgeblendet ohne Änderung), Toasts, Konflikt | vorhanden |  |
| H-32 | Toast (Hinweis, 4 Sekunden) | Kopf-Speicherstand, Verwerfen/Speichern (ausgeblendet ohne Änderung), Toasts, Konflikt | vorhanden |  |
| H-33 | Dauerhafter Toast (sticky) | Kopf-Speicherstand, Verwerfen/Speichern (ausgeblendet ohne Änderung), Toasts, Konflikt | vorhanden |  |
| H-34 | Konflikt-Toast „Konflikt: {Ressource} wurde zwischenzeitlich geändert.“ mit Button „Neu … | Kopf-Speicherstand, Verwerfen/Speichern (ausgeblendet ohne Änderung), Toasts, Konflikt | vorhanden |  |
| H-35 | Allgemeiner Schreibfehler | Toast Schreibfehler (Zustände-Vorschau) | vorhanden |  |
| H-36 | Fehlertexte (displayError) | Liste der Fehlertexte | vorhanden |  |
| H-37 | Seitenbereich-Ladeanzeige | Skelett, Ladefehler, Anmeldekarte, „Kanal nicht gefunden“ | vorhanden |  |
| H-38 | Ladefehler Kanalliste (Einstellungsseite) | Skelett, Ladefehler, Anmeldekarte, „Kanal nicht gefunden“ | vorhanden |  |
| H-39 | Anmeldung nötig (401) | Skelett, Ladefehler, Anmeldekarte, „Kanal nicht gefunden“ | vorhanden |  |
| H-40 | Kanal nicht verfügbar | Skelett, Ladefehler, Anmeldekarte, „Kanal nicht gefunden“ | vorhanden |  |
| H-41 | Route /settings/{ID} | Route-Prüfung (SW.NOT_IN_DRAFT) | bewusst nicht: Grenze oder Recht |  |
| H-42 | EventSub-Rückmeldung nach Autorisierung (Toast) | Toasts nach Autorisierung, Überschriften, Escape | vorhanden |  |
| H-43 | Bereichs-Abschnittsüberschriften bei Panels ohne eigene Überschrift | Toasts nach Autorisierung, Überschriften, Escape | vorhanden |  |
| H-44 | Tastatur: Escape im Overlay-Popover | Toasts nach Autorisierung, Überschriften, Escape | vorhanden |  |
| H-45 | Scroll-Fade der Bereichsleiste | Leiste statt Reiterstreifen | vereinfacht |  |
| H-46 | Titel-Zuordnung Nutzung des Bereichs-Attributs | Bereichs-Attribut am body | vorhanden |  |

### Kanalübersicht

| ID | Heutige Funktion | Neuer Platz | Stand | Code |
|---|---|---|---|---|
| K-01 | Überschrift „Deine Kanäle“ / Intro „Wähle einen Kanal, um die Alertwerk-Einstellungen zu … | Kanäle: Überschrift und Intro | vereinfacht | ✗ Bewusst vereinfacht: nur die Überschrift. Gestaltungsregel „keine erklärenden Absätze“ (`ChannelsPage.tsx`). |
| K-02 | Kopfzeile „Alertwerk“ / „Kanalauswahl“ | Kanäle: Kopf der Anwendung | vereinfacht |  |
| K-03 | Kanal-Karte: Name, „@{Login}“, Rollen-Chip (Besitzer / Manager / Super-Admin), Status-Chip | Kanalkarten, Knöpfe, Hinweise, Leer-/Lade-/Fehlerzustand | vorhanden |  |
| K-04 | Button „Einstellungen öffnen“ | Kanalkarten, Knöpfe, Hinweise, Leer-/Lade-/Fehlerzustand | vorhanden | ✓ `channels/ChannelsPage.tsx` |
| K-05 | Button „Autorisieren“ | Kanalkarten, Knöpfe, Hinweise, Leer-/Lade-/Fehlerzustand | vorhanden | ✓ `channels/ChannelsPage.tsx` |
| K-06 | Hinweis „Vorbereiten möglich; Twitch-Funktionen erst nach Autorisierung.“ | Kanalkarten, Knöpfe, Hinweise, Leer-/Lade-/Fehlerzustand | vorhanden |  |
| K-07 | Hinweis „Der Besitzer muss diesen Kanal bei Twitch autorisieren.“ | Kanalkarten, Knöpfe, Hinweise, Leer-/Lade-/Fehlerzustand | vorhanden | ✓ `channels/ChannelsPage.tsx` |
| K-08 | Hinweis „Dieser Kanal ist gesperrt.“ | Kanalkarten, Knöpfe, Hinweise, Leer-/Lade-/Fehlerzustand | vorhanden | ✓ `channels/ChannelsPage.tsx` |
| K-09 | Leerzustand „Noch keine Kanäle“ / „Für dein Twitch-Konto sind noch keine Kanäle … | Kanalkarten, Knöpfe, Hinweise, Leer-/Lade-/Fehlerzustand | vorhanden | ✓ `channels/ChannelsPage.tsx` |
| K-10 | Ladezustand (aria „Kanäle werden geladen“) | Kanalkarten, Knöpfe, Hinweise, Leer-/Lade-/Fehlerzustand | vorhanden | ✓ `channels/ChannelsPage.tsx` |
| K-11 | Fehlerzustand „Kanäle konnten nicht geladen werden“ + „Erneut laden“ | Kanalkarten, Knöpfe, Hinweise, Leer-/Lade-/Fehlerzustand | vorhanden | ✓ `shell/SettingsPage.tsx` |
| K-12 | Abmelden-Button | Kanalmenü → „Abmelden“ | vorhanden |  |
| K-13 | Formular „Kanal hinzufügen“ (nur Super-Admin, Flag super_admin) | „Kanal hinzufügen“ (Super-Admin), Link kopieren | vorhanden | ✓ `channels/ChannelsPage.tsx` |
| K-14 | Ergebnis Kanal anlegen: Link | „Kanal hinzufügen“ (Super-Admin), Link kopieren | vorhanden |  |
| K-15 | Fehlertexte Kanal anlegen | Fehlertexte beim Anlegen | vorhanden |  |
| K-16 | Anlage-Grenzen (Server) | Server (SW.NOT_IN_DRAFT) | bewusst nicht: Grenze oder Recht |  |
| K-17 | Nach Anmeldung (Weiterleitung) | Server (SW.NOT_IN_DRAFT) | bewusst nicht: intern |  |
| K-18 | Kanal-Name in der Liste | Profilbild, sonst Kürzel-Kreis mit Name | vorhanden |  |

### Medien

| ID | Heutige Funktion | Neuer Platz | Stand | Code |
|---|---|---|---|---|
| M-01 | Überschrift „Medien“ / Intro „Bilder, Videos und Audio für deine Alerts.“ | Material → Medien, Einleitungssatz | vorhanden | ✓ `sections/MediaUsage.tsx` |
| M-02 | Upload-Zone: „Dateien hierher ziehen oder auswählen“, Button „Dateien auswählen“, … | „Dateien auswählen“, Ablage überall auf der Seite, Fortschritt, Fehler, Liste, Belegungszeile mit Warnungen | vorhanden |  |
| M-03 | Erlaubte Dateitypen (Dateiwähler) | „Dateien auswählen“, Ablage überall auf der Seite, Fortschritt, Fehler, Liste, Belegungszeile mit Warnungen | vorhanden |  |
| M-04 | Upload-Grenze je Datei | „Dateien auswählen“, Ablage überall auf der Seite, Fortschritt, Fehler, Liste, Belegungszeile mit Warnungen | vorhanden |  |
| M-05 | Upload-Warteschlange | „Dateien auswählen“, Ablage überall auf der Seite, Fortschritt, Fehler, Liste, Belegungszeile mit Warnungen | vorhanden |  |
| M-06 | Fortschrittsbalken Upload | „Dateien auswählen“, Ablage überall auf der Seite, Fortschritt, Fehler, Liste, Belegungszeile mit Warnungen | vorhanden |  |
| M-07 | Upload-Fehlertexte | „Dateien auswählen“, Ablage überall auf der Seite, Fortschritt, Fehler, Liste, Belegungszeile mit Warnungen | vorhanden |  |
| M-08 | Statusbereich Medien (role=status) | „Dateien auswählen“, Ablage überall auf der Seite, Fortschritt, Fehler, Liste, Belegungszeile mit Warnungen | vorhanden |  |
| M-09 | Medienliste: Karten | „Dateien auswählen“, Ablage überall auf der Seite, Fortschritt, Fehler, Liste, Belegungszeile mit Warnungen | vorhanden |  |
| M-10 | Leerzustand „Noch keine Medien. Nutze die Upload-Zone oben.“ | „Dateien auswählen“, Ablage überall auf der Seite, Fortschritt, Fehler, Liste, Belegungszeile mit Warnungen | vorhanden |  |
| M-11 | Ladefehler „Medien konnten nicht geladen werden.“ + „Erneut laden“ | „Dateien auswählen“, Ablage überall auf der Seite, Fortschritt, Fehler, Liste, Belegungszeile mit Warnungen | vorhanden | ✓ `sections/MediaSection.tsx` |
| M-12 | Speicherauslastung „N von 100 eigenen Medien“ | „Dateien auswählen“, Ablage überall auf der Seite, Fortschritt, Fehler, Liste, Belegungszeile mit Warnungen | vorhanden |  |
| M-13 | Speicherauslastung „X von 500 MB belegt · Y frei“ | „Dateien auswählen“, Ablage überall auf der Seite, Fortschritt, Fehler, Liste, Belegungszeile mit Warnungen | vorhanden |  |
| M-14 | Warnung „Fast voll.“ | „Dateien auswählen“, Ablage überall auf der Seite, Fortschritt, Fehler, Liste, Belegungszeile mit Warnungen | vorhanden | ✓ `sections/MediaUsage.tsx` |
| M-15 | Warnung „Voll: Mehr als 100 eigene Medien sind nicht möglich. Lösche Medien, die du … | „Dateien auswählen“, Ablage überall auf der Seite, Fortschritt, Fehler, Liste, Belegungszeile mit Warnungen | vorhanden |  |
| M-16 | Warnung „Voll: Der Speicher ist belegt. Lösche Medien, die du nicht brauchst.“ | „Dateien auswählen“, Ablage überall auf der Seite, Fortschritt, Fehler, Liste, Belegungszeile mit Warnungen | vorhanden |  |
| M-17 | Hinweis „N davon wird/werden noch gelöscht.“ | – | vorhanden |  |
| M-18 | Auslastungsbalken (role=meter, aria „Belegung der Medien“) | Belegungsbalken | vorhanden | ✓ `sections/MediaUsage.tsx` |
| M-19 | Auslastung ohne Daten | – | vorhanden |  |
| M-20 | Kartenkopf: Art-Chip | Art und Größe in Detail/Tooltip | vorhanden |  |
| M-21 | Kartenmeta: Größe | Art und Größe in Detail/Tooltip | vorhanden |  |
| M-22 | Kartenmeta: Länge | Detail: Länge, „Kein Alpha“, Verwendung, Zuschnitt | vorhanden |  |
| M-23 | Kartenmeta: „Kein Alpha“ | Detail: Länge, „Kein Alpha“, Verwendung, Zuschnitt | vorhanden | ✓ `sections/MediaSection.tsx` |
| M-24 | Verwendung „Benutzt von: {Alert-Namen}“ oder „Nicht verwendet“ | Detail: Länge, „Kein Alpha“, Verwendung, Zuschnitt | vorhanden |  |
| M-25 | Zuschnitt-Anzeige „m:ss–m:ss · zugeschnitten“ (oder „–Ende“) | Detail: Länge, „Kein Alpha“, Verwendung, Zuschnitt | vorhanden |  |
| M-26 | Video-Vorschau | Detail: Standbild + „Abspielen“ | vereinfacht |  |
| M-27 | Bild-Vorschau | Bild-/Audio-Vorschau; Name anklicken zum Ändern | vorhanden |  |
| M-28 | Audio-Vorschau | Bild-/Audio-Vorschau; Name anklicken zum Ändern | vorhanden |  |
| M-29 | Name ändern: Feld „Name von {Name}“ | Bild-/Audio-Vorschau; Name anklicken zum Ändern | vorhanden |  |
| M-30 | Name-Buttons | Enter/Escape/Fokusverlust | vereinfacht | ✓ Der Speichern-Knopf unter dem Feld zeigt „Speichert …“ an fester Stelle, das Feld bleibt stehen (`MediaSection.tsx`). |
| M-31 | Name speichern: Erfolg | Toast, „Zuschneiden“, „Löschen“ (Papierkorb), Meldungen | vorhanden |  |
| M-32 | Button „Zuschneiden“ | Toast, „Zuschneiden“, „Löschen“ (Papierkorb), Meldungen | vorhanden | ✓ `sections/MediaSection.tsx` |
| M-33 | Button „×“ Löschen | Toast, „Zuschneiden“, „Löschen“ (Papierkorb), Meldungen | vorhanden |  |
| M-34 | Lösch-Erfolg | Toast, „Zuschneiden“, „Löschen“ (Papierkorb), Meldungen | vorhanden |  |
| M-35 | Lösch-Fehler „wird noch verwendet“ | Toast, „Zuschneiden“, „Löschen“ (Papierkorb), Meldungen | vorhanden | ✓ `sections/MediaSection.tsx` |
| M-36 | Lösch-Fehler „Medium konnte nicht gelöscht werden.“ + Button „Erneut versuchen“ | Toast, „Zuschneiden“, „Löschen“ (Papierkorb), Meldungen | vorhanden | ✓ `sections/MediaSection.tsx` |
| M-37 | Server-Grenze Löschen | Server-Grenzen | bewusst nicht: Grenze oder Recht |  |
| M-38 | Server-Grenze Name | Server-Grenzen | bewusst nicht: Grenze oder Recht |  |
| M-39 | Dialog „Video zuschneiden“ (öffnet über „Zuschneiden“) | Dialog „Video zuschneiden“ | vorhanden | ✓ `sections/VideoTrimDialog.tsx` |
| M-40 | Trim-Feld „Start bei“ | Dialog „Video zuschneiden“ | vorhanden | ✓ `sections/VideoTrimDialog.tsx` |
| M-41 | Trim-Feld „Ende bei“ | Dialog „Video zuschneiden“ | vorhanden | ✓ `sections/VideoTrimDialog.tsx` |
| M-42 | Knopf „Aktuelle Stelle als Start übernehmen“ / „… als Ende übernehmen“ | Dialog „Video zuschneiden“ | vorhanden | ✓ `sections/VideoTrimDialog.tsx` |
| M-43 | Länge des Videos | Dialog „Video zuschneiden“ | vorhanden |  |
| M-44 | Knopf „Ausschnitt abspielen“ / „Anhalten“ | Dialog „Video zuschneiden“ | vorhanden | ✓ `sections/VideoTrimDialog.tsx` |
| M-45 | Ergebnis „Ausschnitt: –“, „ganzes Video“, „Ausschnitt: X s“, „höchstens X s“ | Dialog „Video zuschneiden“ | vorhanden |  |
| M-46 | Hinweis im Dialog | Dialog „Video zuschneiden“ | vorhanden |  |
| M-47 | Button „Zurücksetzen“ | Dialog „Video zuschneiden“ | vorhanden | ✓ `sections/VideoTrimDialog.tsx` |
| M-48 | Buttons „Abbrechen“ / „Speichern“ / „Speichert …“ | „Abbrechen“ / „Speichern“ | vereinfacht | ✓ `sections/VideoTrimDialog.tsx` |
| M-49 | Zuschnitt-Erfolg | Toast und Fehlerzeile | vorhanden |  |
| M-50 | Fehler im Dialog (Fehlerzeile, role=alert) | Toast und Fehlerzeile | vorhanden |  |
| M-51 | Trim-Grenzen (Server) | Server-Grenzen | bewusst nicht: Grenze oder Recht |  |
| M-52 | Schließen des Dialogs | Dialog schließen; Fokus kehrt zurück (natives dialog) | vorhanden |  |
| M-53 | Fokusrückgabe nach Dialog | Dialog schließen; Fokus kehrt zurück (natives dialog) | vorhanden |  |
| M-54 | Medien-Namen-Entwurf für die Savebar | Name speichert sofort beim Verlassen | vereinfacht |  |
| M-55 | Medien neu laden | Ansicht wird aus dem Zustand neu gezeichnet | vereinfacht |  |
| M-56 | Upload-Grenze Zieldauer (Server-Header) | Nur Server | bewusst nicht: Grenze oder Recht |  |
| M-57 | Nur Server: Medien-Felder width, height, created_at | Nur Server | bewusst nicht: intern |  |

### Listen

| ID | Heutige Funktion | Neuer Platz | Stand | Code |
|---|---|---|---|---|
| L-01 | Überschrift „Listen“ / Intro „Listen speichern Twitch-Nutzer anhand ihrer stabilen … | Material → Listen | vereinfacht | ✓ `sections/TopfiSection.tsx` |
| L-02 | Karte „Eigene Listen“ | Links Listenindex: „Neue Liste“, Anlegen, Auswahl, Sperrliste, Umbenennen (Name anklicken), „Liste löschen“ | vorhanden |  |
| L-03 | Feld „Neue Liste“ | Links Listenindex: „Neue Liste“, Anlegen, Auswahl, Sperrliste, Umbenennen (Name anklicken), „Liste löschen“ | vorhanden | ✓ `sections/ListsSection.tsx` |
| L-04 | Button „Anlegen“ | Links Listenindex: „Neue Liste“, Anlegen, Auswahl, Sperrliste, Umbenennen (Name anklicken), „Liste löschen“ | vorhanden | ✓ `sections/ListsSection.tsx` |
| L-05 | Liste angelegt | Links Listenindex: „Neue Liste“, Anlegen, Auswahl, Sperrliste, Umbenennen (Name anklicken), „Liste löschen“ | vorhanden |  |
| L-06 | Listen-Auswahl | Links Listenindex: „Neue Liste“, Anlegen, Auswahl, Sperrliste, Umbenennen (Name anklicken), „Liste löschen“ | vorhanden |  |
| L-07 | Systemliste-Hinweis | Links Listenindex: „Neue Liste“, Anlegen, Auswahl, Sperrliste, Umbenennen (Name anklicken), „Liste löschen“ | vorhanden |  |
| L-08 | Knopf „Umbenennen“ | Links Listenindex: „Neue Liste“, Anlegen, Auswahl, Sperrliste, Umbenennen (Name anklicken), „Liste löschen“ | vorhanden | ✓ `sections/MediaSection.tsx` |
| L-09 | Liste umbenannt | Links Listenindex: „Neue Liste“, Anlegen, Auswahl, Sperrliste, Umbenennen (Name anklicken), „Liste löschen“ | vorhanden |  |
| L-10 | Knopf „Löschen“ | Links Listenindex: „Neue Liste“, Anlegen, Auswahl, Sperrliste, Umbenennen (Name anklicken), „Liste löschen“ | vorhanden | ✓ `sections/TeamSection.tsx` |
| L-11 | Liste gelöscht | Links Listenindex: „Neue Liste“, Anlegen, Auswahl, Sperrliste, Umbenennen (Name anklicken), „Liste löschen“ | vorhanden |  |
| L-12 | Leere Listen | Links Listenindex: „Neue Liste“, Anlegen, Auswahl, Sperrliste, Umbenennen (Name anklicken), „Liste löschen“ | vorhanden |  |
| L-13 | Server: Listen-Grenzen | Links Listenindex: „Neue Liste“, Anlegen, Auswahl, Sperrliste, Umbenennen (Name anklicken), „Liste löschen“ | vorhanden |  |
| L-14 | Überschrift Mitglieder | Mitgliederbereich | vorhanden |  |
| L-15 | Feld „Logins hinzufügen“ | Liste → „Hinzufügen nach“ Login oder Nutzer-ID | vorhanden | ✓ `sections/ListsSection.tsx` |
| L-16 | Button „Hinzufügen“ (Mitglieder) | Feld „Login suchen oder hinzufügen“, „Hinzufügen“, Ergebniszeile | vorhanden | ✓ `sections/ListsSection.tsx` |
| L-17 | Hinzufügen ohne Eingabe | Feld „Login suchen oder hinzufügen“, „Hinzufügen“, Ergebniszeile | vorhanden |  |
| L-18 | Hinzufügen Erfolg | Feld „Login suchen oder hinzufügen“, „Hinzufügen“, Ergebniszeile | vorhanden |  |
| L-19 | Server: Hinzufügen | Server | bewusst nicht: Grenze oder Recht |  |
| L-20 | Blockliste „Sperrbegriffe“ (nur wenn Liste blocklist) | Sperrliste → „Begriffe“: Chips, Feld, „Hinzufügen“ | vorhanden | ✓ `labels.ts` |
| L-21 | Sperrbegriffe-Chips | Sperrliste → „Begriffe“: Chips, Feld, „Hinzufügen“ | vorhanden |  |
| L-22 | Feld „Begriff eingeben“ + Knopf „Hinzufügen“ | Sperrliste → „Begriffe“: Chips, Feld, „Hinzufügen“ | vorhanden | ✓ `sections/ListsSection.tsx` |
| L-23 | Sperrbegriffe Server-Grenze | Zähler „N von 100“; Mehrzeilig einfügen | vorhanden |  |
| L-24 | Verstecktes Textfeld „data-block-terms“ | Zähler „N von 100“; Mehrzeilig einfügen | vorhanden | ✓ `sections/ListsSection.tsx` |
| L-25 | Suche „Suche“ (Login oder Anzeigename) | Suchfeld im Mitgliederbereich | vorhanden |  |
| L-26 | Seitenanzeige „Seite N · M Treffer“ / „Mitglieder werden geladen …“ | Blätterzeile „Seite N, M Treffer“ | vorhanden |  |
| L-27 | Buttons „Vorherige Seite“ (‹) / „Nächste Seite“ (›) | Blättern, Zeilen, Leerzustände, Entfernen mit Rückgängig | vorhanden | ✓ `sections/ListsSection.tsx` |
| L-28 | Tabelle Mitglieder (Spalten „Mitglied“, „Aktion“) | Blättern, Zeilen, Leerzustände, Entfernen mit Rückgängig | vorhanden | ✓ `labels.ts` |
| L-29 | Leerzustände Tabelle | Blättern, Zeilen, Leerzustände, Entfernen mit Rückgängig | vorhanden |  |
| L-30 | Mitglied entfernen | Blättern, Zeilen, Leerzustände, Entfernen mit Rückgängig | vorhanden |  |
| L-31 | Server: Mitglieder-Paging | Server | bewusst nicht: Grenze oder Recht |  |
| L-32 | Geschenke-Karte „Geschenke“ | Listen → „Geschenke“; Speichern über den Kopf | vorhanden | ✓ `sections/ListsSection.tsx` |
| L-33 | Feld „Nutzer-ID des Twitch-Absenders“ | Listen → „Geschenke“; Speichern über den Kopf | vorhanden | ✓ `sections/ListsSection.tsx` |
| L-34 | Hilfe Nutzer-ID | Listen → „Geschenke“; Speichern über den Kopf | vorhanden |  |
| L-35 | Checkbox „Anonyme Geschenke nicht anzeigen“ | Listen → „Geschenke“; Speichern über den Kopf | vorhanden | ✓ `sections/ListsSection.tsx` |
| L-36 | Hinweis zur Anonymität | Listen → „Geschenke“; Speichern über den Kopf | vorhanden |  |
| L-37 | Speichern Sperrbegriffe/Geschenk | Listen → „Geschenke“; Speichern über den Kopf | vorhanden |  |
| L-38 | Gültigkeit Speichern | Feld-Fehlermeldung | vorhanden |  |
| L-39 | Server Nutzer-ID | Nur Server | bewusst nicht: Grenze oder Recht |  |
| L-40 | Nur Server: Mitglieder-Anlage per user_ids, user_id, login, display_name | Liste → „Hinzufügen nach“ Login oder Nutzer-ID; Anzeigename kommt vom Server | vorhanden |  |
| L-41 | Nur Server: Einzelliste GET /lists/{id} | Nur Server | bewusst nicht: intern |  |

### Zähler

| ID | Heutige Funktion | Neuer Platz | Stand | Code |
|---|---|---|---|---|
| Z-01 | Überschrift „Zähler“ / Intro „Zähler halten Werte fest, die Regeln bei Ereignissen … | Material → Zähler: Anlegen, Liste, Balken, Name anklicken | vorhanden | ✓ `labels.ts` |
| Z-02 | Karte „Neuen Zähler anlegen“ | Material → Zähler: Anlegen, Liste, Balken, Name anklicken | vorhanden | ✓ `rules/SideEffectRow.tsx` |
| Z-03 | Anlage ohne Namen | Material → Zähler: Anlegen, Liste, Balken, Name anklicken | vorhanden |  |
| Z-04 | Anlage Erfolg | Material → Zähler: Anlegen, Liste, Balken, Name anklicken | vorhanden |  |
| Z-05 | Zähler-Liste „Deine Zähler“ | Material → Zähler: Anlegen, Liste, Balken, Name anklicken | vorhanden | ✓ `sections/CountersSection.tsx` |
| Z-06 | Fortschrittsbalken | Material → Zähler: Anlegen, Liste, Balken, Name anklicken | vorhanden |  |
| Z-07 | Knopf „Umbenennen“ | Material → Zähler: Anlegen, Liste, Balken, Name anklicken | vorhanden | ✓ `sections/MediaSection.tsx` |
| Z-08 | Editor „Neuer Anzeigenamen“ | Material → Zähler: Anlegen, Liste, Balken, Name anklicken | vorhanden |  |
| Z-09 | Toast Anzeigename | Material → Zähler: Anlegen, Liste, Balken, Name anklicken | vorhanden |  |
| Z-10 | Knopf „Ziel setzen“ / „Ziel bearbeiten“ | Detail: „Ziel setzen“, „Ziel speichern“, „Ziel entfernen“ | vorhanden |  |
| Z-11 | Ziel speichern | Detail: „Ziel setzen“, „Ziel speichern“, „Ziel entfernen“ | vorhanden |  |
| Z-12 | Toast Ziel | Detail: „Ziel setzen“, „Ziel speichern“, „Ziel entfernen“ | vorhanden |  |
| Z-13 | Knopf „Ziel entfernen“ | Detail: „Ziel setzen“, „Ziel speichern“, „Ziel entfernen“ | vorhanden | ✓ `sections/CountersSection.tsx` |
| Z-14 | Toast „Ziel entfernt.“ | Detail: „Ziel setzen“, „Ziel speichern“, „Ziel entfernen“ | vorhanden | ✓ `sections/CountersSection.tsx` |
| Z-15 | Knopf „Link kopieren“ (Zielleiste) | Detail: „Link kopieren“, „Zurücksetzen“, „Löschen“ (mit Regelhinweis) | vorhanden | ✓ `sections/CountersSection.tsx` |
| Z-16 | Toast Zielleisten-Link | Detail: „Link kopieren“, „Zurücksetzen“, „Löschen“ (mit Regelhinweis) | vorhanden |  |
| Z-17 | Knopf „Zurücksetzen“ | Detail: „Link kopieren“, „Zurücksetzen“, „Löschen“ (mit Regelhinweis) | vorhanden | ✓ `sections/VideoTrimDialog.tsx` |
| Z-18 | Toast „Zähler zurückgesetzt.“ | Detail: „Link kopieren“, „Zurücksetzen“, „Löschen“ (mit Regelhinweis) | vorhanden | ✓ `sections/CountersSection.tsx` |
| Z-19 | Knopf „Löschen“ (Zähler) | Detail: „Link kopieren“, „Zurücksetzen“, „Löschen“ (mit Regelhinweis) | vorhanden | ✓ `sections/TeamSection.tsx` |
| Z-20 | Toast „Zähler gelöscht.“ | Detail: „Link kopieren“, „Zurücksetzen“, „Löschen“ (mit Regelhinweis) | vorhanden | ✓ `sections/CountersSection.tsx` |
| Z-21 | Löschen, wenn Zähler in Regeln genutzt wird | Detail: „Link kopieren“, „Zurücksetzen“, „Löschen“ (mit Regelhinweis) | vorhanden |  |
| Z-22 | Fehlermeldung „Diesen Namen gibt es schon.“ | Detail: „Link kopieren“, „Zurücksetzen“, „Löschen“ (mit Regelhinweis) | vorhanden | ✓ `sections/CountersSection.tsx` |
| Z-23 | Allgemeiner Zählerfehler | Fehler-, Lade- und Leerzustand | vorhanden |  |
| Z-24 | Ladeanzeige | Fehler-, Lade- und Leerzustand | vorhanden |  |
| Z-25 | Ladefehler „Zähler konnten nicht geladen werden.“ + „Zähler erneut laden“ | Fehler-, Lade- und Leerzustand | vorhanden | ✓ `sections/CountersSection.tsx` |
| Z-26 | Leerzustand „Erstelle deinen ersten Zähler.“ / „Ein Zähler zählt z. B. Subs für eine … | Fehler-, Lade- und Leerzustand | vorhanden | ✓ `sections/CountersSection.tsx` |
| Z-27 | Auto-Aktualisierung der Zählerliste | Liste folgt Änderungen im Entwurf | vereinfacht |  |
| Z-28 | Alle Zähler-Aktionen während Lauf | – | vorhanden |  |
| Z-29 | Server: Zähler-Grenzen | Server | bewusst nicht: Grenze oder Recht |  |
| Z-30 | Nur Server: Zähler-PUT/PATCH mit Feld goal=null (Ziel entfernen) | Zähler: „Ziel entfernen“ | vorhanden |  |
| Z-31 | Nur Server: Zähler-Rollen | Server | bewusst nicht: Grenze oder Recht |  |

### Stimme

| ID | Heutige Funktion | Neuer Platz | Stand | Code |
|---|---|---|---|---|
| V-01 | Überschrift „Stimme“ / Intro „Die Standardstimme für deine Alerts festlegen und anhören.“ | Material → Stimme | vereinfacht |  |
| V-02 | Anzeige „Anbieter“ → „Google Cloud TTS“ | Anbieter-Zeile, Standardstimme („Als Standard“), Testsatz, Vorhören als Wellenform, Meldungen | vorhanden | ✓ `sections/VoiceSection.tsx` |
| V-03 | Auswahl „Standardstimme“ | Anbieter-Zeile, Standardstimme („Als Standard“), Testsatz, Vorhören als Wellenform, Meldungen | vorhanden | ✓ `search/entries.ts` |
| V-04 | Speichern Stimme | Anbieter-Zeile, Standardstimme („Als Standard“), Testsatz, Vorhören als Wellenform, Meldungen | vorhanden |  |
| V-05 | Vorhören-Spalte „Vorhören“ (Aside) | Anbieter-Zeile, Standardstimme („Als Standard“), Testsatz, Vorhören als Wellenform, Meldungen | vorhanden | ✓ `sections/VoiceSection.tsx` |
| V-06 | Feld „Testsatz“ | Anbieter-Zeile, Standardstimme („Als Standard“), Testsatz, Vorhören als Wellenform, Meldungen | vorhanden | ✓ `sections/VoiceSection.tsx` |
| V-07 | Button „Vorhören“ / „Anhalten“ | Anbieter-Zeile, Standardstimme („Als Standard“), Testsatz, Vorhören als Wellenform, Meldungen | vorhanden | ✓ `sections/VoiceSection.tsx` |
| V-08 | Anzeige „Ungespeicherte Stimme“ | Anbieter-Zeile, Standardstimme („Als Standard“), Testsatz, Vorhören als Wellenform, Meldungen | vorhanden | ✓ `sections/VoiceSection.tsx` |
| V-09 | Statusmeldung Vorhören | Anbieter-Zeile, Standardstimme („Als Standard“), Testsatz, Vorhören als Wellenform, Meldungen | vorhanden |  |
| V-10 | Fehlertext Richtlinie | Anbieter-Zeile, Standardstimme („Als Standard“), Testsatz, Vorhören als Wellenform, Meldungen | vorhanden |  |
| V-11 | Hinweis Spalte | Anbieter-Zeile, Standardstimme („Als Standard“), Testsatz, Vorhören als Wellenform, Meldungen | vorhanden |  |
| V-12 | Vorhören stoppt bei Stimmwechsel, Verwerfen oder Bereichswechsel | Anbieter-Zeile, Standardstimme („Als Standard“), Testsatz, Vorhören als Wellenform, Meldungen | vorhanden |  |
| V-13 | Server: Vorhören-Grenzen | Server | bewusst nicht: Grenze oder Recht |  |
| V-14 | Hinweis Fehlertext bei 429/502 | Meldung „Die Änderung konnte nicht gespeichert werden.“ | vorhanden |  |

### Topfi

| ID | Heutige Funktion | Neuer Platz | Stand | Code |
|---|---|---|---|---|
| T-01 | Überschrift „Topfi“ / Intro „Delegation an Topfi einrichten. Platziert wird das Widget … | Kanal → Topfi | vereinfacht |  |
| T-02 | Kopf-Chip Status (data-topfi-status) | Status an der Station „Topfi“, Schalter „Alerts an Topfi übergeben“ und „Untertitel“, Vorschaubild | vorhanden | ✓ `sections/TopfiSection.tsx` |
| T-03 | Farbe Chip | Status an der Station „Topfi“, Schalter „Alerts an Topfi übergeben“ und „Untertitel“, Vorschaubild | vorhanden |  |
| T-04 | Ladefehler Topfi | Status an der Station „Topfi“, Schalter „Alerts an Topfi übergeben“ und „Untertitel“, Vorschaubild | vorhanden |  |
| T-05 | Schalter „Delegation aktiv“ (Aria „Delegation aktiv“) | Status an der Station „Topfi“, Schalter „Alerts an Topfi übergeben“ und „Untertitel“, Vorschaubild | vorhanden | ✓ `sections/TopfiSection.tsx` |
| T-06 | Hinweis unter Delegation (stabil reserviert) | Status an der Station „Topfi“, Schalter „Alerts an Topfi übergeben“ und „Untertitel“, Vorschaubild | vorhanden |  |
| T-07 | Schalter „Untertitel“ | Status an der Station „Topfi“, Schalter „Alerts an Topfi übergeben“ und „Untertitel“, Vorschaubild | vorhanden | ✓ `sections/TopfiSection.tsx` |
| T-08 | Auswahl „Vorschaubild für die Szene“ | Status an der Station „Topfi“, Schalter „Alerts an Topfi übergeben“ und „Untertitel“, Vorschaubild | vorhanden | ✓ `sections/TopfiSection.tsx` |
| T-09 | Hinweis Vorschaubild | Status an der Station „Topfi“, Schalter „Alerts an Topfi übergeben“ und „Untertitel“, Vorschaubild | vorhanden |  |
| T-10 | Speichern Topfi (Savebar, Bereich „topfi“) | Kopf „Speichern“ | vorhanden |  |
| T-11 | Gültigkeit Speichern Topfi | Schalter gesperrt ohne Zugangsdaten | vereinfacht |  |
| T-12 | Sperre der Einstellungen | Schalter gesperrt ohne Zugangsdaten | vereinfacht |  |
| T-13 | Überschrift „Zugangsdaten“ | Block „Zugangsdaten“ (Ändern): drei Felder, Speichern, Entfernen, Meldungen | vorhanden | ✓ `sections/TopfiSection.tsx` |
| T-14 | Feld „Overlay-URL“ (type url) | Block „Zugangsdaten“ (Ändern): drei Felder, Speichern, Entfernen, Meldungen | vorhanden | ✓ `sections/TopfiSection.tsx` |
| T-15 | Feld „API-URL“ (type url) | Block „Zugangsdaten“ (Ändern): drei Felder, Speichern, Entfernen, Meldungen | vorhanden | ✓ `sections/TopfiSection.tsx` |
| T-16 | Feld „API-Key“ (password) | Block „Zugangsdaten“ (Ändern): drei Felder, Speichern, Entfernen, Meldungen | vorhanden | ✓ `sections/TopfiSection.tsx` |
| T-17 | Button „Zugangsdaten speichern“ (Bezeichnung „{secretsLabel} speichern“) | Block „Zugangsdaten“ (Ändern): drei Felder, Speichern, Entfernen, Meldungen | vorhanden | ✓ `sections/TopfiSection.tsx` |
| T-18 | Button „Zugangsdaten entfernen“ (Danger) | Block „Zugangsdaten“ (Ändern): drei Felder, Speichern, Entfernen, Meldungen | vorhanden |  |
| T-19 | Erfolg speichern Zugangsdaten | Block „Zugangsdaten“ (Ändern): drei Felder, Speichern, Entfernen, Meldungen | vorhanden |  |
| T-20 | Erfolg entfernen | Block „Zugangsdaten“ (Ändern): drei Felder, Speichern, Entfernen, Meldungen | vorhanden |  |
| T-21 | Fehler Zugangsdaten | Block „Zugangsdaten“ (Ändern): drei Felder, Speichern, Entfernen, Meldungen | vorhanden |  |
| T-22 | Abschnitt „Vorschau“ (Seitenspalte) | „So erscheint Topfi“, „Verbindung prüfen“, letzte Übergabe an der Station „Ereignis“ | vorhanden | ✓ `sections/TopfiSection.tsx` |
| T-23 | Abschnitt „Verbindung“ (Seitenspalte) | „So erscheint Topfi“, „Verbindung prüfen“, letzte Übergabe an der Station „Ereignis“ | vorhanden | ✓ `sections/ConnectionSection.tsx` |
| T-24 | Verbindungsprüfung Fehler | „So erscheint Topfi“, „Verbindung prüfen“, letzte Übergabe an der Station „Ereignis“ | vorhanden |  |
| T-25 | Verbindungsprüfung Ablauf | „So erscheint Topfi“, „Verbindung prüfen“, letzte Übergabe an der Station „Ereignis“ | vorhanden |  |
| T-26 | Abschnitt „Letzte Delegation“ (Seitenspalte) | „So erscheint Topfi“, „Verbindung prüfen“, letzte Übergabe an der Station „Ereignis“ | vorhanden |  |
| T-27 | Ergebnis-Texte | „So erscheint Topfi“, „Verbindung prüfen“, letzte Übergabe an der Station „Ereignis“ | vorhanden |  |
| T-28 | Leerzustände „Letzte Delegation“ | „So erscheint Topfi“, „Verbindung prüfen“, letzte Übergabe an der Station „Ereignis“ | vorhanden |  |
| T-29 | Hinweis „Stand von {Zeit}“ | „So erscheint Topfi“, „Verbindung prüfen“, letzte Übergabe an der Station „Ereignis“ | vorhanden |  |
| T-30 | Server-Grenzen Topfi-Einstellungen | Nur Server | bewusst nicht: Grenze oder Recht |  |
| T-31 | Server-Rollen Zugangsdaten | Nur Server | bewusst nicht: Grenze oder Recht |  |
| T-32 | Server-Rollen Prüfung | Nur Server | bewusst nicht: Grenze oder Recht |  |
| T-33 | Nur Server: Topfi-Einbettung embed.x (0–1920), embed.foot (0–1080), embed.size … | Nur Server | bewusst nicht: intern |  |
| T-34 | Nur Server: Topfi-Test (POST /topfi/test mit run_fx) und Job-Status GET /topfi/jobs/{id} | Kanal → Topfi: „Topfi testen“ (sendet immer an Topfi); Auftragsstand als Statuszeile | vorhanden |  |
| T-35 | Nur Server: Zugangsdaten entfernen über DELETE, Test-Route | Kanal → Topfi: Zugangsdaten entfernen, „Topfi testen“ | vorhanden |  |

### Verbindung, Team, Status

| ID | Heutige Funktion | Neuer Platz | Stand | Code |
|---|---|---|---|---|
| C-01 | Überschrift „Verbindung und Status“ / Intro „Twitch-Verbindung, EventSub-Abos und … | Kanal → Verbindung | vereinfacht | ✓ `sections/ConnectionSection.tsx` |
| C-02 | Karte „Twitch“ | Karten „OBS-Browserquellen“, „Twitch“, „Grenzen“; Strecke „Bereit für den Stream“ | vorhanden | ✓ `labels.ts` |
| C-03 | Button „Neu autorisieren“ | Karten „OBS-Browserquellen“, „Twitch“, „Grenzen“; Strecke „Bereit für den Stream“ | vorhanden | ✓ `sections/ConnectionSection.tsx` |
| C-04 | Button „Aktualisieren“ | Karten „OBS-Browserquellen“, „Twitch“, „Grenzen“; Strecke „Bereit für den Stream“ | vorhanden |  |
| C-05 | Zeile „Kanalinhaber“ | Karten „OBS-Browserquellen“, „Twitch“, „Grenzen“; Strecke „Bereit für den Stream“ | vorhanden | ✓ `sections/ConnectionSection.tsx` |
| C-06 | Zeile „Autorisierung“ | Karten „OBS-Browserquellen“, „Twitch“, „Grenzen“; Strecke „Bereit für den Stream“ | vorhanden | ✓ `sections/ConnectionSection.tsx` |
| C-07 | Zeile „EventSub-Abos“ | Karten „OBS-Browserquellen“, „Twitch“, „Grenzen“; Strecke „Bereit für den Stream“ | vorhanden | ✓ `sections/ConnectionSection.tsx` |
| C-08 | Zeile „Aktionen“ | Karten „OBS-Browserquellen“, „Twitch“, „Grenzen“; Strecke „Bereit für den Stream“ | vorhanden | ✓ `sections/ConnectionSection.tsx` |
| C-09 | Zeile „EventSub-Synchronisierung“ | Karten „OBS-Browserquellen“, „Twitch“, „Grenzen“; Strecke „Bereit für den Stream“ | vorhanden | ✓ `sections/ConnectionSection.tsx` |
| C-10 | Zeile „Berechtigungen“ | Karten „OBS-Browserquellen“, „Twitch“, „Grenzen“; Strecke „Bereit für den Stream“ | vorhanden | ✓ `sections/ConnectionSection.tsx` |
| C-11 | Zeile „Overlay-Browserquelle“ | Karten „OBS-Browserquellen“, „Twitch“, „Grenzen“; Strecke „Bereit für den Stream“ | vorhanden | ✓ `sections/ConnectionSection.tsx` |
| C-12 | Zeile „Goal-Browserquelle“ | Karten „OBS-Browserquellen“, „Twitch“, „Grenzen“; Strecke „Bereit für den Stream“ | vorhanden |  |
| C-13 | Fehler Kopieren | Karten „OBS-Browserquellen“, „Twitch“, „Grenzen“; Strecke „Bereit für den Stream“ | vorhanden |  |
| C-14 | Karte „Grenzen“ | Karten „OBS-Browserquellen“, „Twitch“, „Grenzen“; Strecke „Bereit für den Stream“ | vorhanden | ✓ `sections/ConnectionSection.tsx` |
| C-15 | Feld „Warteschlange: höchstens (Alerts)“ | Karten „OBS-Browserquellen“, „Twitch“, „Grenzen“; Strecke „Bereit für den Stream“ | vorhanden | ✓ `sections/ConnectionSection.tsx` |
| C-16 | Hilfe Warteschlange | Karten „OBS-Browserquellen“, „Twitch“, „Grenzen“; Strecke „Bereit für den Stream“ | vorhanden |  |
| C-17 | Feld „Chat-Regeln: höchstens (Auslösungen pro Minute)“ | Karten „OBS-Browserquellen“, „Twitch“, „Grenzen“; Strecke „Bereit für den Stream“ | vorhanden | ✓ `sections/ConnectionSection.tsx` |
| C-18 | Hilfe Chat-Regeln | Karten „OBS-Browserquellen“, „Twitch“, „Grenzen“; Strecke „Bereit für den Stream“ | vorhanden |  |
| C-19 | Grenzen deaktiviert | – | vereinfacht |  |
| C-20 | Konfliktverhalten Grenzen | Konfliktmeldung im Kopf | vorhanden |  |
| C-21 | Karte „Manager“ | Kanal → Team: einladen, Liste, Entfernen | vorhanden | ✓ `labels.ts` |
| C-22 | Leere Eingabe beim Einladen | Kanal → Team: einladen, Liste, Entfernen | vorhanden |  |
| C-23 | Einladung Erfolg | Kanal → Team: einladen, Liste, Entfernen | vorhanden |  |
| C-24 | Mitgliederliste | Kanal → Team: einladen, Liste, Entfernen | vorhanden |  |
| C-25 | Button „Entfernen“ bei Managern | Kanal → Team: einladen, Liste, Entfernen | vorhanden | ✓ `sections/TeamSection.tsx` |
| C-26 | Fehler Manager | Statuszeile im Team | vorhanden |  |
| C-27 | Statusmeldung Manager (role=status) | Statuszeile Team | vorhanden |  |
| C-28 | Hinweis veraltete Overlay-Seite (Abschnitt) | nur im Overlay-Popover im Kopf | vorhanden |  |
| C-29 | Seitenspalte „OBS einrichten“ | OBS-Anleitung; Live → Testpult; Verbindung: „Test gesendet“, „Im Overlay angekommen“ oder „Kein Alert ausgelöst“ | vorhanden | ✓ Nach „Test gesendet.“ folgt „Im Overlay angekommen.“ (nach dem Abspielen), „Kein Alert ausgelöst.“, „Kein Overlay verbunden.“ oder nach 20 s „Noch keine Rückmeldung.“ (`live/test-result.ts`). |
| C-30 | Seitenspalte „Testen“ (Ereignis) | OBS-Anleitung; Live → Testpult; Verbindung: „Test gesendet“, „Im Overlay angekommen“ oder „Kein Alert ausgelöst“ | vorhanden | ✓ `sections/ConnectionSection.tsx` |
| C-31 | Button „Test senden“ / „Wird gesendet …“ | OBS-Anleitung; Live → Testpult; Verbindung: „Test gesendet“, „Im Overlay angekommen“ oder „Kein Alert ausgelöst“ | vorhanden | ✓ `sections/ConnectionSection.tsx` |
| C-32 | Test-Fehler Server | Toast „Test konnte nicht gesendet werden“ | vorhanden |  |
| C-33 | Seitenspalte „Status“: Warteschlange | „Warteschlange · Letzter Alert“ in der Bereit-Karte | vorhanden | ✓ `sections/ConnectionSection.tsx` |
| C-34 | Seitenspalte „Status“: Letzter Alert | „Warteschlange · Letzter Alert“ in der Bereit-Karte | vorhanden | ✓ `sections/ConnectionSection.tsx` |
| C-35 | Seitenspalte „OBS-Hilfe, Test und Status“ (Aufklappzeile unter 1280 px, geschlossen am … | Seitenspalte aufgelöst | vereinfacht |  |
| C-36 | Kopf-Chip Overlay (siehe H-11 bis H-16) | Kopf-Status Overlay | vorhanden |  |
| C-37 | Statusabfrage-Takt | – | vereinfacht |  |
| C-38 | Zeitgrenze einer Statusanfrage | – | vereinfacht |  |
| C-39 | Abos-Abfrage | – | vereinfacht |  |
| C-40 | Manager-Liste nur Besitzer/Super-Admin | Team nur für Besitzer/Super-Admin | vorhanden |  |
| C-41 | Nur Server: Abo-Abgleich (POST /subscriptions/reconcile) | Kanal → Verbindung: „Abos neu abgleichen“ (Besitzer, Super-Admin) | vorhanden |  |
| C-42 | Nur Server: Abo-Details | Kanal → Verbindung: „Twitch-Ereignisse N von M“ und „Abgleich“ | vorhanden |  |
| C-43 | Nur Server: Status-Felder | Kanal → Verbindung: fehlende Dienste mit Namen und Folge | vorhanden |  |
| C-44 | Nur Server: Overlay-Rotation POST /links/overlay | Kanal → Verbindung: „Neue Adresse“ je Overlay- und Ziel-Link (Besitzer, Super-Admin) | vorhanden |  |
| C-45 | Nur Server: Verbindungsgrenzen-Felder | Follow-Welle: an der Regellinie „Follow-Welle“; Zeitzone: Kanal → Verbindung, Grenzen; Alert-Box: Szene, Breite/Höhe; Hintergrund: Szene, „Hintergrund der Vorschau“ | vorhanden |  |
| C-46 | Nur Server: Adressen-Grenzen Konfiguration | Nur Server | bewusst nicht: Grenze oder Recht |  |
| C-47 | Nur Server: Export und Import der Konfiguration | Kanalübersicht → „Verwaltung“ (Super-Admin): Konfiguration exportieren/importieren | vorhanden |  |
| C-48 | Nur Server: Kanal sperren/entsperren | Kanalübersicht → „Verwaltung“ (Super-Admin): Kanal sperren / Sperre aufheben | vorhanden |  |
| C-49 | Nur Server: Topfi-Status für Admin | Nur Server | bewusst nicht: intern |  |
| C-50 | Nur Server: Kanalliste für Admin | Kanalübersicht (Super-Admin sieht alle Kanäle) | vorhanden |  |
| C-51 | Nur Server: OAuth-Fehlerseiten (JSON) | Anmeldefehler erscheinen als rohes JSON; keine eigene Seite | bewusst nicht: intern |  |
| C-52 | Nur Server: Authorize-Fehler 503 | Nur Server | bewusst nicht: intern |  |
| C-53 | Nur Server: Webhook-Ziele (Discord) | Discord-Ziele verwalten: zurückgestellt; ohne Ziel bleibt die Discord-Aktion gesperrt | bewusst nicht: zurückgestellt |  |
| C-54 | Nur Server: Mitglied über Nutzer-ID/Login neu aufnehmen | Kanal → Team: „Login einladen“ | vorhanden |  |
| C-55 | Nur Server: Abruf der Links | Kanal → Verbindung: Felder mit Overlay- und Ziel-Adresse | vorhanden |  |
