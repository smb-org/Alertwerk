# Szenen

Vorschlag für #271 unter dem Epic #264, noch nicht freigegeben. Er baut auf [widgets-und-hot-words.md](widgets-und-hot-words.md) auf, ergänzt [alertwerk-spec.md](alertwerk-spec.md) (2.3, 5.2, 6, 7.5, 7.6, 10) und beschreibt Verhalten und Verträge, keinen Code. Ein früherer Entwurf wollte Alerts nur in einem Haupt-Overlay; das ist verworfen **(N)**.

Herkunft der Aussagen: **(N)** vom Nutzer entschieden, **(F)** Festlegung dieses Entwurfs, **(U)** ungeprüft. Was nichts trägt, folgt aus dem Code oder aus den Belegen am Ende.

## Das musst du entscheiden

1. **Reicht für den Ton der Haken „Audio über OBS steuern“ an jeder Szenen-Quelle?**
   Empfehlung: ja. Mit dem Haken mischt OBS nur den Ton der Quelle, die gerade auf Sendung ist; Alertwerk muss dafür nichts bauen, und beim Szenenwechsel mitten im Alert wandert der Ton sofort mit. Der Preis: Du hörst Alerts selbst nur noch, wenn du für die Quelle in OBS das Mithören einschaltest (Erweiterte Audioeigenschaften, „Monitor und Ausgabe“). Ohne Haken spielt jede offene Szene ihren Ton auf deinen Lautsprecher, er wäre also mehrfach und leicht versetzt zu hören. Die Alternative, dass sich verborgene Szenen selbst stumm schalten, ist mehr Arbeit und nach jedem Neuladen einer Seite unsicher, bis du einmal die Szene wechselst. Der Handversuch unten zeigt vorab, ob die Empfehlung trägt.
2. **Reicht es, dass Topfi in genau einer Szene liegt?**
   Empfehlung: ja. Topfi kann nur ein Widget bedienen. Brauchst du ihn überall, legst du eine eigene Szene nur mit Topfi an und fügst diese eine Quelle in OBS in jede Szene ein. Ein anderer Platz für Topfi je Szene geht damit nicht.

## Ziel und Nicht-Ziele

- Beliebig viele Szenen je Kanal, jede mit eigenem OBS-Link und eigener Größe. In jeder können Alerts und Widgets liegen **(N)**.
- Alerts und Widgets gibt es genau einmal; Szenen verweisen darauf. Eine Änderung wirkt überall, Platz und Größe gelten je Szene **(N)**.
- Ein Alert spielt in jeder offenen Szene, in der er liegt, und in keiner anderen. Wechselt OBS mittendrin die Szene, läuft er dort schon **(N)**.
- Der bestehende Overlay-Link wird zur ersten Szene und gilt Zeichen für Zeichen weiter **(N)**.

Nicht-Ziele **(F)**: mehrere Alerts je Regel (Weg bleibt offen, siehe unten); Einstellungen eines Alerts oder Widgets je Szene; ein Schalter „Einblenden“ je Szene (es bleibt einer je Widget **(N)**); Ziel und Zähler in einer Szene (eigener Link bleibt **(N)**); Topfi in mehreren Szenen; ein Hintergrundbild je Szene im Editor; Einsteigen einer neu geladenen Seite in einen laufenden Alert.

## Was heute gilt

