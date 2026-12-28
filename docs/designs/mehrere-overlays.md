# Mehrere Overlays je Kanal

Vorschlag für #271 unter dem Epic #264, noch nicht freigegeben. Er baut auf [widgets-und-hot-words.md](widgets-und-hot-words.md) auf, ergänzt [alertwerk-spec.md](alertwerk-spec.md) (2.3, 7.5, 7.6, 10) und beschreibt Verhalten und Verträge, keinen Code.

Herkunft der Aussagen: **(N)** vom Nutzer entschieden (Issue oder Epic), **(F)** Festlegung dieses Entwurfs, **(U)** ungeprüft. Was nichts trägt, folgt aus dem Bestand.

## Das musst du entscheiden

1. **Sollen weitere Overlays nur Widgets zeigen, während Alerts und Topfi im bisherigen Overlay bleiben?**
   Empfehlung: ja. In OBS legst du das bisherige Overlay in jede Szene, in der Alerts kommen sollen, und dazu je Szene ein weiteres mit den passenden Widgets. Alerts, die in „Pause“ an einer anderen Stelle oder in einer anderen Größe stehen als in „Im Spiel“, gehen damit nicht. Sie würden für jeden Alert einen Platz je Overlay und eine neue Regel für den Ton verlangen, also ein Mehrfaches an Arbeit und ein Risiko für die Alerts, die heute laufen.
2. **Soll „Einblenden“ ein Widget überall einschalten, wo es liegt?**
   Empfehlung: ja, ein Schalter je Widget wie heute. Was die Zuschauer sehen, entscheidet dann die OBS-Szene. Ein eigener Schalter je Overlay hieße mehr Klicks im Stream, und `!hotwords` im Chat wüsste nicht, welches Overlay gemeint ist.
3. **Behalten Ziel und Zähler ihren eigenen Link?**
   Empfehlung: ja, vorerst. Du kannst diese Quelle in OBS schon heute in jede Szene legen. Sie in ein Overlay aufzunehmen hieße, eine neue Widget-Art zu bauen; das wäre ein eigenes Ticket.
4. **Dürfen Manager weitere Overlays anlegen, aber nicht löschen und keine neue Adresse erzeugen?**
   Empfehlung: ja. Neue Adressen darf schon heute nur der Besitzer erzeugen, und Löschen macht eine Adresse genauso ungültig. Dürften Manager alles, könnte ein falscher Klick mitten im Stream eine OBS-Quelle leeren.

## Ziel und Nicht-Ziele

Ein Kanal kann mehrere Overlays anlegen, jedes mit eigenem Link, und für jedes festlegen, was darin liegt **(N)**.

Nicht-Ziele **(F)**:

- Alerts, Topfi, Ziel und Zähler in weiteren Overlays. Das Epic verlangt, dass sie unverändert weiterlaufen **(N)**.
- Einstellungen eines Widgets je Overlay. Verschieden sind nur Platz und Breite.
- Umschalten mit der OBS-Szene, Kopieren eines Overlays, Vorlagen, ein eigener Hintergrund je Overlay im Editor.

## Was heute gilt

