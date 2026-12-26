# UI-Konzept „Stellwerk“

Stand 2026-12-25. Das Konzept hat Look und Aufbau des Dashboards ersetzt; der Text unten beschreibt den Entwurf.

**Umgesetzt** (Stand 2026-12-26): sechs Orte mit „Änderungen“ (Verlauf, Papierkorb, Zurückholen, Rückgängig), Linienplan, Regeleditor, Pult und Ereignisse, Galerie, Editor und Szene, Material, Kanal, Schnellsuche, Rückfrage bei laufendem Stream. Wie es heute aussieht, steht in [DESIGN.md](../../DESIGN.md) und den Bildern in [screenshots/stellwerk/](screenshots/stellwerk/).

**Offen:**

- Gespeicherte Entwürfe (#205).
- Einzelne Abweichungen stehen mit ✗ in der [Prüfliste](ui-konzept-pruefliste.md).

## Idee

Alertwerk ist ein Stellwerk: Ereignisse fahren ein, Regeln stellen die Weichen, am Ziel wartet ein Alert. Heute ist das eine Liste mit Text. Künftig **sieht** man es: Jedes Ereignis ist eine Linie mit eigener Farbe und eigenem Icon, jede Regel eine Weiche, „Sonst“ die Endstation.

Das eine Element, das hängen bleibt, ist der **Linienplan**. Beim Testen fährt ein Signal die Linie entlang, hält an jeder Weiche, zeigt „passt nicht“ und biegt bei der ersten passenden Regel ab. Damit erklärt die Oberfläche die Regel-Logik, statt sie zu beschreiben. Alles andere bleibt ruhig.

## Aufbau: fünf Orte statt zehn Einträge

Eine Icon-Leiste (92 px, Icon über Text) ersetzt die Textliste. Mobil liegt sie unten.

| Ort | Enthält | Heute |
|---|---|---|
| **Live** | Bühne, Testpult, Ereignisstrom, Zähler | neu, dazu Event-Log |
| **Regeln** | Linienplan aller Ereignisse, Weichen, Werkbank | Regeln |
| **Alerts** | Galerie, Editor, Szene | Alerts, Szene |
| **Material** | Medien, Zähler, Listen, Stimme | vier Bereiche |
| **Kanal** | Verbindung, Erste Schritte, Team, Topfi | Verbindung und Status, Topfi |

Die früher gewählten drei Gruppen sind damit überholt: Fünf Orte mit Icon sind schneller zu treffen. Startseite ist „Live“.

## Farbe

Der Grund ist ein dunkles Petrol wie das Pult eines Stellwerks, kein neutrales Schwarz.

| Name | Wert | Aufgabe |
|---|---|---|
| `ground` | `#10201f` | Seite |
| `deck` | `#182c2b` | Flächen |
| `raised` | `#223a38` | Bedienelemente, Hover |
| `line` | `#35514e` | nur Trennlinien |
| `line-ctl` | `#6b918b` | Rahmen von Bedienelementen |
| `picked` | `#4f7670` | Auswahl; `muted`, `live-text` und `line-ctl` werden darauf zu `ink`, Ereignis-Icons sind `ink` ohne Rand und Fläche; nur Linie, Weichen und Stationsring der gewählten Regel behalten ihre Farbe mit dünnem dunklem Rand |
| `ink` | `#f1f5ee` | Text |
| `muted` | `#a3b8b2` | Nebentext |
| `signal` | `#ffc93c` | Hauptknopf, aktiver Ort, Warnung, Rahmen auf der Bühne, Fokus; Auswahl ist `--picked` |

Linienfarben gehören dem Ereignis und erscheinen immer mit Icon und Namen, nie allein:

| Ereignis | Schlüssel | Farbe | Icon |
|---|---|---|---|
| Raid | `raid` | `#ff7a5c` | `raid` (Pfeile auf ein Ziel) |
| Neuer Follower | `follow` | `#4fd6c4` | `heart` |
| Sub | `sub` | `#b69cff` | `star` |
| Verschenkte Subs | `gift` | `#ff8fc7` | `gift` |
| Bits | `bits` | `#8fb8ff` | `gem` |
| Kanalpunkte | `points` | `#93d977` | `target` |
| Hype Train | `hype` | `#ffa14a` | `train` |
| Chatnachricht | `chat` | `#c9d3d0` | `chat` |

## Schrift und Form

- Schibsted Grotesk bleibt, wird aber kräftiger eingesetzt: Ortsnamen 32 px in 800, Kartentitel 18 px in 700, Text 14 px, Nebentext mindestens 12 px, Tastenkürzel 11 px. Commit Mono nur für Adressen, Koordinaten und Tastenkürzel; andere Zahlen in der Textschrift mit Tabellenziffern.
- Zwei Radien (siehe „Gestaltungsregeln“). Keine Karte in der Karte.
- Linien sind 6 px stark mit runden Kurven. Weichen sind Ringe von 22 px.
- Keine Verläufe als Dekoration, keine Leuchteffekte an ruhenden Teilen.

## Bewegung

Höchstens eine Hauptbewegung je Ansicht: das fahrende Signal. Bei `prefers-reduced-motion` springt es direkt zum Ergebnis, und die Weichen zeigen ihren Zustand als Icon und Text. Alles andere sind kurze Reaktionen auf eine Eingabe (120–180 ms).

## Clevere Bedienelemente

1. **Testpult:** Kacheln mit Icon je Ereignis. Ein Tipp feuert, gedrückt halten öffnet Werte (Zuschauerzahl als Regler, Name). Das gibt es auch über ein sichtbares Regler-Icon.
2. **Weichen ziehen:** Regeln werden auf der Linie verschoben, mit Knöpfen als Ersatz.
3. **Satz-Baukasten:** Die Regel ist ein Satz aus Bausteinen. Ein Klick auf „ab 50 Zuschauern“ öffnet genau dort einen Regler, der zeigt, wie viele der letzten Raids gepasst hätten.
4. **Anteile als Weichenstellung:** Mehrere Ausgänge zeigen ihre Wahrscheinlichkeit als Dicke der Abzweigung. Gezogen wird direkt am Balken.
5. **Warum-Spur:** Jedes Ereignis im Strom lässt sich aufklappen und zeigt seinen Weg als Mini-Linie.
6. **Kontextleiste an der Ebene:** Im Editor schweben Ausrichten, Farbe, Schriftgröße und Bewegung direkt an der gewählten Ebene.
7. **Bewegung per Kachel:** Ein- und Ausgänge werden aus kleinen Vorschau-Kacheln gewählt, die beim Überfahren und bei Fokus vormachen, was sie tun.
8. **Schnellsuche:** Strg/Cmd+K über alles, mit Icons und Linienfarben.

## Grenzen des Entwurfs

- Pausieren und Überspringen fehlen, sie bekommen wie entschieden einen eigenen Entwurf.
- Der Prototyp ist Wegwerf-Material mit erfundenen Daten.
- „Wie viele der letzten Raids hätten gepasst“ (3) steht im Ergebnis von „Nur prüfen“, nicht an der einzelnen Bedingung.

## Prototyp

`docs/designs/mockups/stellwerk/index.html`, ohne Build, ohne Abhängigkeiten, läuft über `file://`.

| Datei | Inhalt |
|---|---|
| `index.html`, `core.css`, `core.js` | Rahmen, Farben, Icons, Zustand, Dialoge |
| `live.js`, `live.css` | Ort „Live“ |
| `rules.js`, `rules.css` | Ort „Regeln“ |
| `alerts.js`, `alerts.css` | Ort „Alerts“ mit Editor |
| `places.js`, `places.css` | Orte „Material“ und „Kanal“ |

### Schnittstelle `window.SW`

Klassische Skripte, geladen in der Reihenfolge `core.js`, `live.js`, `rules.js`, `alerts.js`, `places.js`, danach `SW.start()`.

- `SW.h(tag, props, ...children)` erzeugt ein Element. `props`: `class`, `style` (Objekt, auch `--var`), `on<Event>` (z. B. `onclick`), `dataset` (Objekt), sonst Attribute; `false`, `null` und `undefined` entfallen. Kinder: Knoten, Text, Listen. Nie `innerHTML` für Text.
- `SW.icon(name, size = 20)` liefert ein SVG mit `aria-hidden="true"`.
  Namen: `live rules alerts material channel raid heart star gift gem target train chat play stop replay search plus minus close check cross more grip up down left right copy trash edit undo redo eye eye-off lock unlock sliders volume volume-off image video text shape avatar wave mic list counter link plug obs twitch user users clock dice bolt webhook topfi none help warning upload filter align-left align-center-h align-right align-top align-center-v align-bottom zoom-fit layers home arrow-right`.
- `SW.EV[key] = { label, color, icon, unit, sample }` für die acht Schlüssel oben. `unit` ist der Name des Zahlenwerts („Zuschauer“, „Monate“, „Subs“, „Bits“, „Punkte“, „Stufe“) oder `null`.
- `SW.state`:
  - `rules: [{ id, ev, name, on, fixed, conds: [{ field: 'amount'|'user'|'text', op: 'min'|'max'|'is'|'has', value }], outs: [{ share, kind: 'alert'|'topfi'|'none', alert }], extras: [{ kind: 'counter'|'chat'|'obs'|'webhook', text }], pause }]`. `fixed: true` ist „Sonst“ und steht je Ereignis zuletzt. `value` ist bei `user` ein Array. `pause` in Sekunden.
  - `alerts: [{ id, name, ev, duration, layers: [{ id, type: 'text'|'avatar'|'shape'|'image'|'wave', name, text, x, y, w, h, size, color, fill, radius, align, hidden, locked, in: { kind, delay, dur }, out: { kind, dur } }] }]`. Maße in Prozent des Rahmens (16:9), `size` in Prozent der Rahmenhöhe, Zeiten in ms, `kind`: `fade slide-up slide-left zoom pop none`.
  - `events: [{ id, ev, user, amount, text, at, test, trace: [{ rule, ok, why }], rule, out }]`, neuestes zuerst.
  - `counters: [{ id, name, value, goal, icon, color }]`, `media: [{ id, name, kind: 'image'|'sound'|'video', size, seconds, usedBy: [alertId], hue }]`, `lists: [{ id, name, members: [] }]`.
  - `setup: { twitch, overlay, tested }` (Booleans), `dirty: Set`.
- `SW.evaluate(ev, { user, amount, text })` liefert `{ trace, rule, out }`, ohne Nebenwirkung, und prüft den Entwurf. Ausgeschaltete Regeln werden übersprungen. Die Sperrliste gilt zentral (`SW.isBlocked`), auch ohne Bedingung: Chat wird verworfen, Alerts spielen neutral, Topfi bekommt nichts.
- `SW.fire(ev, values = {}, { test = true } = {})` wertet aus, legt das Ereignis an, meldet `event` und gibt eine Kopie zurück. Ein Test prüft den **gespeicherten** Stand, weil das Overlay nur diesen kennt; den Entwurf prüft „Nur prüfen“.
- `SW.on(name, fn)` gibt eine Abmeldefunktion zurück. Namen: `event`, `change`. `SW.changed(area)` markiert ungespeichert und meldet `change`. `SW.save()`, `SW.discard()`.
- `SW.go(place, params = {})` setzt den Hash (`#rules?ev=raid&rule=3`). `SW.params()` liest ihn.
- `SW.place(key, { title, render(root, params) })` meldet einen Ort an. `render` füllt `root` und darf eine Aufräumfunktion zurückgeben. Bei Wechsel von Ort oder Parametern wird neu gerendert.
- `SW.toast(text, { icon, action, onAction })`, `SW.dialog({ title, body, actions: [{ label, primary, danger, run }] })`, `SW.popover(anchor, content, { label })` gibt eine Schließfunktion zurück. `SW.menu(anchor, [{ icon, label, run, danger, disabled }])`.
- `SW.stage(alertId, { values, play = false, loop = false })` liefert das skalierende Element mit dem gezeichneten Alert. Es ist der eine Zeichner für Editor, Galerie, Szene und Live. Es füllt die Breite seines Behälters. Platzhalter `{name}`, `{amount}` und `{message}` werden ersetzt.
- `SW.time(date)` als `HH:MM`, `SW.num(n)` deutsch formatiert.

### Gemeinsame CSS-Klassen aus `core.css`

`.btn`, `.btn-primary`, `.btn-quiet`, `.btn-danger`, `.icon-btn`, `.panel`, `.panel-head`, `.chip`, `.field` (Label über Eingabe), `.seg` (Segmentwahl mit `aria-pressed`), `.switch` (`role="switch"`), `.range`, `.badge-ev` (runde Marke mit Linienfarbe), `.place-head`, `.muted`, `.mono`, `.sr-only`. `[data-ev="raid"]` setzt `--ev` auf die Linienfarbe. Ansichten setzen vor eigene Klassen ein Kürzel: `lv-`, `rl-`, `al-`, `pl-`.

## Abdeckung: jede heutige Funktion hat einen Platz

Verbindlich für Runde 2 des Prototyps. „Neu“ heißt: war in Runde 1 noch nicht enthalten.

| Bereich heute | Platz im Stellwerk | Neu in Runde 2 |
|---|---|---|
| Regeln | Regeln: Linienplan, Linie, Werkbank | Alle Ereignisarten über Gleise, Vorlagen, Uhrzeit/Wochentag/Liste/Kombination als Bedingung, Pause für alle oder je Zuschauer, „Wenn mehrere Alerts warten“, Nachricht des Zuschauers, Topfi mit Ersatz-Alert, „auch für verschenkte Subs“, Ausgang erzwingen, Aktionen wirklich ausführen |
| Alerts | Alerts: Galerie und Editor | Medienwahl mit mehreren Medien, Sound und Lautstärke, Stimme mit Text und KI-Text, Normal/Neutral, Ebeneneffekte, Dauer nach Medium, Bausteine, Schrift/Kontur/Schatten |
| Szene | Alerts, Reiter „Szene“ | Format und eigene Größe, Hintergrund, An Inhalt anpassen, Topfi-Platzierung, Overlay-URL kopieren |
| Listen | Material, Reiter „Listen“ | Sperrliste mit Sperrbegriffen, Geschenke-Absender und anonyme Geschenke, Suche, „Benutzt von“ |
| Zähler | Live und Material | Ziel-Link für OBS, Zurücksetzen, „Benutzt von“ |
| Medien | Material, Reiter „Medien“ | Video zuschneiden, Grenzen für Datei und Anzahl, Papierkorb nach #180 |
| Stimme | Material, Reiter „Stimme“ | Standardstimme, Testsatz |
| Topfi | Kanal, Reiter „Topfi“ | Zugangsdaten, Delegation, Untertitel, Vorschaubild, Verbindung prüfen, letzte Delegation |
| Verbindung und Status | Kanal, Reiter „Verbindung“ | Abos, Synchronisierung, neu autorisieren, Ziel-URL, Grenzen für Warteschlange und Chat |
| Event-Log | Live, Ansicht „Ereignisse“ | Eigene Vollansicht mit allen Filtern, Zeitraum, Rohdaten, Abspielverlauf, Aktionen, erneut abspielen |
| Kanalübersicht | Kanalmenü im Kopf | Kanal wechseln, fremder Kanal, Kanal hinzufügen (Super-Admin), Abmelden |
| Querschnitt | Rahmen | Konflikt beim Speichern, Laden, Fehler und leere Zustände |

### Ereignisfamilien und Gleise

Eine Linie ist eine Familie. Hat sie mehrere Ereignisarten, liegt jede auf einem eigenen Gleis mit eigenen Regeln und eigenem „Sonst“.

| Familie | Gleise (Schlüssel) |
|---|---|
| Raid | `raid` |
| Follower | `follow` Neuer Follower, `wave` Follow-Welle |
| Sub | `sub`, **eine** gemeinsame Regelliste für neue Subs und Resubs wie heute. `resub` gibt es nur als Ereignisart in „Ereignisse“ und beim Testen |
| Verschenkte Subs | `gift` |
| Bits | `bits` Bits, `cheer` Cheer |
| Kanalpunkte | `points` |
| Hype Train | `hype` gestartet, `hyperun` läuft, `hypeend` beendet |
| Chatnachricht | `chat` |
| Shoutout | `shoutout` gestartet, `shoutoutin` erhalten. Farbe `#f2dc6b`, Icon `megaphone` |
| Stream | keine Linie, denn dafür gibt es keine Regeln. `online` und `offline` erscheinen nur in „Ereignisse“. Farbe `#e8eee9`, Icon `live` |

Die Follow-Welle zählt nur Follows ohne eigenen Alert, also ab dem Follow über der Schwelle (Spec 5.7 Nr. 5).

### Schnittstelle, Ergänzung

- `SW.EV` enthält alle Schlüssel, jeder mit `family`. Gleise erben Farbe und Icon. `SW.FAMILIES = [{ key, label, kinds: [Schlüssel] }]` in der Reihenfolge oben. `[data-ev]` gilt für alle Schlüssel.
- Regel zusätzlich: `scope: 'all'|'user'`, `priority: 'normal'|'first'`, `viewerText: 'alert'|'always'|'never'`, `gifts: boolean` (nur `sub`). `conds.field` zusätzlich `time` (`{ from, to, days }`), `list` (`{ list }`), `combo` (`{ count, minutes }`), `category`. Ausgang `topfi` zusätzlich `fallback` (Alert-ID) und `busy: 'wait'|'fallback'`.
- Alert zusätzlich: `sound` (Medien-ID oder `null`), `volume` (0–100), `voice: { on, text, readMessage, ai, prompt }`, `durationMode: 'fixed'|'media'`, `media: [Medien-ID]`, `box: { x, y, w }`. Ebene zusätzlich: `states: ['normal','neutral']`, `effect`, `font`, `outline`, `shadow`, `maxLines`.
- `SW.stage(…, { state: 'normal'|'neutral' })`.
- `SW.state` zusätzlich: `channels: [{ id, name, role, status }]`, `channel`, `scene: { format, w, h, background, topfi: { x, y, w } }`, `blockTerms`, `giftSender`, `hideAnonymous`, `voice: { id, sample }`, `topfi: { configured, enabled, subtitles, image, lastCheck, lastRun }`, `limits: { queue, chat }`, `subscriptions: { active, total, sync }`, `trash`, `team`. Alles davon ist speicher- und verwerfbar.
- Ereignis zusätzlich: `history: [{ at, state }]`, `actions: [{ label, state }]`, `payload`.
- `SW.go` und die Schnellsuche nutzen `#alerts?id=…`, `#alerts?tab=scene`, `#material?tab=medien|zaehler|listen|stimme`, `#channel?tab=verbindung|topfi|team` und `#live?view=log&event=…`.
- `SW.conflict(area)` zeigt den Konfliktdialog, `SW.demo` (`'normal'|'loading'|'error'|'empty'|'conflict'`) schaltet Zustände über das Menü „Entwurf“ im Kopf um und meldet `change`.

## Muss auch voll bedienbar bleiben

Vorgabe vom 2026-12-25: Mehr Inhalt darf die Oberfläche nicht brechen. Jede Ansicht wird gegen drei Füllstände geprüft.

| Was | Üblich | Voll (normaler Gebrauch) | Technische Grenze |
|---|---|---|---|
| Bedingungen je Regel | 1–2 | 5 | 12, bei Sub 13 |
| Ausgänge je Regel | 1–3 | 20 (Anzeige) | 8 anlegbar; Server 10 |
| Zusatzaktionen je Ausgang | 0–2 | 4 | 8 |
| Regeln je Ereignisart | 1–4 | 15 | 100 |
| Alternative Medien je Alert | 1–3 | 20 | 100 |
| Ebenen je Alert | 5 | 12 | 24 |
| Alerts | 6 | 30 | 100 |
| Medien | 10 | 60 | 100 |
| Listen / Mitglieder | 3 / 20 | 15 / 500 | 100 / 5.000 |
| Zähler | 4 | 15 | – |
| Namen | 15 Zeichen | 40 Zeichen ohne Leerzeichen | 80 |

Regeln dafür:

1. **Große Elemente gelten für das Gewählte, nicht für alle.** Nur Ausgewähltes ist groß, der Rest wird eine kompakte Zeile. Eine Bühnenvorschau gibt es einmal je Ansicht, nicht einmal je Eintrag.
2. **Dichte passt sich an.** Bis etwa vier Einträge großzügig, darüber automatisch kompakt. Der Wechsel hängt an der Menge, nicht an einem Schalter.
3. **Aktionen bleiben erreichbar.** Hinzufügen, Suchen, Testen und Speichern stehen fest über der Liste oder im Rahmen, nie am Ende einer wachsenden Liste.
4. **Lange Listen haben Suche und Mehrfachauswahl.** Ab 8 Einträgen erscheint die Suche an einem reservierten Platz. Medien und Mitglieder lassen sich gesammelt hinzufügen, entfernen und sortieren.
5. **Viele Bedingungen bleiben lesbar.** Im Satz steht jede auf eigener Zeile mit „und“. In Übersichten stehen die ersten zwei, danach „+3“, das alle nennt.
6. **Der Linienplan bricht um.** Passen Weichen nicht in die Zeile, zeigt die Linie die ersten, dann eine Sammelweiche „+11 Regeln“ und „Sonst“. Beschriftungen überlappen nie.
7. **Kein verschachteltes Scrollen in einer Karte.** Höchstens eine Liste je Arbeitsfläche scrollt selbst, mit sichtbarem Hinweis, dass es weitergeht.
8. **Lange Namen werden gekürzt**, der volle Name erscheint bei Hover und Fokus. Knöpfe verlieren dadurch nie ihren Platz.
9. **Tempo:** Listen über 50 Einträge laden stückweise nach. Vorschaubilder entstehen erst, wenn sie sichtbar werden.

Zum Prüfen hat das Menü „Entwurf“ zusätzlich „Voll“ (`SW.demo = 'full'`) und „Grenze“ (`'max'`). Beide füllen den Zustand nach der Tabelle, und zwar gezielt: Raid bekommt die vielen Regeln, eine davon alle Bedingungen und Ausgänge, ein Alert alle Medien und Ebenen. Über die Adresse geht es mit `?demo=full` vor dem Hash.

## Offene Tickets im Entwurf

Vorgabe vom 2026-12-25: Geplantes, das noch nicht umgesetzt ist, gehört in den Entwurf. Fachlich gelten die Tickets und `docs/designs/aenderungsverlauf.md` (Branch `feat/verlauf-rueckfallstand`), hier steht nur der Platz in der Oberfläche.

| Ticket | Im Stellwerk |
|---|---|
| #180 Änderungsverlauf | Eigene Ansicht **„Änderungen“** (`#changes`), aus jedem Ort über den Eintrag unten in der Leiste erreichbar (Handy: Uhr-Icon im Kopf und Kanalmenü). Zeigt wer, wann, was; „Zurücksetzen“ und „Zurückholen“; Mehrfachauswahl mit Prüfansicht |
| #180 Papierkorb | Material, Medien: eigene Ansicht „Papierkorb“ mit Restzeit, zählt zum Speicher. 30 Tage, danach endgültig weg |
| #180 Rückgängig | Jeder Toast nach dem Löschen trägt „Rückgängig“. Er wirkt wie „Zurückholen“ am zugehörigen Eintrag |
| #186 Verwendete Alerts löschen | Eigene Warnansicht mit allen betroffenen Regeln, für einen oder mehrere Alerts. Umstellen und Löschen in einem Schritt |
| #185 Ablauf im Alert | Ebene: „Start“ (Sofort / Nach der Sprachausgabe) und „Ende“ (Am Schluss / Mit der Sprachausgabe). Die Zeitleiste zeigt die echte Reihenfolge |
| #184, #187 | „Mehr einstellen“ mit klaren Bezeichnungen, dazu „Eigener Text für diese Regel“ |
| #13 Effekte | Effekt-Kacheln im Editor |
| #183, #191 | Medium fehlt oder Upload abgebrochen: klarer Zustand mit „Erneut hochladen“ oder „Ersetzen“ |

„Verlauf“ heißt künftig **„Ereignisse“**, damit es nicht mit „Änderungen“ verwechselt wird: Ereignisse kommen von Twitch, Änderungen vom Team. Beide Ansichten verlinken aufeinander.

**Stream läuft:** Der Status steht an jedem Ort neben dem Kanalnamen. Vor Speichern, Testen, Löschen und Zurückholen fragt `SW.whenLive` genau einmal nach, für alle Rollen; gesperrt wird nichts. Das gilt auch für sofort Gespeichertes und bei unbekanntem Live-Status. Zählerstände (plus, minus) fragen nicht, weil während des Streams gezählt wird; ebenso Listen ohne Wirkung. Wo Löschen ohnehin eine Rückfrage hat, ist der Stream-Hinweis Teil davon. Ungespeicherte Änderungen bleiben bei ihrem Kanal: Vor dem Kanalwechsel wird gespeichert oder verworfen.

**Neu, braucht den Server:** Die Kanalliste zeigt bei laufendem Stream „Stream läuft seit …“. `src/directory.ts` liefert dafür heute keine Daten.

**Leisten-Menü:** Beim Überfahren (oder mit Pfeil rechts) öffnet jeder Leisteneintrag ein Menü, das direkt zu den Unterseiten führt: Linien mit Regelzahl, zuletzt geänderte Alerts, Reiter von Material, Kanal und Änderungen. Ein Klick auf den Eintrag geht wie bisher zum Ort; bei Touch und auf dem Handy gibt es kein Menü.

### Schnittstelle, Änderungen

- `SW.state.changes: [{ id, at, who, role: 'owner'|'manager'|'admin'|'system', action: 'delete'|'update'|'create'|'restore'|'order'|'import', items: [{ kind, name, ev, fields: [{ label, before, after }] }], result: 'full'|'partial'|'none', reasons: [Text], daysLeft }]`, neueste zuerst. `kind`: `alert rule list member counter media scene voice topfi config access`.
- `SW.record(entry, undo)` ergänzt Zeit und „Du“, legt den Eintrag an, meldet `change` und gibt die ID zurück. `undo` ist die Funktion, die den Stand davor herstellt.
- `SW.restore(id)` führt `undo` aus, legt einen Eintrag `restore` an und zeigt den Toast.
- `SW.removed(text, entry, undo)` = `record` plus Toast mit „Rückgängig“. Alle Orte nutzen das für jedes Löschen.
- Medien haben `trashedAt` (oder `null`) und `missing`. Regeln haben `ownText`. Ebenen haben `start: 'now'|'after-voice'` und `end: 'finish'|'with-voice'`.
- `changes.js` und `changes.css` melden den Ort `changes` an, eigenes Kürzel `ch-`.

## Nichts fällt weg

Vorgabe vom 2026-12-25: Keine heutige Option oder Einstellung darf verschwinden, auch keine seltene. Das gilt für Felder, alle Auswahlwerte, Grenzwerte, Hinweise zu Sperren, Tastenkürzel und Links.

- Selten Genutztes darf hinter „Mehr“ liegen. Es zeigt dort an, wenn es vom Standard abweicht, und ist über die Schnellsuche zu finden.
- Zusammenlegen und Umbenennen ist erlaubt, wenn jeder bisherige Wert weiter einstellbar ist.
- Bestehende Werte, die ein neues Bedienelement nicht abbilden kann (krumme Zahlen, Werte außerhalb eines Reglers), bleiben sichtbar und unverändert. Neben jedem Regler steht deshalb ein Zahlenfeld mit der echten Grenze.
- Maßgeblich ist die Prüfliste [ui-konzept-pruefliste.md](ui-konzept-pruefliste.md). Sie entsteht aus dem Code, nicht aus dem Prototyp. Jede Zeile nennt den neuen Platz oder gilt als offen.
- Was sich nach Meinung des Entwurfs streichen ließe, wird vorgeschlagen und nie einfach weggelassen.

## Zielgröße: breit, aber flach

Wichtigste Prüfgröße ist **1519 × 739 CSS-px**: ein 4K-Bildschirm bei 250 % Skalierung, auf dem das Dashboard täglich genutzt wird. Das Fenster ist breit, aber niedrig. 1440 × 900 ist nur die zweite Größe.

| Größe | Wofür |
|---|---|
| **1519 × 739** | Hauptziel |
| 1440 × 900, 1280 × 560 | übliche Laptops, halbhohe Fenster |
| 800 × 740 | schmales Fenster neben OBS |
| 390 × 844, 360 × 740 | Handy |

Regeln bei Fensterhöhen bis 800 px:

1. **Breite nutzen, Höhe sparen.** Was zusammengehört, steht nebeneinander statt untereinander. Kopfzeile höchstens 56 px, Ortstitel und Werkzeuge in einer Zeile, zusammen höchstens 48 px.
2. **Ohne Scrollen sichtbar:** Live mit Bühne, Testpult und mindestens fünf Ereignissen. Beim Linienplan alle Familien, dafür rücken die Linien auf höchstens 54 px Abstand zusammen und Gleise einer Familie sind eingeklappt. In der Linie der ganze Satz der gewählten Regel mit bis zu drei Bedingungen. Im Editor die Leinwand mit mindestens 560 px Breite.
3. **Der Editor scrollt nie als Seite.** Die Zeitleiste ist niedriger und einklappbar, die Einfügeleiste kompakt, die Leinwand bekommt den gewonnenen Platz. Die Kontextleiste verdeckt den Alert nicht.
4. **Listen dürfen mit der Seite scrollen.** Ihre Werkzeuge bleiben dabei stehen und nehmen höchstens 56 px ein. Eine fast leere Ansicht scrollt gar nicht.
5. **Dialoge und Popover** passen samt Knöpfen in 739 px Höhe.
6. **Schrift wird nicht kleiner.** Gespart wird an Abständen, Doppelungen und Vorschaugrößen. Nebentext bleibt bei mindestens 12 px, denn der Bildschirm steht weiter weg.

### Bedingungen kommen aus dem Katalog

Der Baukasten bietet jedes Feld, jeden Operator und jeden Auswahlwert an, den `src/shared/catalog.ts` für die Ereignisart kennt. Der Prototyp führt dafür `SW.FIELDS[ev] = [{ field, label, type, group, ops, values, unit }]` und `SW.OPS[op] = Text`. Eine Bedingung ist `{ field, op, value }` mit diesen Schlüsseln. Häufige Felder stehen als Kacheln vorn, alle übrigen dahinter mit Suche. Je Feldtyp gibt es genau ein passendes Bedienelement: Zahl, Zahlenbereich, Text, mehrere Werte als Chips, Auswahl, Ja/Nein, Liste, Zeitraum, Uhrzeit mit Wochentagen, Kombination.

## Sonderzustände bleiben auffällig

Vorgabe vom 2026-12-25: Was heute bewusst hervorgehoben ist, bleibt mindestens so auffällig.

**Fremder Kanal** (nach `DESIGN.md`, „Die Fremdkanal-Regel“):

- Der ganze Kopf ist blau, mit `foreign-bg` als Fläche und `foreign` als Unterkante, in jedem Ort und jeder Fenstergröße. Blau als Kopffläche heißt nur das. Auf dem Handy trägt auch die untere Leiste die blaue Kante.
- Im Kopf stehen „Fremder Kanal · du bist Manager“, der Kanalname größer als sonst und der Knopf „Zu deinem Kanal“, schmal „Zurück“. Der Knopf fehlt nur, wenn es keinen eigenen Kanal gibt, der sich öffnen lässt.
- Fremd entscheidet das **angemeldete Konto**, nicht die Rolle. Auch für Super-Admins ist jeder andere Kanal fremd. Im eigenen Kanal steht „Dein Kanal“.
- Der Browser-Titel beginnt mit „Fremd: “.
- Beim Testen in einem fremden Kanal nennt der Testknopf den Kanal: „In Nordlicht testen“. Das ist neu und ein Vorschlag.

**Weitere Zustände, die sichtbar bleiben:** eingeladener, noch nicht autorisierter Kanal (Hinweis über allen Orten); gesperrter und nicht gefundener Kanal; Overlay getrennt, veraltet, wird geprüft, nicht verfügbar; „Live seit“; Konflikt durch gleichzeitige Änderung mit „Neu laden“; Schutz vor dem Verlassen mit offenen Änderungen; abgelaufene Anmeldung.

Im Prototyp lässt sich jeder dieser Zustände über den Knopf „Entwurf“ einschalten.

## Kein Baukasten-Look

Kritik vom 2026-12-25: Material und Kanal wirken wie von einer KI zusammengesteckt, die Zähler sehen nicht gut aus, Knöpfe mit angehängtem Pfeil sind typisch dafür. Gilt für alle Orte.

**Verboten**

1. **Pfeile an Knöpfen.** Kein Chevron und kein Pfeil neben einer Beschriftung, weder nach unten noch zur Seite. Was sich öffnet, sagt der Text („Art wählen“, „3 Arten“), dazu `aria-haspopup` und `aria-expanded`. „Zurück“ ist nur Text. Pfeile gibt es allein beim Blättern und beim Verschieben. Native Auswahlfelder behalten ihr Systemzeichen, bis vier Werte stehen aber offen als Umschalter da.
2. **Icon vor jeder Beschriftung.** Ein Icon steht nur, wenn es etwas unterscheidet: Ereignisart, Medienart, Status, Ort in der Leiste. „Zurücksetzen“, „Löschen“, „Anlegen“, „Suchen“ kommen ohne aus.
3. **Kartenraster für alles.** Gleiche Dinge, die man vergleicht, sind Zeilen mit gemeinsamen Spalten. Karten nur, wo das Bild die Information ist. Nie Kästen in Kästen.
4. **Dieselben Knöpfe in jedem Eintrag.** Eine Zeile trägt höchstens die eine häufige Aktion. Der Rest steht im Detail des gewählten Eintrags und in der Sammelauswahl.
5. **Kennzahlen-Kacheln, Warnkästen mit gelbem Rahmen, runde Symbolflächen** ohne Funktion.
6. **Erfundene Füllnamen**, die nichts bedeuten. Beispieldaten sind so, wie ein Kanal sie anlegen würde.

**Zähler: was der Stream zeigt.** Ein Zähler ist eine Zahl, die Zuschauer als Zielleiste sehen. Links stehen die Zähler als Zeilen: Name, Wert groß in Ziffern gleicher Breite, minus und plus, daneben die Strecke vom Start zum Ziel als Linie in der Farbe des speisenden Ereignisses, mit dem Ziel als Endstation. Ohne Ziel gibt es keine Strecke. Rechts steht der gewählte Zähler, oben die Zielleiste so, wie sie in OBS aussieht. Darunter Wert setzen, Ziel, welche Regel wie viel zählt, Link, Zurücksetzen, Löschen.

**Listen: was die Mitgliedschaft bewirkt.** Eine Liste ist eine Gruppe von Zuschauern, die Regeln abfragen. Allein tut sie nichts. Deshalb steht bei jeder Liste zuerst ihre Wirkung als Satz aus den Regeln: „Raid von jemandem aus dieser Liste spielt Geschenkregen.“ Ohne Regel: „Noch ohne Wirkung. Keine Regel fragt diese Liste ab.“ mit „Regel anlegen“. Die Sperrliste erklärt ihre feste Wirkung, so wie der Code sie umsetzt. Eine Liste, die eine Regel abfragt, lässt sich nicht löschen; der Dialog nennt die Regeln. Beispiele: Stammgäste, Befreundete Streamer, Mods, Bots, Geburtstag heute, Sperrliste.

**Medien: Kontaktbogen.** Bilder und Videos als dichter Bogen aus reinen Vorschauen, Name darunter, sonst nichts. Töne als Zeilen mit Wellenform, denn ein Ton hat kein Bild. Auswahl zeigt rechts Vorschau, Verwendung, Schnitt, Umbenennen, Löschen. Unbenutzt und Speicher stehen als eine Zeile Text mit „Zeigen“, nicht als Kasten.

**Kanal: die Strecke vom Ereignis bis ins Bild.** Eine Linie mit den Stationen Twitch, Alertwerk, OBS, daneben der Abzweig Topfi. Steht alles, ist sie durchgezogen und ruhig. Fehlt etwas, ist sie genau an dieser Stelle unterbrochen, und dort stehen Grund und Lösung. Darunter schlichte Zeilen für URLs, Abos und Grenzen, ohne Kästen.

**Ausgewählt** heißt: ruhig gefüllte Fläche (`--picked`) mit kräftigerer heller Schrift, sonst nichts, also keine gelbe Linie, kein Bogen, kein Seitenstreifen, kein gelber Rahmen und keine Unterstreichung; Gelb bleibt der einen Hauptaktion, dem aktiven Ort in der Navigation und echten Warnungen vorbehalten. Der gelbe Ring zeigt nur den Tastaturfokus, und Anfasser auf der Zeichenfläche in Editor und Szene behalten ihren Rahmen, weil sie eine Funktion haben.

**Probe:** Würde die Ansicht genauso in einer Buchhaltungssoftware stehen können, ist sie falsch.

## Gestaltungsregeln

- Gefüllte Fläche nur für das Ausgewählte und die eine Hauptaktion; alles andere ist Text, Linie und Abstand.
- Zwei Radien: `--r-ctl` 8 px für Bedienelemente, `--r-panel` 12 px für Flächen.
- Kreise nur für Profilbilder (auch Initialen), Stationen und Weichen samt Endpunkt einer Zählerlinie, Schalter und Reglerknöpfe. Inhalte der Bühne (Topfi, Alert-Ebenen) folgen dem Alert, nicht der Oberfläche.
- Alleinstehende Textaktionen sind unterstrichen, nicht aber in Werkzeugleisten, Menüs und Dialogfüßen.

## Vor der Umsetzung entscheiden

| Entscheidung | Empfohlene Festlegung |
|---|---|
| **Speichermodell** | Verbindlich festlegen, was Entwurf ist, was sofort gilt und was gemeinsam gespeichert wird. Alert und abhängige Regeln ändern sich in einem Vorgang. |
| **Ereignisverlauf** | Festlegen, was an einem vergangenen Ereignis unveränderlich bleibt, einschließlich Regelstand und Vergleichswerten. |
| **Rückgängig und Konflikte** | Versionen je Objekt, eindeutige IDs, umkehrbare Änderungen und festes Verhalten, wenn inzwischen jemand anderes gespeichert hat. |
| **Editor und Szene** | Ein Geometrie- und Zeitmodell. Auge und Schloss sind Editorzustände und gehören nicht in den veröffentlichten Alert; ob sie im Browser oder am Server liegen, ist offen, ebenso das Auge in der Szene. |
| **Informationsarchitektur** | Der Linienplan bleibt Kernelement. Die Streckenmetapher steht nur dort, wo sie Reihenfolge, Wirkung oder Fehlerort sofort verständlich macht. |
| **Abnahmekriterien** | Konkrete Aufgaben für 1519 × 739 und Handy: fünf Bedingungen, 20 Medien, lange Namen, Tastatur, Konflikt, Kanalwechsel und genau eine Live-Rückfrage. |

## Braucht Erweiterungen am Server

Am Code in `src/` geprüft, Stand 2026-12-25, vor dem Umbau. Ein Teil davon ist inzwischen gebaut, etwa Zählerwert setzen, Medien-Papierkorb, Live-Stand in der Kanalliste und Alert-Löschen mit Regeln.

| Was | Wo im Entwurf | Was fehlt |
|---|---|---|
| Zählerwert setzen, plus und minus | Live, Material „Zähler“ | Ändern lassen sich nur Name und Ziel, dazu Zurücksetzen. |
| Zähler oben anheften | Live „Alle Zähler“ | Kein Feld; alternativ nur im Browser merken. |
| Änderungsverlauf | „Änderungen“, Team „Letzte Änderung“, „Kurz davor geändert“, „Frühere Stände“ | „Änderungen“ ist gebaut, mit Filtern nach Name, Person und Zeitraum am Server. Für die übrigen drei Stellen fehlen Routen. |
| Rückgängig und Zurückholen | Toasts, „Änderungen“ | Gebaut. |
| Papierkorb für Medien | Material „Medien“ | Gebaut. |
| Datei eines fehlenden Mediums ersetzen | Material „Medien“, Medienliste eines Alerts | Gebaut (`POST /media/<id>/file`). |
| „Stream läuft seit“ in der Kanalliste | Kanalübersicht | `src/directory.ts` liefert keinen Live-Stand; nur der Status des geöffneten Kanals hat ihn. |
| Entscheidung je Ereignis vollständig | „Ereignisse“, Warum-Spur | Gebaut: Kennung und Stand der Regel sowie die Vergleichswerte stehen in der Spur, ohne Schemaänderung. Vergleichswerte zu Twitch-Nutzern (ID, Login, Name) werden nicht gespeichert, Listen nur mit ihrer Nummer. Ältere Ereignisse zeigen „Regel nicht eindeutig“. |
| Entwurf prüfen | Werkbank „Nur prüfen“ | Gebaut: `POST /rules/{id}/preview` und `POST /rules/preview` nehmen einen Entwurf. |
| „Wie viele hätten gepasst“ | Werkbank, Prüfergebnis | Gebaut über die letzten 200 echten Ereignisse, nur Bedingungen. Nicht Nachrechenbares zählt als „nicht prüfbar“. |
| Zeitleiste über den Ereignissen | „Ereignisse“ | Gebaut: `GET /events/timeline` zählt in 48 Abschnitten mit den Filtern der Liste. Ein Klick wählt einen Abschnitt; mehrere am Stück ziehen wie im Entwurf geht nicht, dafür gibt es den eigenen Zeitraum. Vor dem ältesten gespeicherten Ereignis zählt sie nicht und sagt „gespeichert ab …“. |
| Alerts löschen und Regeln in einem Schritt umstellen (#186) | Alerts, Warnansicht | Verwendete Alerts lehnt der Server ab (`in_use`); kein gemeinsamer Vorgang. |
| Start und Ende einer Ebene zur Sprachausgabe (#185) | Alert-Editor | Kein Feld im Kompositions-Schema. |
| Anmeldefehler als Seite (C-51) | Anmeldung bei Twitch | Fehler kommen als rohes JSON (`{"error": …}`). |

## Server kann es, Oberfläche bewusst nicht

So entschieden; der Entwurf zeigt vorhandene Werte höchstens an.

- Discord-Ziele anlegen, ändern und entfernen (C-53). Ohne Ziel bleibt die Discord-Aktion gesperrt.
- Regelbedingungen, die nur der Server kennt (Rolle, Kontoalter, Kategorie, gleiches Spiel).
- Chat-Antwort: KI-Modus, Zeichenzahl, Antwort auf den Auslöser.
- OBS: Rückkehr-Szene und Wartezeit.

## Vorgaben für die Umsetzung

### Abnahmefälle

- Eine bisher stumme Regel ändern: alle anderen Regeln bleiben vor und nach dem Speichern gleich.
- Rückgängig nach einem Kanalwechsel ändert nie den anderen Kanal.
- Liste löschen, die nur noch die gespeicherte Regel benutzt: wird abgelehnt (`src/channel/admin.ts`).
- Konflikt bei zusammengehörigen Änderungen (Alert und Regeln, Alert und Szene): beides wird gemeinsam neu geladen oder gemeinsam gespeichert.
- Rückgängig behält Änderungen, die dazwischen entstanden sind.
- Wiederholen nach Ändern oder Löschen des Alerts und nach Sperren des Nutzers: es gelten die gespeicherte Szene und die aktuellen Sperren.
- Import bei wartendem Alert: abgelehnt mit `channel_busy`, nichts ändert sich (`src/channel/admin.ts`).
- Import mit offenen Entwürfen: vorher ist klar, welcher Stand gesichert wird und was verloren geht.

### Wo der Entwurf vom Server abweicht

- Exportformat: maßgeblich sind `event_type`, `conditions`, `choices` und `doc`, nicht die Kurznamen des Entwurfs (`src/channel/admin.ts`, `src/channel/config-transfer.ts`).
- Session-Zähler gelten für die laufende Stream-Sitzung; der Entwurf rechnet pauschal sechs Stunden (`src/channel/evaluation.ts`).
- Sprachzeit: die Anzeige dauert mindestens bis Sprachstart plus Sprachlänge plus 2 s (`src/shared/compose.ts`).
- Adresse erneuern: 403, 409 `channel_not_active`, 503 `link_signing_unavailable` fehlen (`src/index.ts`).
- Topfi: Test 400, 403, 409 fehlen; die Verbindungsprüfung mit 429 ist abgebildet (`src/index.ts`, `src/channel/topfi.ts`).
- Sperren und Freigeben: 404 `channel_not_found` und 503 `directory_unavailable` fehlen (`src/index.ts`).

### Server kann es, nicht übernommen

| Funktion | Einschätzung |
|---|---|
| Test mit vollständigen Ereignisdaten (`src/index.ts`) | Nützlich für Sub- und Geschenkfälle; später als erweiterte Eingabe. |
| Neun und zehn Ausgänge je Regel (`src/rules.ts`) | Selten; aber vorhandene Regeln damit müssen bearbeitbar bleiben, der Entwurf endet bei acht. |
| Test-Regeln für alle Regelberechtigten (`src/shared/types.ts`) | Kleiner Nutzen; bleibt beim Super-Admin. |
| `max_chars` für feste Chat-Antworten (`src/rules.ts`) | Klein; Vorgabe 200 reicht meist. |
| Breite und Höhe der Medien (`src/channel/admin.ts`) | Wäre eine billige Hilfe bei der Medienwahl. |
| Topfi-Status gesperrter Kanäle für den Super-Admin (`src/index.ts`) | Nur zur Fehlersuche; ohne Oberfläche vertretbar. |