- **Eine Seite spielt.** Der Server schickt `alert` an den Besitzer: die offene Overlay-Seite mit frischem Lebenszeichen und dem jüngsten `hello` (`src/channel/overlay-owner.ts`). Sie quittiert `started` und `done`. Daran hängt alles: Ein Alert hält die Bühne bis `done` oder bis zur Frist (Länge plus 3 s). Wechselt der Besitzer vor `started`, bekommt der alte `stop`, und der Alert wird genau einmal neu eingereiht (`delivery_attempts`). Nach `started` wird nie neu eingereiht. Ohne Besitzer wartet ein Alert bis zu 120 s (`QUEUE_TTL_MS`) und verfällt.
- **Quittungen** nimmt der Server schon heute von jeder Seite an, die die zufällige `delivery_id` kennt, nicht nur vom Besitzer (`handleOverlayAck` in `src/channel/stage.ts`).
- **Der Platz steht im Alert.** `frame` hat fünf Werte: `w` und `h` sind die eigene Leinwand des Alerts, `x`, `y`, `sw` sein Platz in Prozent der Szene (`config.alert_box`). Die gebaute Szene trägt beides getrennt: `canvas` und `place` (`src/shared/compose.ts`); die Seite rechnet daraus (`overlayPlacement` in `src/stage.ts`). Ein Alert ohne `frame` nimmt die Szenengröße als Leinwand.
- **Medienadressen tragen den Link.** Jede Adresse endet auf `?t=<token>` des Overlay-Links (`kv.overlay_media_token`); `refreshSceneMediaCredentials` kann das Token einer gebauten Szene austauschen.
- **Widgets** gehen an alle Overlay-Seiten, ihr Platz liegt in `widget_place` mit der Spalte `overlay`, heute immer `main`. Je Widget sind zehn Plätze erlaubt (`WIDGET_PLACE_LIMIT`).
- **Topfi** läuft als iframe in der Seite des Besitzers; dessen Adresse samt Schlüssel steht im HTML und in der CSP der Seite (`renderOverlayHtml`). Nur der Besitzer darf `topfi_msg` senden.
- **OBS-Szenenwechsel** führt die Seite aus, wenn ihre Adresse `#obs=…` trägt; sonst meldet sie `obs_not_configured`. Eine Seite, die nicht Besitzer ist und etwas anderes als Quittungen sendet, wird geschlossen (`not_owner`).
- **Die Leiste** hat sieben Orte zu je 58 px bei niedrigen Fenstern (`src/dashboard/styles/shell.css`): Mit Kopf sind das 498 px, bei 470 px Höhe läuft sie schon über.

## Wiedergabe in mehreren Szenen (F)

Es bleibt bei **einer Bühne mit einem Halter**: Kanalweit läuft zu jeder Zeit höchstens ein Alert, die Warteschlange ist eine. Neu ist nur, wer die Nachricht bekommt und wessen `done` zählt.

- **Ziele einer Zustellung:** je Szene, in der der Alert liegt, die eine Seite mit frischem Lebenszeichen und dem jüngsten `hello` dieser Szene. Eine zweite Seite desselben Links bekommt wie heute nichts.
- **Jedes Ziel bekommt dieselbe Zustellung** (`id`, `delivery_id`, Frist) mit seinem eigenen `place` (Größe und Platz seiner Szene) und seinem eigenen Medien-Token. Gebaut wird einmal, angepasst je Seite an der Stelle, die heute `sceneForPage` ist.
- **Eine Seite führt.** Rang: auf Sendung, sonst sichtbar, sonst unbekannt, sonst verborgen; bei Gleichstand das jüngste `hello`. Sie steht wie heute in `event.owner_gen`, und ihre Fähigkeiten (`trim`, `voice_parts`) bestimmen den Bau. Ein Ziel, dem eine dafür nötige Fähigkeit fehlt, bekommt diesen Alert nicht; es ist eine veraltete Seite.
- **`started` zählt von jedem Ziel**, das erste setzt `started_seen`. Damit gilt „höchstens einmal“ streng: Hat irgendeine Szene begonnen, wird nie neu eingereiht.
- **`done` zählt nur von der führenden Seite.** Das `done` der anderen wird verworfen, ohne ihren Socket zu schließen. So endet der Alert, wenn er dort zu Ende ist, wo die Zuschauer ihn sehen, und nicht, wenn die schnellste Seite fertig ist.
- **Sichtbarkeit meldet die Seite selbst:** eine neue Nachricht `view` mit `active` und `visible` nach `hello` und bei jeder Änderung, aus `obsSourceActiveChanged`, `obsSourceVisibleChanged` und `document.visibilityState`. Sie dient nur dem Rang und der Anzeige. Fehlt sie oder stimmt sie nicht, führt eine andere Seite; gespielt wird trotzdem überall.