- **Ein Link.** `/o/<token>` trägt Kanal, Rolle und Generation und ist mit `LINK_KEY` unterschrieben (`src/crypto.ts`). Es gibt genau zwei Rollen: Overlay und Goal. Die gültige Generation je Rolle steht in `kv.link_gen`. Eine neue Adresse erhöht sie, und der Server schließt die offenen Seiten mit `link_rotated` (`rotateLink` in `src/channel.ts`).
- **Eine Seite spielt.** Alerts, Topfi, OBS-Szenenwechsel und Vorladen gehen an den Besitzer: die offene Overlay-Seite mit frischem Lebenszeichen und dem jüngsten `hello` (`src/channel/overlay-owner.ts`). Der Besitzer wird aus **allen** Sockets der Rolle Overlay gewählt. Bekäme ein weiteres Overlay einfach dieselbe Rolle, übernähme es beim Neuladen die Alerts.
- **Ohne Besitzer** wartet ein Alert höchstens 120 s (`QUEUE_TTL_MS`) und verfällt dann. Ein OBS-Szenenwechsel scheitert sofort mit `overlay_unavailable`. Topfi nimmt Aufträge unabhängig davon an; ein Ersatz-Alert reiht sich ein und wartet wie jeder andere (`startLocalFallback` in `src/channel/topfi.ts`).
- **Widgets** gehen dagegen an alle Overlay-Seiten (`src/channel/widgets/live.ts`). Ihr Platz liegt getrennt vom Widget in `widget_place` mit der Spalte `overlay`, die immer `main` ist (`store.ts`). Je Widget sind höchstens zehn Plätze erlaubt (`WIDGET_PLACE_LIMIT`), Export und Verlauf tragen schon alle.
- **Eine Szenengröße** je Kanal steht in `config.alert_box`, 200 bis 4096 Pixel je Seite. Die Prozentwerte der Alert-Plätze (`frame`) und der Widgets beziehen sich auf sie, auch der Platz von Topfi wird auf sie umgerechnet.
- **Topfi bedient nur ein Widget.** Die Seite des Overlays enthält dessen Adresse samt Schlüssel (`renderOverlayHtml` in `src/stage.ts`).
- **Der Medienschlüssel ist der Overlay-Link.** Bilder und Videos lädt die Seite mit `?t=<token>`, und dieser Wert (`kv.overlay_media_token`) ist genau das Token des Overlay-Links.
- **OBS** hält eine Browserquelle auch dann offen, wenn ihre Szene nicht zu sehen ist: „Quelle herunterfahren, wenn nicht sichtbar“ ist nach der Doku von `obs-browser` ab Werk aus. Die Seite erfährt über `obsSourceActiveChanged`, ob sie gerade im Programm ist; Alertwerk wertet das nicht aus.

## Wege

| Weg | Dafür | Dagegen |
|---|---|---|
| **A: Weitere Overlays zeigen nur Widgets** | Der Weg der Alerts bleibt unberührt. Doppelte Alerts sind durch den Aufbau ausgeschlossen, nicht durch eine Regel. „Pause“ und „Im Spiel“ mit verschiedenen Inhalten gehen vollständig. | Alerts stehen in jeder OBS-Szene an derselben Stelle. |
| B: Ein Overlay ist als Alert-Overlay markiert, die Markierung lässt sich verschieben | Alerts können in ein anderes Overlay umziehen. | Immer noch ein Platz je Alert. Beim Umziehen ändern sich Szenengröße, alle `frame`-Werte und der Topfi-Platz. Der Gewinn gegenüber A ist klein, denn es spielt weiter nur ein Overlay. |
| C: Der Alert spielt in dem Overlay, das gerade im Programm ist | Alerts passen sich der OBS-Szene an. | Braucht je Alert einen Platz je Overlay, Verlass auf die Meldung aus OBS (fehlt in anderen Programmen und im Browser), Regeln für „keines“ und „mehrere sichtbar“ und einen Besitzerwechsel mitten im Alert. |

**Empfehlung: A (F).** Es löst das Problem aus dem Issue und nutzt den Haken, den das Widget-Fundament dafür angelegt hat. C lässt sich später darauf setzen, falls sich der Bedarf zeigt; A verbaut es nicht.

## Der empfohlene Weg

### Alerts kommen nie doppelt (F)