| Fall | Verhalten |
|---|---|
| Führende Seite fällt vor dem ersten `started` weg oder wird durch ein neues `hello` ihrer Szene ersetzt | wie heute: `stop` (jetzt an alle Ziele), einmal neu einreihen |
| Führende Seite fällt nach `started` weg | Kein Nachrücken. Der Alert endet an der Frist; lief er in weiteren Szenen, gilt er als gespielt (`done`, Grund `leader_lost`), sonst wie heute als `playback_deadline`. Kosten: bis zu 3 s Pause vor dem nächsten Alert. |
| Eine Seite kommt dazu, während ein Alert läuft | Sie bekommt ihn nicht mehr und spielt ab dem nächsten mit. |
| Nur eine verborgene Seite enthält den Alert | Er spielt dort ungesehen und in echter Länge. So bleibt ein Alert aus, den es in „IRL“ nicht geben soll **(N)**. |
| Keine offene Seite enthält den Alert, andere Szenen sind offen | Er wartet 15 s ab dem Moment, an dem er an der Reihe ist (`next_try_at`), und verfällt dann mit `scene_closed`. Das überbrückt ein Neuladen, ohne dass eine nie in OBS eingefügte Szene die Warteschlange je 120 s aufhält. Er wird nie überholt. |
| Gar keine Seite ist offen | wie heute: bis zu 120 s warten, dann `queue_ttl` |
| Der Alert liegt in keiner Szene | verfällt sofort mit `no_scene`; Aktionen der Regel (Chat, Zähler, Webhook) laufen wie immer |
| Zwei Szenen mit demselben Alert liegen in OBS übereinander | Er ist doppelt im Bild und doppelt zu hören. Die Anleitung warnt davor. |

Das Ereignis merkt sich in `render`, in welchen Szenen es lief; die Ansicht „Ereignisse“ nennt sie.

**Vorladen** geht an jede offene Seite, deren Szene den nächsten Alert enthält; der Merker je Socket (`prefetchKey`) bleibt. Weil das Token in der Adresse steht, lädt jede Szene ihre Medien einmal selbst.

**OBS-Szenenwechsel** geht an genau eine Seite: die ranghöchste offene, die in `hello.caps` den neuen Wert `obs` meldet (ihre Adresse trägt `#obs=…`). Gibt es keine, scheitert er wie heute mit `obs_not_configured` oder `overlay_unavailable`. `fx_result` nimmt der Server von der Seite an, die er gefragt hat.

**„In OBS abspielen“** reiht den Alert wie heute ein; er spielt, wo er liegt. Liegt er nirgends, lehnt der Test mit `alert_not_in_scene` ab, statt still zu verfallen.

## Ton (F)

Regel: **Alertwerk schaltet keinen Ton. OBS mischt nur, was auf Sendung ist**, wenn an der Quelle „Audio über OBS steuern“ gesetzt ist. Die Anleitung neben jedem Link verlangt den Haken.

| Einstellung der Quelle | Ton einer Szene, die nicht auf Sendung ist | Beleg |
|---|---|---|
| ohne den Haken (Vorgabe) | geht am OBS-Mischer vorbei auf das Standard-Ausgabegerät, immer | `reroute_audio` ist ab Werk aus; nur mit ihm ruft obs-browser `SetAudioMuted(true)` und reicht den Ton an OBS |
| mit „Audio über OBS steuern“ | stumm; beim Wechsel sofort da, in der Überblendung beide | libobs baut den Mix aus `obs_source_enum_active_tree`; „aktiv“ heißt laut Doku „im fertigen Mix gezeigt“ |
| „Quelle herunterfahren, wenn nicht sichtbar“ | Seite ist zu, Szene spielt nichts | nicht empfohlen: Alerts nur dieser Szene verfallen nach 15 s, und nach dem Wechsel fehlt der laufende Alert |

Zu den Meldungen aus OBS: obs-browser sendet `obsSourceActiveChanged` und `obsSourceVisibleChanged` **nur bei einer Änderung**, nicht beim Laden der Seite. Nach einem Neuladen kennt die Seite ihren Stand also nicht, bis die Szene wechselt; nur `visibilityState` stimmt von Anfang an, weil OBS die Seite verborgen anlegt (`WasHidden`). „Sichtbar“ meint irgendwo gezeigt, auch in der Vorschau des Studio-Modus oder einem Projektor, „aktiv“ nur das Programm. Außerhalb von OBS kommt nichts. Deshalb hängt am Rang nichts Hörbares, und ein Stummschalten durch die Seite wäre genau nach einem Neuladen unzuverlässig.

**Handversuch vor PR 3 (U)**, mit dem heutigen Overlay und einem Alert mit Ton, je als kurze Aufnahme in OBS:

1. Szene A mit der Overlay-Quelle, Szene B leer. B auf Sendung, Alert testen: ohne Haken ist er in der Aufnahme zu hören (über Desktop-Audio), mit Haken nicht.
2. Mit Haken: während des Alerts von B nach A wechseln. Der Ton setzt ein.
3. Mit Haken: Szene C enthält A als verschachtelte Szene. C auf Sendung: Ton ist da.
4. Studio-Modus, A in der Vorschau, B im Programm: stumm. Überblenden nach A: Ton ist da.
5. Hörst du den Alert selbst noch? Wenn nein: Mithören für die Quelle einschalten und Punkt 1 wiederholen.

Fällt 1 bis 4 anders aus, gilt Frage 1 oben als mit „nein“ beantwortet, und die Seite schaltet sich stumm, solange sie sicher weiß, dass sie verborgen ist; in allen anderen Fällen spielt sie Ton.

## Topfi (F)

- Topfi liegt in **genau einer Szene**, am Anfang in der ersten. Nur ihre Seite bekommt das iframe, die Adresse mit Schlüssel und die CSP dafür; alle anderen haben `frame-src 'none'`.
- Was heute der Besitzer für Topfi ist (`topfi_config`, `topfi_state`, Annahme von `topfi_msg`), ist künftig die Seite dieser Szene mit dem jüngsten `hello`. Die Delegation selbst hängt nicht an einer Seite und bleibt unverändert.
- Der Ersatz-Alert ist ein gewöhnlicher Alert und spielt, wo er liegt.
- Im Szenen-Editor steht Topfi in der Seitenspalte. „Hinzufügen“ in einer anderen Szene nimmt ihn aus der bisherigen; sein Platz im 1920-×-1080-Raster wandert mit.
- **Grenze:** Ist die Topfi-Szene in OBS nicht auf Sendung, sieht und hört man Topfi nicht, auch wenn er den Auftrag angenommen hat.

## Platz je Szene (F)

- Ein Alert liegt in keiner, einer oder mehreren Szenen und hat je Szene einen Platz `x`, `y`, `sw` in Prozent **dieser** Szene. Kein Platz heißt: liegt nicht darin.
- **`frame` bleibt im Alert, wie es ist.** `w` und `h` sind weiter seine Leinwand. `x`, `y`, `sw` liest die Wiedergabe nicht mehr; sie sind nur noch der **Standardplatz**, mit dem ein Alert in eine Szene gelegt wird. Format, alte Exporte und alte Stände im Verlauf bleiben damit gültig.
- Ein Alert ohne `frame` behält als Leinwand die Größe der ersten Szene, in jeder Szene.
- **Migration:** Jeder Alert bekommt einen Platz in der ersten Szene mit den Werten seines `frame`, ohne `frame` 0 / 0 / 100. Rechnerisch ergibt das dieselbe Lage wie heute, es ändert sich kein Pixel.
- **Neuer Alert:** liegt in der ersten Szene am Standardplatz. Ein Duplikat liegt, wo das Original liegt. **Import:** siehe unten.
- **Bedienung:** Es gibt keinen gemeinsamen „Alert-Bereich“ je Szene. Er wäre ein zweiter Begriff neben dem Platz, bräuchte eine neue Einpass-Regel für Alerts mit anderem Seitenverhältnis und nützt der bestehenden Szene nichts, weil dort schon jeder Alert einen eigenen Platz hat. Stattdessen: Eine neue Szene entsteht **leer oder als Kopie einer anderen** (dieselben Alerts, Widgets und Prozentwerte), und im Editor lassen sich mehrere Alerts zusammen markieren und verschieben. Zwei Alerts dürfen denselben Platz haben, es spielt nur einer zur Zeit. Das Modell (eine Zeile je Szene und Alert) verbaut einen Bereich später nicht.
- **Liegt in keiner Szene:** Die Galerie zeigt je Alert, wo er liegt, sonst die Warnung „Liegt in keiner Szene, ist nirgends zu sehen“ mit einem Sprung zu „Szenen“. Der Regel-Editor zeigt dieselbe Warnung an der Auswahl des Alerts. Speichern bleibt erlaubt.
- **Alert-Editor und Vorschau** beziehen sich auf die Leinwand des Alerts (`frame.w` × `frame.h`), nicht auf eine Szene; daran ändert sich nichts. Die Zeile unter der Bühne nennt nur noch den Rahmen. Wo der Hintergrund der Szene durchscheint, gilt die erste Szene, in der der Alert liegt. „Rahmen entfernen“ heißt künftig „Größe der ersten Szene“.