- Der bisherige Link heißt **Haupt-Overlay**. Nur seine Seiten spielen Alerts, Topfi und OBS-Szenenwechsel.
- Seiten weiterer Overlays bekommen eine **eigene Socket-Rolle**. Wahl des Besitzers, Warteschlange, Topfi-Relay und Vorladen fragen weiter nur die Sockets des Haupt-Overlays ab und sehen die anderen nie. Welche Seite zuletzt geladen wurde, spielt zwischen verschiedenen Overlays deshalb keine Rolle.
- Innerhalb des Haupt-Links bleibt es beim jüngsten `hello`. Das betrifft nur, wer denselben Link zweimal öffnet. „Verbindung“ sagt dann: „Das Haupt-Overlay ist 2-mal geöffnet. Alerts spielt nur die zuletzt geladene Seite.“
- **In OBS** gehört das Haupt-Overlay als dieselbe, vorhandene Quelle in jede Szene mit Alerts, nicht als neue Quelle mit demselben Link. Dann ist es eine einzige Seite, und jeder Alert läuft einmal. Diese Anleitung steht neben dem Link.

**Das Haupt-Overlay ist nicht offen:** Es springt kein anderes ein. Es gilt, was heute ohne Overlay gilt: Alerts und Ersatz-Alerts warten bis zu 120 s und verfallen dann, ein Szenenwechsel scheitert, Topfi verhält sich wie bisher. Die Kopfzeile des Dashboards meldet weiter „Overlay getrennt“, auch wenn weitere Overlays verbunden sind, denn `overlay_socket` zählt nur das Haupt-Overlay. Steht dieses nur in „Im Spiel“ und ist das Herunterfahren eingeschaltet, verfallen Alerts während der Pause; auch das nennt die Anleitung.

### Platz, Größe, Topfi und Alert-Plätze (F)

- Jedes weitere Overlay hat eine eigene Breite und Höhe mit denselben Grenzen und Voreinstellungen wie heute (16:9, 9:16, eigene Werte). Die Größe des Haupt-Overlays bleibt in `config.alert_box`.
- Ein Widget liegt in keinem, einem oder mehreren Overlays und hat je Overlay einen Platz: links, oben und Breite in Prozent **dieser** Szene. Seine Höhe folgt aus der Art. In einem hochkanten Overlay ist dasselbe Prozentmaß also schmaler, deshalb wird dort eigens platziert.
- **Kein Platz heißt: liegt nicht darin.** Heute ersetzt `placeOf` einen fehlenden Platz durch die Vorgabe; das entfällt. Bestehende Widgets haben alle eine Zeile für `main`, weil Anlegen und Import sie erzwingen.
- Ein neues Widget liegt zunächst im Haupt-Overlay. Es ist ausgeblendet, zu sehen ist also nichts, bevor es am richtigen Ort liegt.
- `frame` der Alerts und der Platz von Topfi beziehen sich weiter allein auf das Haupt-Overlay. An beiden ändert sich nichts.

### Links (F)

- **Der bestehende Link muss weiter funktionieren (N).** Form, Unterschrift, Generation und Adresse bleiben Zeichen für Zeichen gleich. Es gibt keinen Übergang, und in OBS ist nichts zu tun.
- Ein weiteres Overlay hat die Adresse `/w/<token>`. Das Token trägt Kanal, die neue Rolle und eine **zufällige Link-Kennung** statt einer Generation, unterschrieben wie bisher. Der Worker prüft die Unterschrift vor jedem Zugriff auf das Kanal-Objekt (Regel 12), das Objekt danach, ob es ein Overlay mit dieser Kennung gibt.
- **Neue Adresse je Overlay:** Die Kennung wird neu gewürfelt, nur die Seiten dieses Overlays schließen mit `link_rotated`. Alle anderen laufen weiter. Einen gemeinsamen Knopf gibt es nicht.
- **Löschen** entfernt die Zeile, die Adresse antwortet mit 404, offene Seiten schließen ebenfalls mit `link_rotated` und leeren sich. Plätze in diesem Overlay gehen mit, die Widgets bleiben. Das Haupt-Overlay lässt sich weder löschen noch umbenennen.
- **Zurückgeholt** kommt ein Overlay mit Name, Größe und Plätzen, aber mit einer neuen Adresse. So wird nie ein Link wieder gültig, den jemand absichtlich ungültig gemacht hat. Die Rückfrage beim Löschen sagt es: „Die Adresse gilt danach nicht mehr, auch nicht nach dem Zurückholen.“
- **Goal-Link:** bleibt getrennt und unverändert, mit eigener Rolle und eigener neuer Adresse. Er gehört zu keinem Overlay und lässt sich in OBS neben jedes legen.