**Mehrere Alerts je Regel bleiben möglich.** Die Zustellung baut schon je Seite an (Platz, Token) und fragt je Szene, ob der Alert darin liegt. Später kann eine Regel eine Liste von Alerts tragen, und jede Seite bekommt den ersten daraus, der in ihrer Szene liegt; die Frist gibt weiter die führende Seite vor. Dafür darf nichts annehmen, dass alle Ziele dieselbe Szene bekommen oder dass ein Ereignis nur einen Alert kennt. Mehr hält dieser Entwurf nicht frei.

## Links, Medien, Sicherheit (F)

- Die erste Szene behält `/o/<token>` mit Rolle, Generation und `kv.link_gen`. Jede weitere hat `/s/<token>`: Kanal, eine neue Rolle und eine zufällige Link-Kennung statt einer Generation, unterschrieben wie bisher. Der Worker prüft die Unterschrift, das Kanal-Objekt danach, ob es die Kennung gibt. Stellen, die heute „Overlay, sonst Goal“ unterscheiden, behandeln die dritte Rolle ausdrücklich.
- **Neue Adresse** gilt je Szene und schließt nur deren Seiten (`link_rotated`). **Löschen** macht die Adresse endgültig ungültig; zurückgeholt bekommt eine Szene eine neue. Die erste Szene lässt sich umbenennen, aber nicht löschen.
- **Goal-Link:** unverändert, eigene Rolle, eigene Adresse, in OBS neben jede Szene legbar **(N)**.
- **Medien-Tor:** Das Token einer Szene öffnet wie heute das des Overlays jedes Medium des Kanals, dessen Adresse man kennt. Ein Tor „nur, was die Szene braucht“ müsste je Abruf Medienlisten, Videos je Person und Sprachdateien der Alerts dieser Szene nachrechnen; der Gewinn ist klein, denn Adressen erfährt eine Seite nur über das, was ihre Szene zeigt, und sie sind nicht zu erraten. Der Server schickt nie das Token einer Szene an die Seite einer anderen.

| Wer den Link einer Szene kennt, kann | |
|---|---|
| ihre Alerts und eingeblendeten Widgets mitlesen | ja, nur ihre |
| diese Szene in OBS leer machen (jüngstes `hello` gewinnt) | ja, wie heute |
| den Ablauf aller Szenen stören: als führende Seite `done` zu früh oder gar nicht senden | ja, begrenzt auf einen Abbruch oder 3 s Verzug je Alert, bis die Adresse erneuert ist |
| die Topfi-Adresse mit Schlüssel lesen | nur beim Link der Topfi-Szene |
| auf andere Links schließen | nein |

## Datenmodell, Migration, Rückfall (F)

Im Code heißt die Sache `overlay`, weil `scene` dort schon den gebauten Alert meint; die Oberfläche sagt „Szene“.