### Datenmodell und Migration (F)

- Eine neue Tabelle `overlay`: `id`, `record_id` (eindeutig), `name` (eindeutig, bis 40 Zeichen), `w`, `h`, Link-Kennung (eindeutig), `revision`, `updated_at`. Sonst ändert sich keine Tabelle.
- `widget_place.overlay` nimmt die `record_id` auf; sie passt in die vorgesehenen 40 Zeichen (`WIDGET_OVERLAY_MAX`). `main` bleibt der feste Schlüssel des Haupt-Overlays, das **keine Zeile** bekommt: Größe und Link stehen, wo sie heute stehen, und die Migration fasst keine Daten an.
- Die Migration nimmt die **nächste freie Nummer** beim Merge (Schema heute: 18). Ein älterer Stand startet danach nicht mehr. Ist dann ein Kanal in Benutzung, muss vorher ein Stand laufen, der die neue Nummer duldet (`SCHEMA_TOLERATED_VERSION`).
- **Obergrenze: fünf weitere Overlays**, zusammen mit dem Haupt-Overlay sechs und damit unter den zehn Plätzen je Widget. Mehr offene Seiten bremsen eher OBS als den Server.

### Protokoll und Seite (F)

- Upgrade weiter über `/ws`, mit einem dritten Wert für `r`. Der Server hält im Attachment des Sockets, zu welchem Overlay er gehört. Eine solche Seite darf **nur `hello`** senden, jede andere Nachricht schließt den Socket.
- `widgets` geht je Seite mit der Größe **ihres** Overlays und nur mit den Widgets hinaus, die darin liegen. `widget_data` geht nur an Seiten, in denen das Widget liegt. Beide Nachrichten behalten ihre Form.
- Es gibt weiter eine Zeile in `widget_live` je Widget. Runde, Zeitplan und Wechsel laufen in allen Overlays gleich.
- `/w/<token>` ist eine eigene, kleine Seite wie die Goal-Seite: Socket-Client und Widget-Schicht, sonst nichts. Beide Teile teilt sie mit dem Haupt-Overlay. Topfi, Alert-Wiedergabe und OBS-Steuerung kommen darin nicht vor.
- **Bilder in Widgets:** Der Server darf nie das Token des Haupt-Overlays an eine andere Seite schicken, sonst verriete ein Bild den Haupt-Link. Seiten weiterer Overlays bekommen Bildadressen ohne Token und hängen ihr eigenes an. Das Medien-Tor nimmt es für eigene und mitgelieferte Medien an, nicht für Sprachdateien.
- `overlay_outdated` gilt, sobald eine verbundene Seite, in der das Widget liegt, seine Art nicht kennt.
- Alle Stellen, die heute zwischen genau zwei Rollen unterscheiden („Overlay, sonst Goal“, etwa in `src/channel.ts` und `src/channel/base.ts`), müssen die dritte ausdrücklich behandeln. Sonst gälte ein Token der neuen Rolle still als Goal.

### API und Rollen (F)

Unter `/api/c/:id`. Ändern und Löschen verlangen Revision und `record_id` wie bei Widgets.