- `overlay`: `id`, `record_id` (eindeutig; die erste Szene hat `main`), `name` (eindeutig, bis 40 Zeichen), `w`, `h`, Link-Kennung, `revision`, `updated_at`. Größe und Link der ersten Szene bleiben, wo sie sind (`config.alert_box`, `kv.link_gen`); ihre Zeile trägt nur Name und Revision.
- `overlay_alert`: `overlay`, `alert_id`, `x`, `y`, `sw`; Schlüssel beide zusammen, Index auf `alert_id`. `widget_place` bleibt, `overlay` nimmt dort die `record_id` auf.
- Wo Topfi liegt, steht in `kv.topfi`; ohne Angabe `main`.
- **Ein Platz in einer unbekannten Szene zählt nicht**, für Alerts wie für Widgets: nicht gezeigt, nicht exportiert. Solche Zeilen bleiben nach dem Löschen einer Szene stehen, damit das Zurückholen sie wieder gelten lässt, und verschwinden mit der Frist des Verlaufseintrags.
- **Obergrenze: 20 Szenen**, `WIDGET_PLACE_LIMIT` steigt auf 20. Der Server trägt weit mehr: Ein Kanal-Objekt nimmt bis zu 32.768 Sockets an, ausgehende Nachrichten kosten nichts, eingehende zählen 20 zu 1. Eine Zustellung liest höchstens 20 Zeilen und sendet 20 Nachrichten, eine kopierte Szene schreibt höchstens 120 Zeilen (100 Alerts, 20 Widgets). Die Grenze kommt von OBS: Jede offene Szene ist eine eigene Browser-Instanz und dekodiert jedes Alert-Video mit, das in ihr liegt **(U, Handversuch nach PR 3)**. 20 hält Export, Import und Listen überschaubar und lässt sich anheben.
- **Migration 19** (Produktion steht auf 18): legt beide Tabellen an, die Zeile `main` und je Alert den Platz in `main`. Alerts, Regeln und Einstellungen fasst sie nicht an.
- **Rückfallstand ist nötig**, der Kanal ist in Benutzung. PR 1 wird vorher veröffentlicht: Er duldet Schema 19, zeigt ein Widget ohne Platz in `main` nicht und nimmt `view` an, ohne etwas damit zu tun. Nach einem Rückfall läuft die erste Szene mit den Plätzen aus `frame` (Stand der Migration), weitere Szenen sind aus und ihre OBS-Quellen müssen nach der Rückkehr neu geladen werden.

## API, Rollen, Verlauf, Export (F)

Unter `/api/c/:id`; Ändern verlangt Revision und `record_id` wie bei Widgets.

| Route | Rollen | Vertrag |
|---|---|---|
| `GET /overlays` | `owner`, `manager`, `admin` | je Szene: Name, Größe, Adresse, Zahl der Alerts und Widgets, ob Topfi darin liegt, verbundene Seiten und ihr `view` |
| `POST /overlays` | dieselben | Name, Größe, optional `copy_of`; Fehler `overlay_limit`, `validation_failed` |
| `PUT /overlays/:key` | dieselben | Name, Größe |
| `POST /overlays/:key/rotate`, `DELETE /overlays/:key` | `owner`, `admin` **(N)** | neue Adresse; einziger Weg, eine Szene zu löschen |
| `PUT /alerts/:id/place` | wie Alerts | Szene und Platz, oder „kein Platz“; mehrere Alerts in einem Aufruf; Fehler `overlay_not_found` |
| `PUT /widgets/:id` | wie heute | nennt zusätzlich die Szene, ohne Angabe `main` |
| `GET /alerts`, `GET /widgets` | wie heute | nennen je Eintrag alle Plätze in vorhandenen Szenen |
| `GET /status` | wie heute | `overlay_socket.connected` heißt: mindestens eine Szene ist verbunden; neu `scenes` je Szene |

- **Verlauf:** neue Elementart `overlay` (Name, Größe; nie die Adresse), zurückholbar. Die Plätze gehören wie bei Widgets zum Stand des Alerts; ein Platz zu ändern ist wie heute eine Änderung am Alert. Einem alten Stand ohne Plätze lässt das Zurückholen die heutigen. Zurückholen und Zurücknehmen löschen nie eine Szene und ändern nie eine Adresse; das dürfen auch Manager, sonst wäre die Rollengrenze umgehbar. Ein zurückgenommener Import lässt eine angelegte Szene leer stehen.
- **Export:** neuer Schlüssel `overlays` (Schlüssel, Name, Größe, nie Adresse), dazu je Alert und Widget die Plätze. `EXPORT_VERSION` bleibt 1.
- **Import:** ordnet Szenen nach dem Namen zu; eine gleichnamige behält ihre Adresse, eine fehlende wird angelegt, nicht genannte bleiben bestehen. Ein Export ohne Plätze für Alerts (jeder alte) legt alle Alerts mit ihrem Standardplatz in die erste Szene. Über 20 Szenen lehnt er ab, bevor etwas geändert ist. Plätze in unbekannten Szenen entfallen und werden genannt.
- Neue Routen und Methoden stehen in der Inventur (`tests/worker/changes-coverage.test.ts`).