| Route | Rollen | Vertrag |
|---|---|---|
| `GET /overlays` | `owner`, `manager`, `admin` | Haupt-Overlay und weitere: Name, Größe, Adresse, Zahl der verbundenen Seiten |
| `POST /overlays` | dieselben | Name und Größe; Fehler `overlay_limit`, `validation_failed` |
| `PUT /overlays/:key` | dieselben | Name, Größe |
| `POST /overlays/:key/rotate`, `DELETE /overlays/:key` | `owner`, `admin` | wie die heutige neue Adresse |
| `PUT /widgets/:id` | wie heute | nennt zusätzlich das Overlay, für das der Platz gilt; „kein Platz“ nimmt es heraus |

Die heutigen Routen unter `/links` bleiben für Haupt-Overlay und Goal.

### Verlauf, Export, Import (F)

- Neue Elementart `overlay` im Verlauf, zurückholbar. Die Link-Kennung gehört nie zum gespeicherten Stand. Eine neue Adresse steht als eigener Eintrag darin, wie heute.
- Löschen schreibt **einen** Eintrag mit dem Overlay und allen Widgets, die einen Platz verlieren. Zurückholen stellt beides wieder her.
- Wird ein Widget zurückgeholt, dessen Overlay es nicht mehr gibt, entfällt dieser Platz, und die Prüfung nennt es.
- **Export:** neuer Schlüssel `overlays` mit Schlüssel, Name und Größe, nie mit Adresse oder Kennung. Er fehlt, wenn es nur das Haupt-Overlay gibt. Die Pflicht, dass jedes Widget in `main` liegt, entfällt.
- **Import:** ordnet Overlays nach dem Namen zu. Ein gleichnamiges behält seine Adresse und übernimmt die Größe, ein fehlendes wird angelegt. Overlays, die im Export nicht vorkommen, **bleiben bestehen**, aber leer, denn ihr Link steht in OBS. Kämen mehr als fünf zusammen oder verweist ein Platz auf ein unbekanntes Overlay, lehnt der Import ab, bevor etwas geändert ist.

### Oberfläche (F)

- **Kanal › Verbindung** ist der eine Ort für Overlays: Unter Haupt-Overlay und Goal stehen die weiteren mit Name, Adresse, „URL kopieren“, „Neue Adresse“ und „Overlay löschen“, darunter „Overlay hinzufügen“.
- **Alerts › Szene** bekommt eine Auswahl des Overlays. Im Haupt-Overlay bleibt alles wie heute. In einem weiteren stehen nur Widgets und die Größe; ein Satz erklärt: „Alerts und Topfi laufen im Haupt-Overlay.“ Widgets, die nicht darin liegen, stehen in der Seitenspalte mit „Hinzufügen“, die übrigen mit „Herausnehmen“.
- **Widgets und Pult** sagen, wo ein Widget liegt („in Pause, Im Spiel“). Liegt es nirgends, steht dort „Liegt in keinem Overlay“ mit einem Sprung in die Szene. Einblenden bleibt möglich.
- Ohne weitere Overlays sieht alles aus wie heute, bis auf „Overlay hinzufügen“ und die Auswahl in der Szene.

```
Szene    [Haupt-Overlay] [Pause] [Im Spiel]          Größe 1920 × 1080 ▾
─────────────────────────────────────────────────────────────────────────
┌─────────────────────────────────────┐  Pause
│                                     │  Sponsoren     X 3  Y 80  Breite 40
│   [Sponsoren]                       │                      Herausnehmen
│                                     │  Nicht in diesem Overlay
└─────────────────────────────────────┘  Hot Words              Hinzufügen
Alerts und Topfi laufen im Haupt-Overlay.
```

## Sicherheit

Jeder Link ist ein Geheimnis. Ein weiterer Link öffnet deutlich weniger als der des Haupt-Overlays:

| Wer den Link kennt, kann | Haupt-Overlay (heute) | Weiteres Overlay |
|---|---|---|
| eingeblendete Widgets mitlesen | alle, die darin liegen | nur die, die darin liegen |
| Alerts sehen und an sich ziehen, sodass sie in OBS fehlen | ja | nein |
| die Topfi-Adresse mit Schlüssel lesen | ja | nein |
| etwas an den Server melden | Quittungen, Topfi-Relay | nichts außer `hello` |
| Mediendateien laden | ja, wenn die Adresse bekannt ist | ebenso, ohne Sprachdateien |
| auf andere Links schließen | nein | nein |