## Oberfläche (F)

- **Leiste:** neuer Ort „Szenen“ zwischen „Widgets“ und „Material“ **(N)**, „Alerts › Szene“ entfällt, `#alerts/szene` führt zu `#szenen`. Mit acht Orten gilt unter 600 px Fensterhöhe eine Eintragshöhe von 44 px und 2 px Abstand: 56 + 8 × 44 + 7 × 2 + 12 = 434 px, das passt in 470. Darüber bleibt es bei 58 px (560 px bei acht Orten).
- **„Widgets“** bleibt die Liste aller Widgets **(N)** und nennt je Widget seine Szenen. **Kanal › Verbindung** verweist für Overlay-Links auf „Szenen“ und behält den Goal-Link.
- **Kopfzeile:** „Overlay getrennt“ erscheint nur noch, wenn keine Szene verbunden ist, und heißt dann „Keine Szene verbunden“. Welche einzelne Szene fehlt, zeigt die Liste; eine Szene, die nie in OBS liegt, soll nicht dauernd warnen.
- **Pult:** Die Bühne zeigt eine wählbare Szene, voreingestellt die erste.

```
Szenen                                                          [+ Szene]
──────────────────────────────────────────────────────────────────────────
Gaming   1920 × 1080   12 Alerts · 3 Widgets · Topfi   ● auf Sendung    [URL kopieren] [Bearbeiten]
IRL      1080 × 1920    0 Alerts · 1 Widget            ● verbunden      [URL kopieren] [Bearbeiten]
Pause    1920 × 1080    2 Alerts · 2 Widgets           ○ nicht geöffnet [URL kopieren] [Bearbeiten]
In OBS: je Szene eine Browserquelle in ihrer Größe, „Audio über OBS steuern“ an.
```

```
‹ Szenen   IRL  [umbenennen]   Größe 1080 × 1920 ▾   [URL kopieren] [Neue Adresse] [Szene löschen]
──────────────────────────────────────────────────────────────────────────
┌──────────────────┐  In dieser Szene
│                  │  Widgets   Sponsoren     X 3  Y 80  Breite 40   Herausnehmen
│   [Sponsoren]    │  Alerts    keine
│                  │  Nicht in dieser Szene              [Suchen …]
│                  │  Alerts    Sub, Resub, Raid … (12)  Hinzufügen · Alle hinzufügen
│                  │  Widgets   Hot Words                Hinzufügen
└──────────────────┘  Topfi     liegt in „Gaming“        Hierher legen
```

„Neue Adresse“ und „Szene löschen“ sehen nur Besitzer und Admins. Der Editor ist die heutige Ansicht „Szene“ (`SceneView.tsx`) mit einer Szene als Eingabe; ohne zweite Szene sieht er aus wie heute.

## Weitere Grenzfälle

| Fall | Verhalten |
|---|---|
| Szene gelöscht, OBS offen | Seite leert sich; Alerts, die nur dort lagen, zeigen die Warnung „Liegt in keiner Szene“ |
| Alert gelöscht | seine Plätze gehen mit und kommen beim Zurückholen wieder, soweit die Szenen noch bestehen |
| Größe einer Szene geändert | Prozentwerte bleiben, verbundene Seiten passen sich an, die OBS-Quelle stellt der Nutzer um |
| Dasselbe Widget in zwei sichtbaren Szenen | steht zweimal im Bild, mit demselben Stand |
| Seite aus der Zeit vor der Änderung noch offen | spielt weiter als erste Szene, meldet kein `view` und gilt als „unbekannt“ |
| Alert wird in eine Szene gelegt, während er wartet | zählt der Stand beim Senden |
| „Erneut abspielen“ | nimmt die gespeicherte Szene und setzt je Seite den heutigen Platz ein |
| Kanal gesperrt | alle Seiten schließen wie heute, die Adressen gelten danach weiter |

## Prüfung

1. Nur die erste Szene: Jeder bestehende Test der Wiedergabe läuft unverändert. Ein vor der Änderung erzeugter Link zeigt Alerts, Topfi und Widgets wie zuvor; nach Migration 19 liegt jeder Alert auf demselben Pixel.
2. Drei Szenen offen, der Alert liegt in zweien: genau diese zwei bekommen ihn mit eigenem Platz und Token, die dritte nichts. `done` der anderen Seite beendet nichts, `done` der führenden schon. `started` nur der anderen Seite verhindert das Neueinreihen.
3. Führende Seite fällt vor und nach `started` weg; Seite kommt mittendrin dazu; Ziel-Szene geschlossen bei offener anderer (15 s, kein Überholen); gar keine Seite (120 s); Alert in keiner Szene.
4. Rang: `view` in allen Lagen, ohne `view`, mit falschem `view`. In keinem Fall bleibt eine Szene ohne Alert, die ihn enthalten soll.
5. Topfi-Szene verlegen: iframe, CSP und `topfi_msg` nur dort. OBS-Szenenwechsel nur an eine Seite mit `obs`.
6. Tokens gelten nur für ihre Rolle und Szene; nach neuer Adresse, Löschen und Zurückholen ist das alte tot. Keine Nachricht an eine Szene enthält das Token einer anderen.
7. Verlauf, Export, Import: Szene löschen und zurückholen, Alert mit Plätzen zurückholen, alter Export, Manager nimmt Import zurück. Rückfallstand startet auf Schema 19.
8. E2E: Szene als Kopie anlegen, Alert herausnehmen, zwei Seiten nebeneinander, Test abspielen. Leiste bei 1280 × 470 und 1519 × 739 ohne Überlauf.
9. Von Hand in OBS **(U)**: der Versuch oben vor PR 3; danach drei Szenen mit demselben Video-Alert, CPU-Last von OBS gegen eine Szene, Wechsel mitten im Alert, „auf Sendung“ in der Liste nach Wechsel und nach Neuladen.

## Aufteilung in PRs

| PR | Inhalt | Wirkung für sich |
|---|---|---|
| 1 | Rückfallstand: Schema 19 dulden, Widget ohne Platz in `main` nicht zeigen, `view` annehmen | keine; wird vor PR 2 veröffentlicht |
| 2 | Migration 19, Tabellen, Platz der Alerts aus `overlay_alert`, Routen, Verlauf, Export und Import; die heutige Ansicht „Szene“ schreibt Plätze über die neue Route | sichtbar keine: eine Szene, ein Link, dieselben Plätze |
| 3 | Link `/s/<token>`, Seite je Szene, Ziele und führende Seite, `view`, Warten und Verfallen, Topfi-Szene, `obs`, Vorladen, `scenes` im Status | mit einer Szene wie heute; weitere über die API nutzbar |
| 4 | Dashboard: Ort „Szenen“ mit Liste und Editor, Hinweise in Galerie, Regel, Widgets und Pult, Leiste, Kopfzeile, Anleitung für OBS | macht alles zugänglich |

Der Handversuch zum Ton liegt vor PR 3, der zur Last danach. Jeder PR zieht Spec und `AGENTS.md` nach: 2.3 Nr. 4 (Ziele und führende Seite statt eines Besitzers) und Nr. 8 (eine Bühne, ein Halter, mehrere Seiten); PR 4 dazu `DESIGN.md` und die README.

## Belege

- obs-browser, `obs-browser-source.cpp` und `obs-browser-plugin.cpp` (Stand `master`): `SetShowing` und `SetActive` senden die beiden Ereignisse nur bei einem Wechsel; `reroute_audio` und `shutdown` sind ab Werk aus; mit `reroute_audio` wird die Seite stumm geschaltet und ihr Ton über `obs_source_output_audio` an OBS gereicht; beim Anlegen ruft die Quelle `WasHidden` nach `obs_source_showing`.
- OBS Studio, `libobs/obs-audio.c`: Der Mix entsteht aus `obs_source_enum_active_tree` über die Ausgabekanäle. Doku „Source API Reference“: `obs_source_active` („shown on the final mix“), `obs_source_showing` („displayed anywhere at all“).
- Cloudflare, Durable Objects: `acceptWebSocket` (höchstens 32.768 Sockets, zehn Tags je Socket), „Pricing“ (ausgehende Nachrichten frei, eingehende 20 zu 1).
- Nicht belegt, deshalb im Handversuch: verschachtelte Szenen und Studio-Modus im Ton, Zeitgeber und Video-Dekodierung einer verborgenen Seite, die Last mehrerer Szenen.