Ist ein weiterer Link bekannt geworden, genügt eine neue Adresse für dieses eine Overlay. Er eignet sich deshalb auch zum Weitergeben, etwa an einen Mitstreamer; der Haupt-Link nicht.

## Grenzfälle

| Fall | Verhalten |
|---|---|
| Dasselbe Widget in zwei gleichzeitig sichtbaren Overlays | steht zweimal im Bild, mit demselben Stand |
| Zwei Seiten desselben weiteren Overlays | beide zeigen dasselbe |
| Overlay gelöscht, OBS offen | Seite leert sich; war sie getrennt, erfährt sie es über das 404 beim Nachfragen |
| Letztes Overlay eines eingeblendeten Widgets gelöscht | Widget bleibt eingeblendet und zählt weiter, zu sehen ist nichts; das Pult sagt es |
| Größe eines Overlays geändert | verbundene Seiten passen sich sofort an, die OBS-Quelle stellt der Nutzer um |
| Kanal gesperrt | alle Seiten schließen wie heute, die Adressen gelten nach dem Entsperren weiter |
| Alert spielt | ein weiteres Overlay merkt davon nichts, seine Widgets bleiben stehen |

## Prüfung

1. Haupt-Overlay und zwei weitere offen, die weiteren laden zuletzt neu: Ein Alert geht genau einmal und nur an das Haupt-Overlay. Nur weitere offen: Er wartet, verfällt nach 120 s und spielt nirgends.
2. Ein vor der Änderung erzeugter Overlay-Link zeigt danach Alerts, Topfi und Widgets unverändert. Ein Kanal mit leerer Datenbank durchläuft alle Migrationen.
3. Jede Seite bekommt nur ihre Widgets in ihrer Größe. Keine Nachricht und keine Antwort für ein weiteres Overlay enthält das Haupt-Token oder die Topfi-Adresse.
4. Ein Token gilt nur für seine Rolle. Nach neuer Adresse, Löschen und Zurückholen ist das alte tot, die anderen gelten weiter. Eine Quittung von einer weiteren Seite schließt deren Socket.
5. Löschen und Zurückholen, Export und Import (gleichnamig, neu, fehlend, zu viele, ohne `main`), Import zurücknehmen. Die neuen Routen stehen in der Inventur (`tests/worker/changes-coverage.test.ts`).
6. E2E: Overlay anlegen, Widget nur dort platzieren, einblenden; beide Seiten nebeneinander prüfen. Von Hand in OBS: zwei Szenen, Haupt-Overlay als vorhandene Quelle in beiden, Wechsel während eines Alerts **(U)**.

## Aufteilung in PRs

| PR | Inhalt | Wirkung für sich |
|---|---|---|
| 1 | Server: Tabelle, Routen, Plätze je Overlay, Verlauf, Export und Import | keine sichtbare; Overlays gibt es nur über die API, noch ohne Adresse |
| 2 | Link, Socket-Rolle, Seite `/w/<token>`, `widgets` je Seite, Bilder mit eigenem Token | über die API vollständig nutzbar |
| 3 | Dashboard: Verbindung, Auswahl in der Szene, Hinweise auf „Widgets“ und im Pult, Anleitung für OBS | macht alles zugänglich |

Nach PR 2 folgt ein Test in OBS. Jeder PR zieht Spec und `AGENTS.md` nach. In 2.3 Nr. 4 kommt dazu, dass nur Sockets des Haupt-Overlays Besitzer werden; Nr. 8 („eine Bühne, ein Halter“) bleibt unverändert. PR 3 zieht dazu `DESIGN.md` und die README nach.
