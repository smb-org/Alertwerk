# Szenen

Entwurf für #271 unter dem Epic #264, freigegeben und **umgesetzt**; die Aufteilung steht unten, die Abweichungen des Baus unter „Stand der Umsetzung“. „Was heute gilt“ beschreibt den Stand vor dem Umbau. Er baut auf [widgets-und-hot-words.md](widgets-und-hot-words.md) auf, ergänzt [alertwerk-spec.md](alertwerk-spec.md) (2.3, 5.2, 6, 7.5, 7.6, 10) und beschreibt Verhalten und Verträge, keinen Code. Ein früherer Entwurf wollte Alerts nur in einem Haupt-Overlay; das ist verworfen **(N)**.

Herkunft der Aussagen: **(N)** vom Nutzer entschieden, **(F)** Festlegung dieses Entwurfs, **(U)** ungeprüft. Was nichts trägt, folgt aus dem Code oder aus den Belegen am Ende.

## Stand der Umsetzung

Gebaut wie unten beschrieben; wo dieser Text vom Code abweicht, gilt der Code. Bewusst oder beim Bauen anders:

- **Alerts liegen in einer Szene wie Widgets**, mit „Hinzufügen“ und „Entfernen“ neben dem Auge. Ein neuer Alert und ein neues Widget liegen in keiner Szene.
- **„Szenen“ beginnt immer auf der Liste**, auch mit nur einer Szene.
- **„An Inhalt anpassen“ gibt es nur im Alert-Editor**, nicht unter „Szenen“: Es ändert Ebenen und Leinwand und damit den Alert in allen Szenen.
- **Topfi erreicht in einer Hochkant-Szene den unteren Teil nicht**, weil seine Grenze im 1920×1080-Raster liegt. Bei den Zahlenfeldern steht, wie weit er reicht.
- **Einen Knopf „Rahmen entfernen“ gibt es nicht.** Gemeint ist die Wahl „Vollbild (Szene)“ im Alert-Rahmen; sie heißt jetzt „Größe der ersten Szene“.
- **Die Ansicht „Szene“ (`SceneView.tsx`) ist aufgeteilt**; der Editor liegt in `src/dashboard/scenes/`.
- **Die Ereignisdetails nennen je Zielszene auch den Platz** (`playback.overlays[].place`), damit die Bühne im Pult jede Szene richtig zeigen kann.
- **Die Kopfzeile zählt ab zwei Szenen** die verbundenen („1 von 3 Szenen verbunden“), eine einzelne fehlende warnt nicht.

## Gesammelt speichern (#309)

Der Szenen-Editor schreibt nicht mehr je Geste. Er hält einen Entwurf der gezeigten Szene, „Speichern“ schickt ihn mit einer Anfrage (`PUT /overlays/:key/content`), der Server schreibt alles in einer Transaktion oder nichts und schickt jeder betroffenen Overlay-Seite den fertigen Stand. So sieht der Stream beim Umbauen nur das Ergebnis, mit einer Live-Rückfrage.

- **Im Entwurf:** Auge, „Hinzufügen“ und „Entfernen“ (Alerts und Widgets), die Szene von Topfi, Platz und Größe von Alerts, Widgets und Topfi, die Größe der Szene, geänderter Inhalt von Widgets. **Sofort:** Anlegen, Umbenennen, neue Adresse, Löschen, der Hintergrund (ohne Rückfrage, Zuschauer sehen ihn nie). Pult und „Widgets“ schalten weiter sofort.
- **Vergleich über Werte statt Revisionen, je Feld:** Ein Konflikt ist nur, was inzwischen weder den alten noch den neuen Wert hat. Wer nebenan einen Alert umfärbt, hält einen Umbau nicht auf. Beim Inhalt eines Widgets gilt dasselbe je Feld, mit „Meine Eingaben behalten“. Haben beide denselben Platz oder dieselbe Größe geändert, speichert der Editor erst nach der Wahl „Meine Werte behalten“ oder „Stand von nebenan übernehmen“. Entfernt nebenan jemand etwas, das hier geändert ist, kommt es nicht still zurück: Die Zeile nennt den Konflikt und bietet „Wieder hinzufügen“ und „Änderung verwerfen“.
- **Ein Eintrag im Verlauf** je Speichern für alles außer Ein- und Ausblenden.
- **Grenzen:** Geht die Antwort verloren, war gespeichert, und schaltet das Pult bis zum Neuladen dasselbe Widget um, schaltet ein zweites „Speichern“ erneut. Spricht Topfi gerade, setzt seine eigene Seite den neuen Platz, das kann einen Augenblick nach den Widgets sein. Ein Alert, der schon spielt, bleibt bis zu seinem Ende am alten Platz. Ein Entwurf geht beim Neuladen der Seite verloren; der Browser warnt davor.
- **Vertrag:** [alertwerk-spec.md](alertwerk-spec.md), `PUT /overlays/:key/content`.

## Ziel und Nicht-Ziele

- Beliebig viele Szenen je Kanal, jede mit eigenem OBS-Link und eigener Größe. In jeder können Alerts und Widgets liegen **(N)**.
- Alerts und Widgets gibt es genau einmal; Szenen verweisen darauf. Eine Änderung wirkt überall, Platz und Größe gelten je Szene **(N)**.
- Ein Alert spielt in jeder offenen Szene, in der er eingeschaltet ist, und in keiner anderen. Wechselt OBS mittendrin die Szene, läuft er dort schon **(N)**.
- Der bestehende Overlay-Link wird zur ersten Szene und gilt Zeichen für Zeichen weiter **(N)**.
- **Das Auge in der Liste einer Szene schaltet ein und aus, für genau diese Szene (N).** Bei einem Widget heißt das eingeblendet oder nicht, bei einem Alert: läuft hier oder nicht. Einen Schalter für alle Szenen zugleich gibt es nicht mehr. Im Szenen-Editor gilt er mit „Speichern“.
- Den Ton regelt OBS über den Haken „Audio über OBS steuern“; Alertwerk schaltet selbst nichts **(N)**. Topfi liegt in genau einer Szene **(N)**.

Nicht-Ziele **(F)**: mehrere Alerts je Regel (Weg bleibt offen, siehe unten); Einstellungen eines Alerts oder Widgets je Szene; eine eigene Zählung von Hot Words je Szene; Ziel und Zähler in einer Szene (eigener Link bleibt **(N)**); ein Hintergrundbild je Szene im Editor; Einsteigen einer neu geladenen Seite in einen laufenden Alert; eine Anzeige, welche Szene in OBS gerade auf Sendung ist.

## Was heute gilt

- **Eine Seite spielt.** Der Server schickt `alert` an den Besitzer: die offene Overlay-Seite mit frischem Lebenszeichen und dem jüngsten `hello` (`src/channel/overlay-owner.ts`). Sie quittiert `started` und `done`. Ein Alert hält die Bühne bis `done` oder bis zur Frist (Länge plus 3 s). Ohne Besitzer wartet er bis zu 120 s ab Eingang (`QUEUE_TTL_MS`) und verfällt.
- **Neu eingereiht wird heute auch nach dem Senden**, genau einmal: wenn der Besitzer vor `started` wechselt oder seine Verbindung abreißt (`requeueStoppedPlayback` in `src/channel/stage.ts`). Die Seite startet Bild und Ton aber, bevor sie `started` sendet (`begin` in `src/stage.ts`). Geht die Quittung verloren, läuft der Alert deshalb schon heute ein zweites Mal an.
- **Jede Seite hat ihre eigene Uhr.** Sie wartet bis zu 2 s auf ihre Videos und endet nach ihrem eigenen Medienstand, spätestens an der mitgeschickten Frist. Ein neuer `alert` bricht einen laufenden ab (`playAlert`).
- **Der Platz steht im Alert.** `frame` hat fünf Werte: `w` und `h` sind die eigene Leinwand des Alerts, `x`, `y`, `sw` sein Platz in Prozent der Szene (`config.alert_box`). Die gebaute Szene trägt beides getrennt: `canvas` und `place` (`src/shared/compose.ts`); die Seite rechnet daraus (`overlayPlacement` in `src/stage.ts`). Ein Alert ohne `frame` nimmt die Szenengröße als Leinwand.
- **Medienadressen tragen den Link.** Jede endet auf `?t=<token>` des Overlay-Links; `refreshSceneMediaCredentials` kann das Token einer gebauten Szene austauschen. Das Tor prüft Link und Kanal, bei eigenen Dateien dazu, dass sie nicht gelöscht sind (`handleMediaGate` in `src/index.ts`, `isServableMedia`). Eigene Dateien haben einen zufälligen Schlüssel, Sprachdateien einen aus Stimme und Text errechneten (`src/voice.ts`).
- **Widgets** gehen an alle Overlay-Seiten, ihr Platz liegt in `widget_place` mit der Spalte `overlay`, heute immer `main`. Je Widget sind zehn Plätze erlaubt (`WIDGET_PLACE_LIMIT`).
- **Eingeblendet** ist ein Widget, solange es eine Zeile in `widget_live` hat, eine je Widget: `shown_at`, `hide_at` und der Stand. `shown_at` ist die Kennung des Laufs: Daran hängen die Runde von Hot Words im Speicher (`roundInMemory` in `src/channel/widgets/live.ts`) und bei „Text und Bild“ Wechsel und Zeitplan. Einblenden beginnt immer neu, auch wenn das Widget schon zu sehen ist. Hot Words blendet sich nach seiner Frist selbst aus, und `!hotwords` schaltet es aus dem Chat.
- **Das Auge** in der Ansicht „Szene“ verbirgt heute nur in der Vorschau, ebenso „Nur diesen zeigen“ und „Alle einblenden“ (`SceneView.tsx`). Die Ansicht zeigt jedes Widget, ob eingeblendet oder nicht.
- **Topfi** läuft als iframe in der Seite des Besitzers; dessen Adresse samt Schlüssel steht im HTML und in der CSP der Seite (`renderOverlayHtml`). Nur der Besitzer darf `topfi_msg` senden. Ändert sich die Herkunft der Adresse, lädt die Seite neu, sobald nichts läuft; `topfi_config` ohne Adresse entfernt das iframe (`overlayApplyTopfiConfig`).
- **Anlegen und Import** eines Alerts schreiben nur die Tabelle `alert`; der Import ersetzt alle Alerts (`src/channel/admin.ts`, `src/channel/config-import.ts`).
- **OBS-Szenenwechsel** führt die Seite aus, wenn ihre Adresse `#obs=…` trägt; sonst meldet sie `obs_not_configured`.
- **Die Leiste** hat sieben Orte zu je 58 px bei niedrigen Fenstern (`src/dashboard/styles/shell.css`): Mit Kopf sind das 498 px, bei 470 px Höhe läuft sie schon über.

## Wiedergabe in mehreren Szenen (F)

Es bleibt bei **einer Bühne mit einem Halter**: Kanalweit läuft zu jeder Zeit höchstens ein Alert, die Warteschlange ist eine. Einen Besitzer oder eine führende Seite gibt es für Alerts nicht mehr.

- **Ziele einer Zustellung:** je Szene, in der der Alert liegt, die eine Seite mit frischem Lebenszeichen und dem jüngsten `hello` dieser Szene. Eine zweite Seite desselben Links bekommt wie heute nichts.
- **Jedes Ziel bekommt dieselbe Zustellung** (`id`, `delivery_id`, Frist) mit seinem eigenen `place` (Größe und Platz seiner Szene) und seinem eigenen Medien-Token. Gebaut wird einmal, und zwar nur mit Fähigkeiten (`trim`, `voice_parts`), die alle Ziele melden; angepasst wird je Seite an der Stelle, die heute `sceneForPage` ist. Der Stand je Szene (gesendet, begonnen, fertig) steht am Ereignis und geht nur vorwärts.
- **Nach dem Senden wird nie neu eingereiht.** Der eine Wiederholungsversuch entfällt, `stop` geht nur noch an einen Socket, dessen `started` eintrifft, nachdem die Zustellung die Bühne verloren hat. Ein Ereignis, das beim Update schon einmal zurückgelegt war (`delivery_attempts` über 0), verfällt. Nur so gilt „höchstens einmal“ auch dann, wenn ein `started` verloren geht oder eine von mehreren Seiten schon spielt. Vor dem Senden (Vorbereitung) bleibt es beim heutigen Zurücklegen in die Warteschlange.
- **Die Bühne wird frei, wenn jedes Ziel `done` gemeldet hat**, spätestens an der gemeinsamen Frist. So schneidet der nächste Alert keine Seite ab, die später begonnen hat, und zwei Alerts laufen nie in verschiedenen Szenen nebeneinander. Ein Ziel, dessen Verbindung abreißt, gilt nicht als fertig, denn seine Seite spielt weiter. Verbindet sich dieselbe Szene neu und meldet `done` mit der richtigen `delivery_id`, zählt das, sonst gilt die Frist.
- **Ergebnis:** gespielt (`done`), sobald ein Ziel `done` mit `ok` gemeldet hat. Sonst wie heute: `failed` bei gemeldetem Fehler oder bei `started` ohne `done` bis zur Frist, `expired` ohne jede Quittung.

| Fall | Verhalten |
|---|---|
| Eine Seite fällt weg oder lädt neu, nachdem der Alert gesendet ist | Er läuft in den übrigen Zielen zu Ende und kommt nicht noch einmal, auch nicht auf der neuen Seite. Die Bühne bleibt bis zu ihrem `done` oder bis zur Frist belegt, höchstens rund 3 s über die Länge hinaus. |
| Eine Seite kommt dazu, während ein Alert läuft | Sie bekommt ihn nicht mehr und spielt ab dem nächsten mit. |
| Ein Ziel wird langsam fertig oder meldet nichts | Der nächste Alert wartet höchstens bis zur Frist, also bis zu 3 s über die Länge hinaus. |
| Nur eine verborgene Seite enthält den Alert | Er spielt dort ungesehen und in echter Länge. So bleibt ein Alert aus, den es in „IRL“ nicht geben soll **(N)**. |
| Keine offene Seite enthält den Alert, andere Szenen sind offen | Er verfällt mit `scene_closed`, sobald er an der Reihe und älter als 15 s ist; **die 15 s laufen ab Eingang**, mehrere solche Alerts verfallen also zusammen und halten nichts auf. Er wird nicht überholt und nicht nachgeholt. Grenze: Lädt seine Szene genau dann neu und ist er schon älter, verfällt er. Verbindet sie sich nach den 15 s, aber bevor der Server den fälligen Verfall vollzogen hat, spielt er noch. |
| Gar keine Seite ist offen | wie heute: bis zu 120 s ab Eingang warten, dann `queue_ttl` |
| Der Alert ist in keiner Szene eingeschaltet | verfällt sofort mit `no_scene`; Aktionen der Regel (Chat, Zähler, Webhook) laufen wie immer |
| Zwei Szenen mit demselben Alert liegen in OBS übereinander | Er ist doppelt im Bild und doppelt zu hören. Die Anleitung warnt davor. |

Das Ereignis merkt sich in `render`, in welchen Szenen es lief; die Ansicht „Ereignisse“ nennt sie.

**Vorladen** geht an jede offene Seite, deren Szene den nächsten Alert enthält; der nächste ist das erste wartende Ereignis, das nicht gleich verfiele, gesucht unter höchstens zehn. Der Merker je Socket (`prefetchKey`) bleibt. Weil das Token in der Adresse steht, lädt jede Szene ihre Medien einmal selbst.

**OBS-Szenenwechsel** geht an genau eine Seite: die mit dem jüngsten `hello`, die in `hello.caps` den neuen Wert `obs` meldet (ihre Adresse trägt `#obs=…`). Gibt es keine, geht die Anfrage an die Seite der ersten Szene, die selbst `obs_not_configured` meldet; so arbeiten Seiten weiter, die `obs` noch nicht melden. Ist sie nicht offen, scheitert er mit `obs_not_configured`, ohne jede offene Seite mit `overlay_unavailable`. `fx_result` nimmt der Server von der Seite an, die er gefragt hat.

**„In OBS abspielen“** reiht den Alert wie heute ein; er spielt, wo er liegt. Liegt er nirgends, lehnt der Test mit `alert_not_in_scene` ab, statt still zu verfallen.

## Ton (N)

**Alertwerk schaltet keinen Ton. OBS mischt nur, was auf Sendung ist**, wenn an der Quelle „Audio über OBS steuern“ gesetzt ist. Die Anleitung neben jedem Link verlangt den Haken und nennt den Preis: Der Streamer hört Alerts selbst nur noch, wenn er für die Quelle das Mithören einschaltet (Erweiterte Audioeigenschaften, „Monitor und Ausgabe“). Fehlt der Haken an einer Quelle, ist der Ton je offener Szene einmal und leicht versetzt zu hören.

| Einstellung der Quelle | Ton einer Szene, die nicht auf Sendung ist | Beleg |
|---|---|---|
| ohne den Haken (Vorgabe) | geht am OBS-Mischer vorbei auf das Standard-Ausgabegerät, immer | `reroute_audio` ist ab Werk aus; nur mit ihm ruft obs-browser `SetAudioMuted(true)` und reicht den Ton an OBS |
| mit „Audio über OBS steuern“ | stumm; beim Wechsel sofort da, in der Überblendung beide | libobs baut den Mix aus `obs_source_enum_active_tree`; „aktiv“ heißt laut Doku „im fertigen Mix gezeigt“ |
| „Quelle herunterfahren, wenn nicht sichtbar“ | Seite ist zu, Szene spielt nichts | nicht empfohlen: Alerts nur dieser Szene verfallen, und nach dem Wechsel fehlt der laufende Alert |

obs-browser sendet `obsSourceActiveChanged` und `obsSourceVisibleChanged` **nur bei einer Änderung**, nicht beim Laden der Seite. Nach einem Neuladen kennt eine Seite ihren Stand nicht, bis die Szene wechselt; außerhalb von OBS kommt nichts. Deshalb hängt am Stand der Sichtbarkeit weder die Wiedergabe noch der Ton, und die Seite meldet ihn dem Server nicht.

**Handversuch vor PR 3 (U)**, mit dem heutigen Overlay und einem Alert mit Ton, je als kurze Aufnahme in OBS:

1. Szene A mit der Overlay-Quelle, Szene B leer. B auf Sendung, Alert testen: ohne Haken ist er in der Aufnahme zu hören (über Desktop-Audio), mit Haken nicht.
2. Mit Haken: während des Alerts von B nach A wechseln. Der Ton setzt ein.
3. Mit Haken: Szene C enthält A als verschachtelte Szene. C auf Sendung: Ton ist da.
4. Studio-Modus, A in der Vorschau, B im Programm: stumm. Überblenden nach A: Ton ist da.
5. Hörst du den Alert selbst noch? Wenn nein: Mithören für die Quelle einschalten und Punkt 1 wiederholen.
6. B bleibt zwei Minuten auf Sendung, dann Alert testen: Steht er in „Ereignisse“ als gespielt und ohne Verzug? Das zeigt, ob eine verborgene Seite pünktlich `done` meldet.

Fällt 1 bis 4 anders aus als erwartet, wird der Abschnitt vor PR 3 neu entschieden.

## Topfi

- Topfi liegt in **genau einer Szene (N)**, am Anfang in der ersten. Nur ihre Seite bekommt das iframe, die Adresse mit Schlüssel und Topfis Herkunft in der CSP; alle anderen bekommen davon nichts. Wer ihn überall braucht, legt eine Szene nur mit Topfi an und fügt diese eine Quelle in OBS in jede Szene ein. Die CSP jeder Overlay-Seite erlaubt für [fremde Seiten](html-widgets.md) `frame-src https:`.
- Was heute der Besitzer für Topfi ist (`topfi_config`, `topfi_state`, Annahme von `topfi_msg`), ist künftig die Seite dieser Szene mit dem jüngsten `hello` **(F)**. Die Delegation selbst hängt nicht an einer Seite und bleibt unverändert. Der Ersatz-Alert ist ein gewöhnlicher Alert und spielt, wo er liegt.
- **Verlegen (F)** geschieht im Szenen-Editor (über „Hinzufügen“, gültig mit „Speichern“); der Platz im 1920-×-1080-Raster wandert mit. Der Vertrag:
  1. Solange ein Topfi-Auftrag läuft oder wartet, lehnt Verlegen mit `topfi_busy` ab: „Topfi spricht gerade. Versuch es gleich noch einmal.“ Eine Szene, in der Topfi liegt, lässt sich nicht löschen (`topfi_inside`), erst nach dem Verlegen.
  2. Mit dem Verlegen bekommt die alte Seite `topfi_config` ohne Adresse und entfernt das iframe; ab da gilt nur noch `topfi_msg` der neuen Szene. Die neue Seite bekommt die Adresse und lädt deshalb wie heute neu, denn ihre CSP kennt die Herkunft noch nicht.
  3. Bis das Widget dort wieder bei Topfi angemeldet ist, meldet Topfi selbst „nicht bereit“, und es spielt wie heute der Ersatz-Alert **(U: am Topfi-Dienst nicht geprüft)**. Alertwerk führt dafür keinen eigenen Zustand.
- **Grenze:** Ist die Topfi-Szene in OBS nicht auf Sendung, sieht und hört man Topfi nicht, auch wenn er den Auftrag angenommen hat.

## Platz je Szene (F)

- Ein Alert liegt in keiner, einer oder mehreren Szenen, ist dort je an oder aus und hat je Szene einen Platz `x`, `y`, `sw` in Prozent **dieser** Szene.
- **Erste Szene: Der Platz bleibt `frame` im Alert, Zeichen für Zeichen wie heute**. Damit braucht es keine Umrechnung der Plätze bestehender Alerts. Ob er dort liegt, sagt wie in jeder anderen Szene seine Zeile. In alten Exporten und alten Ständen im Verlauf heißt eine fehlende Angabe zur ersten Szene: liegt dort und ist an.
- **Weitere Szenen:** Mit „Hinzufügen“ bekommt er eine Zeile für diese Szene mit Platz und Zustand. Ohne Platzangabe wird der aus `frame` festgeschrieben: Spätere Änderungen an `frame` verschieben ihn dort nicht mehr.
- **„Hinzufügen“ und „Entfernen“ gelten für Alerts wie für Widgets, in jeder Szene, auch der ersten (N).** Ein hinzugefügter Alert ist an. Ausgeschaltet behält er Platz und Größe und zählt für die Zustellung wie einer, der nicht in der Szene liegt; entfernt verliert er beides, nur `frame` bleibt. Wo dieser Entwurf bei der Wiedergabe sagt, ein Alert liege in einer Szene, ist gemeint: Er ist dort eingeschaltet.
- `frame.w` und `frame.h` bleiben die Leinwand des Alerts in jeder Szene. Ein Alert ohne `frame` nimmt überall die Größe der ersten Szene.
- **Neuer Alert, neues Widget:** in keiner Szene. Ein Duplikat übernimmt Zustand und Plätze des Originals; dafür nennt `POST /alerts` das Original in `copy_of`.
- **Bedienung:** Es gibt keinen gemeinsamen „Alert-Bereich“ je Szene. Er wäre ein zweiter Begriff neben dem Platz, bräuchte eine Einpass-Regel für Alerts mit anderem Seitenverhältnis und nützt der bestehenden Szene nichts. Stattdessen: Eine neue Szene entsteht **leer oder als Kopie einer anderen** (dieselben Alerts, an oder aus wie dort, dieselben Widgets, dieselben Prozentwerte; Widgets sind in der Kopie zunächst ausgeblendet), und im Editor lassen sich mehrere Alerts zusammen markieren und verschieben. Zwei Alerts dürfen denselben Platz haben, es spielt nur einer zur Zeit.
- **Nirgends zu sehen:** Die Galerie zeigt je Alert, wo er läuft, sonst die Warnung „Liegt in keiner Szene, spielt nirgends“ oder „In keiner Szene eingeschaltet, spielt nirgends“ mit einem Sprung zu „Szenen“. Dieselbe Warnung steht im Alert-Editor, im Regel-Editor an der Auswahl des Alerts und im Pult für die Alerts eingeschalteter Regeln. Speichern bleibt erlaubt.
- **Alert-Editor und Vorschau** beziehen sich wie heute auf die Leinwand des Alerts, nicht auf eine Szene. Wo der Hintergrund der Szene durchscheint und wo die Zeile unter der Bühne eine Szenengröße nennt, gilt die erste Szene. „Rahmen entfernen“ heißt künftig „Größe der ersten Szene“.

**Mehrere Alerts je Regel bleiben möglich.** Die Zustellung passt schon je Seite an (Platz, Token) und fragt je Szene, ob der Alert darin liegt. Später kann eine Regel eine Liste von Alerts tragen, und jede Seite bekommt den ersten daraus, der in ihrer Szene liegt; die Frist ist dann die längste. Dafür darf nichts annehmen, dass alle Ziele dieselbe Szene bekommen oder dass ein Ereignis nur einen Alert kennt. Mehr hält dieser Entwurf nicht frei.

## Widgets je Szene ein- und ausblenden

- **Das Auge in der Zeile eines Widgets blendet es in dieser Szene ein oder aus (N)**, auch im laufenden Stream, sobald gespeichert wird. Die Live-Rückfrage (`live-ask.tsx`) kommt beim Speichern. Pult und „Widgets“ schalten sofort.
- **Ein Lauf je Widget bleibt (N).** `widget_live` behält seine eine Zeile je Widget mit `shown_at`, `hide_at` und Stand. Neu steht daneben nur, in welchen Szenen das Widget gerade zu sehen ist. Das erste Einblenden in irgendeiner Szene beginnt den Lauf wie heute. In einer weiteren Szene einzublenden setzt nichts zurück; sie zeigt denselben Stand. Ausblenden nimmt nur diese Szene heraus, mit der letzten endet der Lauf. Runde im Speicher, Zeitgeber und `shown_at` als Kennung bleiben damit, wie sie sind; ein Lauf je Szene bräuchte das alles mehrfach.
- **Hot Words (N):** eine Zählung je Kanal, in jeder Szene derselbe Stand. Blendet es sich nach seiner Frist selbst aus, endet der Lauf in allen Szenen. Neu beginnt die Zählung erst, wenn das Widget in keiner Szene mehr zu sehen war, oder wie heute mit festen Antworten aus dem Chat. `!hotwords` und die festen Antworten blenden in allen Szenen ein und aus, in denen das Widget liegt.
- **Text und Bild (F):** Wechsel und Zeitplan laufen gemeinsam ab dem ersten Einblenden. Eine später eingeschaltete Szene steigt mitten ein, alle Szenen zeigen zur selben Zeit dasselbe. Je Szene zu rechnen hieße eine eigene Startzeit je Szene in jeder Nachricht.
- **Liegen und eingeblendet sind bei Widgets zweierlei:** „Hinzufügen“ und „Entfernen“ sind Konfiguration (Platz, im Verlauf), das Auge ist Betrieb (nicht im Verlauf). Der Unterschied trägt, weil `!hotwords` nur dort einblendet, wo das Widget liegt. Entfernen und das Löschen einer Szene blenden dort aus; war es die letzte, endet der Lauf.
- **Sperren am Auge:** Darf ein Widget nicht eingeblendet werden (kein Chat-Platz, noch kein Eintrag, Kanal gesperrt), ist das Auge gesperrt, und der Grund steht in der Zeile, mit den Texten aus `widget-texts.ts`.
- **Nachrichten:** `widgets` geht je Seite mit der Größe ihrer Szene und nur mit den dort eingeblendeten Widgets hinaus, `widget_data` nur an diese Seiten. Beide behalten ihre Form.
- **Pult und „Widgets“ (N)** nennen, wo ein Widget eingeblendet ist („in Gaming, IRL“, „in 1 von 2 Szenen“). Der Schalter dort gilt für alle Szenen, in denen es liegt; mit nur einer Szene ist die Bedienung wie heute.
- **Topfi bekommt kein Auge (F).** Abschalten lässt er sich schon in Kanal › Topfi, dann spielt der Ersatz-Alert. Ein Auge in der Szene nähme nur das iframe weg, während Topfi weiter Aufträge annimmt; die Zeile verweist deshalb auf die Einstellung.

## Links, Medien, Sicherheit (F)

- Die erste Szene behält `/o/<token>` mit Rolle, Generation und `kv.link_gen`. Jede weitere hat `/s/<token>`: Kanal, eine neue Rolle und eine zufällige Link-Kennung statt einer Generation, unterschrieben wie bisher. Der Worker prüft die Unterschrift, das Kanal-Objekt danach, ob es die Kennung gibt. Stellen, die heute „Overlay, sonst Goal“ unterscheiden, behandeln die dritte Rolle ausdrücklich.
- **Neue Adresse** gilt je Szene und schließt nur deren Seiten (`link_rotated`). **Löschen** macht die Adresse endgültig ungültig; zurückgeholt bekommt eine Szene eine neue. Die erste Szene lässt sich umbenennen, aber nicht löschen.
- **Goal-Link:** unverändert, eigene Rolle, eigene Adresse, in OBS neben jede Szene legbar **(N)**.
- **Medien-Tor:** Das Token jeder Szene öffnet, was heute der Overlay-Link öffnet: jedes Medium des Kanals, dessen Adresse man kennt. **Das ist eine hingenommene Grenze, kein Schutz.** Eigene Dateien haben zufällige Adressen; die erfährt eine Seite nur über das, was ihre Szene zeigt. Sprachdateien nicht: Wer einen Szenen-Link, die Stimme und den genauen Text kennt, kann die Datei abrufen und so prüfen, ob dieser Text im Kanal schon gesprochen wurde, auch wenn der Alert in einer anderen Szene lag. Er erfährt dabei nichts außer dem Text, den er schon kennt; genau das kann der Overlay-Link heute. Eine Bindung an die je Szene ausgegebenen Medien bräuchte ein Verzeichnis ausgegebener Adressen je Szene samt Aufräumen und lohnt dafür nicht. Der Server schickt nie das Token einer Szene an die Seite einer anderen.

| Wer den Link einer Szene kennt, kann | |
|---|---|
| ihre Alerts und eingeblendeten Widgets mitlesen | ja, nur ihre |
| diese Szene in OBS leer machen (jüngstes `hello` gewinnt) | ja, wie heute |
| den Ablauf der anderen Szenen stören | nur verzögern: als Ziel kein `done` senden, höchstens bis zur Frist je Alert; abbrechen oder vorziehen kann er nichts |
| Medien des Kanals laden, deren Adresse er kennt oder errechnet | ja, wie heute beim Overlay-Link |
| die Topfi-Adresse mit Schlüssel lesen | nur beim Link der Topfi-Szene |
| auf andere Links schließen | nein |

## Datenmodell, Migration, Rückfall (F)

Im Code heißt die Sache `overlay`, weil `scene` dort schon den gebauten Alert meint; die Oberfläche sagt „Szene“.

- `overlay`: `id`, `record_id` (eindeutig), `name` (eindeutig, bis 40 Zeichen), `w`, `h`, Link-Kennung, `revision`, `updated_at`. Die erste Szene hat den festen Schlüssel `main` und **keine Zeile**: Größe und Link bleiben in `config.alert_box` und `kv.link_gen`, ihr Name ist eine Einstellung.
- `overlay_alert`: `overlay`, `alert_record_id`, `x`, `y`, `sw`, `on`; Schlüssel die ersten beiden zusammen, Index auf `alert_record_id`. Die `record_id` statt der `id`, weil ein Import die `id` neu vergibt und eine alte Zeile sonst einen fremden Alert ausschalten könnte. Eine Zeile heißt: Der Alert liegt in dieser Szene, `on` sagt, ob er dort an ist. Ohne Zeile liegt er dort nicht, auch nicht in `main`; sein Platz in `main` bleibt `frame`, die Koordinaten dieser Zeile sind leer.
- `widget_live_overlay`: `widget_id`, `overlay`, `run_at`, `shown_at`: wo ein laufendes Widget zu sehen ist und seit wann in dieser Szene. `run_at` ist das `shown_at` des Laufs in `widget_live`; eine Zeile zählt nur, wenn beide gleich sind. Ein weiteres `show` für dieselbe Szene lässt `shown_at` stehen; gebraucht wird es erst von fremden Seiten ([html-widgets.md](html-widgets.md)). Wer `widget_live` löscht (Ausblenden der letzten Szene, Frist, Sperre, Löschen des Widgets), löscht diese Zeilen mit. **Ein Lauf ohne Zeile mit passendem `run_at` gilt als eingeblendet in `main`**; das kommt nur nach einem Rückfall vor.
- `widget_place` bleibt, `overlay` nimmt dort die `record_id` auf. Wo Topfi liegt, steht in `kv.topfi`; ohne Angabe `main`. Der Rückfallstand lässt diese Angabe beim Speichern stehen.
- **Ein Platz in einer unbekannten Szene oder für einen unbekannten Alert zählt nicht**: nicht gezeigt, nicht exportiert. Solche Zeilen bleiben nach dem Löschen einer Szene stehen, damit das Zurückholen sie wieder gelten lässt, und verschwinden erst, wenn der Verlauf weder die Szene noch den Alert oder das Widget mehr nennt. Früher sähe der fehlende Platz wie eine Änderung am Alert oder Widget aus.
- **Obergrenze: 20 Szenen**, `WIDGET_PLACE_LIMIT` steigt auf 20. Der Server trägt weit mehr: Ein Kanal-Objekt nimmt bis zu 32.768 Sockets an, ausgehende Nachrichten kosten nichts, eingehende zählen 20 zu 1. Eine Zustellung liest höchstens 20 Zeilen und sendet 20 Nachrichten, eine kopierte Szene schreibt höchstens 120 Zeilen (100 Alerts, 20 Widgets). Die Grenze kommt von OBS: Jede offene Szene ist eine eigene Browser-Instanz und dekodiert jedes Alert-Video mit, das in ihr liegt **(U, Handversuch nach PR 3)**. 20 hält Export, Import und Listen überschaubar und lässt sich anheben.
- **Migration 19** (Produktion steht auf 18) legt die drei Tabellen an und trägt für jedes gerade eingeblendete Widget `main` ein, `run_at` und `shown_at` gleich dem des Laufs. Sonst fasst sie keine Daten an.
- **Migration 22** trägt jeden Alert ohne Zeile für `main` dort eingeschaltet ein; sonst fasst sie nichts an. Ab da heißt die Zeile „liegt hier“. **Einen Rückfall gibt es danach nicht:** Älterer Code startet auf einem so migrierten Kanal nicht, ein Fehler wird mit einer neuen Version behoben.
- **Rückfallstand für Schema 19**, der Kanal war in Benutzung; er gilt nur für Kanäle auf diesem Schema. PR 1 wird vorher veröffentlicht: Er duldet Schema 19, zeigt ein Widget ohne Platz in `main` nicht und liest einen Verlauf, der Einträge der neuen Art enthält. Im Rückfall gibt es nur die erste Szene: **Alle** Alerts spielen dort, auch ausgeschaltete, und jedes laufende Widget ist dort zu sehen, wenn es dort liegt. Löschen, Zurückholen und das Einspielen einer Sicherung bleiben dort gesperrt wie heute auf jedem neueren Schema (`delete_locked`). Nur Widgets lassen sich auch dort löschen. Eines ohne Platz in `main` lässt sich dort nicht einblenden (`widget_not_placed`), auch `!hotwords` tut dann nichts. Ein Alert, dessen `started` beim Rückfall noch fehlte, kann dort wie heute höchstens einmal erneut spielen. Was dort angelegt oder verschoben wird, stimmt nach der Rückkehr ohne Abgleich, weil die erste Szene nur aus `alert` und `frame` liest; ein dort angelegter Alert ist danach in der ersten Szene eingeschaltet und sonst aus, ein dort eingeblendetes Widget in der ersten Szene zu sehen. Die dort entstandenen Stände im Verlauf nennen keine Plätze je Szene: Zurückholen lässt die heutigen stehen, meldet einen Alert mit solchen Plätzen aber als seitdem geändert. Die OBS-Quellen weiterer Szenen müssen nach der Rückkehr neu geladen werden.

## API, Rollen, Verlauf, Export (F)

Unter `/api/c/:id`; Ändern verlangt Revision und `record_id` wie bei Widgets.

| Route | Rollen | Vertrag |
|---|---|---|
| `GET /overlays` | `owner`, `manager`, `admin` | je Szene: Schlüssel, Revision, Name, Größe, Adresse, Zahl der Alerts und Widgets, ob Topfi darin liegt, Zahl der verbundenen Seiten |
| `POST /overlays` | dieselben | Name, Größe, optional `copy_of`; Fehler `overlay_limit`, `validation_failed`, `overlay_not_found` |
| `PUT /overlays/:key` | dieselben | nur Name |
| `PUT /overlays/:key/content` | dieselben | alles Geänderte einer Szene, alles oder nichts; `placed` legt einen Alert oder ein Widget hinein oder nimmt es heraus und holt Topfi aus der gesehenen Szene her; dazu Name, Einstellungen und Adresse von Widgets und `shown: "auto"`; Vertrag in der Spec |
| `POST /overlays/:key/rotate` | `owner`, `admin` **(N)** | neue Adresse |
| `DELETE /overlays/:key` | `owner`, `manager`, `admin` **(N)** | einziger Weg, eine Szene zu löschen; Fehler `topfi_inside`, `overlay_required` (erste Szene), `overlay_not_found` |
| `POST /alerts` | wie heute | der Alert liegt in keiner Szene; optional `copy_of` (`record_id` des Originals) übernimmt Szenen, Zustand und Plätze |
| `PUT /widgets/:id` | wie heute | Name und Einstellungen |
| `POST /widgets/:id/show`, `…/hide` | wie heute | alle Szenen, in denen das Widget liegt; optional `expected_record_id` |
| `PUT /topfi` | wie heute | Einstellungen; den Platz ändert `…/content` |
| `PUT /topfi/overlay` | wie Topfi-Einstellungen | verlegt Topfi, optional nur aus der erwarteten Szene (`expected`); liegt er schon dort, geschieht nichts; Fehler `topfi_busy`, `overlay_not_found`, `revision_conflict` |
| `GET /alerts`, `GET /widgets` | wie heute | je Alert: Platz und Zustand je Szene, in der er liegt; je Widget: Platz je Szene und `shown_in` |
| `GET /status` | wie heute | `overlay_socket.connected` heißt: mindestens eine Szene ist verbunden; neu `scenes` je Szene |

- **Verlauf:** neue Elementart `overlay` (Name, Größe; nie die Adresse), zurückholbar. Platz und Zustand eines Alerts je Szene gehören zu seinem Stand; beides zu ändern ist wie heute beim Platz eine Änderung am Alert. Das Kopieren einer Szene nennt Alerts und Widgets im Eintrag, erhöht ihre Revision aber nicht, denn es überschreibt nichts, woran jemand arbeiten könnte. Wo ein Widget eingeblendet ist, steht nicht im Verlauf. Einem alten Stand ohne diese Angabe lässt das Zurückholen die heutigen Szenen. Zurückholen und Zurücknehmen löschen nie eine Szene und ändern nie eine Adresse; sie stehen auch Managern offen. Ein zurückgenommener Import lässt eine angelegte Szene leer stehen. Der Eintrag zum Anlegen oder Kopieren einer Szene ist als Ganzes nicht zurücknehmbar. Die Szene von Topfi gehört zum Stand seiner Einstellungen: Zurückholen verlegt ihn mit, solange er nicht beschäftigt ist; gibt es die Szene nicht mehr, bleibt er, wo er ist (`overlay_missing`).
- **Export:** neuer Schlüssel `overlays` (Schlüssel, Name, Größe, nie Adresse), dazu je Alert Platz und Zustand je Szene, in der er liegt, auch der ersten, je Widget die Plätze. `overlays` und die Liste je Alert stehen immer da; eine leere heißt, er liegt nirgends. Eingeblendetes wird wie heute nicht exportiert. `EXPORT_VERSION` ist 2, denn Version 1 konnte „liegt nicht in der ersten Szene“ nicht sagen; ein Stand, der nur Version 1 kennt, lehnt die Datei ab.
- **Import:** **Der Schlüssel `main` geht immer auf die erste Szene, wie sie auch heißt.** Nur weitere Szenen werden nach dem Namen zugeordnet: Eine gleichnamige behält ihre Adresse, eine fehlende wird angelegt, nicht genannte bleiben bestehen. Dateien der Version 1 gelten weiter: Ohne Angabe liegt dort jeder Alert in der ersten Szene und ist an. Version 2 gilt wörtlich; fehlt `overlays` oder die Liste eines Alerts, lehnt der Import ab. Über 20 Szenen lehnt er ab, bevor etwas geändert ist. Ein Widget braucht keinen Platz in der ersten Szene. Plätze in unbekannten Szenen und Widgets unbekannter Art entfallen und werden genannt.
- Neue Routen und Methoden stehen in der Inventur (`tests/worker/changes-coverage.test.ts`).

## Oberfläche (F)

- **Leiste:** neuer Ort „Szenen“ zwischen „Regeln“ und „Alerts“ **(N)**, „Alerts › Szene“ entfällt, `#alerts/szene` führt zu `#szenen`. Mit acht Orten gelten bis 619 px Fensterhöhe eine Eintragshöhe von 44 px, 2 px Abstand und „Suchen“ 36 px als Symbol: 56 + 8 × 44 + 7 × 2 + 36 + 12 = 470 px. Darüber bleibt es bei 58 px (618 px mit „Suchen“).
- **„Widgets“** bleibt die Liste aller Widgets **(N)** und nennt je Widget seine Szenen. „Hinzufügen zu“ nennt die übrigen Szenen und legt das Widget im Entwurf hinein. **Kanal › Verbindung** verweist für Overlay-Links auf „Szenen“ und behält den Goal-Link.
- **Aus der Szene zum Inhalt:** Den Inhalt eines Widgets stellt man in der rechten Spalte ein, ein Doppelklick auf der Bühne führt in sein erstes Feld. Bei Alerts und Topfi führt die Spalte in den Alert-Editor und zu Topfis Einstellung, beim Alert auch ein Doppelklick. „Zurück“ führt wieder in die Szene. Mit Ungespeichertem fragt der Wechsel: Abbrechen, Verwerfen, Speichern.
- **Das Auge (N)** ist in jeder Zeile des Szenen-Editors der Schalter für diese Szene: bei Widgets eingeblendet oder nicht, bei Alerts läuft hier oder nicht **(N)**; er gilt mit „Speichern“. Einen zweiten Schalter für alle Szenen gibt es in der Szene nicht. Ausgeschaltetes bleibt in der Liste, mit „aus“, und fehlt auf der Bühne; sein Umriss erscheint dort, solange Zeiger oder Fokus auf seiner Zeile oder einem seiner Platzfelder ist, und lässt sich ziehen.
- **Die Liste** zeigt nur, was in der Szene liegt. Anderes holt „Hinzufügen“ aus einem Fenster. „Testen“ spielt einen Alert im Szenenbild, auf Wunsch zusätzlich in OBS.
- **„Nur Gewähltes“** unter der Bühne ändert nichts am Stream; „Alle einblenden“ gibt es nicht, damit niemand versehentlich alles auf Sendung schaltet.
- **Kopfzeile:** „Overlay getrennt“ erscheint nur noch, wenn keine Szene verbunden ist, und heißt dann „Keine Szene verbunden“. Welche einzelne Szene fehlt, zeigt die Liste; eine Szene, die nie in OBS liegt, soll nicht dauernd warnen.
- **Pult:** Die Bühne zeigt eine wählbare Szene, voreingestellt die erste.

```
Szenen                                                          [+ Szene]
──────────────────────────────────────────────────────────────────────────
Gaming   1920 × 1080   12 Alerts · 3 Widgets · Topfi   ● verbunden      [URL kopieren] [Bearbeiten]
IRL      1080 × 1920    1 Alert  · 2 Widgets           ● verbunden      [URL kopieren] [Bearbeiten]
Pause    1920 × 1080    2 Alerts · 2 Widgets           ○ nicht geöffnet [URL kopieren] [Bearbeiten]
In OBS: je Szene eine Browserquelle in ihrer Größe, „Audio über OBS steuern“ an.
```

```
‹ Szenen   IRL                                   [Gespeicherten Stand zeigen] [Testen]
──────────────────────────────────────────────────────────────────────────────────────
 In dieser Szene [Hinzufügen] │ 1080 × 1920 · verbunden     │ IRL            [Umbenennen]
 [Suchen]                     │ ┌──────────────┐            │ Format und Größe
 Widgets                      │ │              │            │ 1080 × 1920  [Größe kopieren]
  ◉ Sponsoren   an        ✕   │ │  [Sponsoren] │            │ Adresse
  ○ Hot Words   kein Chat-P.  │ │              │            │ [URL kopieren] [Neue Adresse]
 Alerts                       │ └──────────────┘            │
  ◉ Raid        spielt hier ✕ │ Hintergrund · Nur Gewähltes │ [Szene löschen]
──────────────────────────────────────────────────────────────────────────────────────
◉ an in dieser Szene   ○ aus   ✕ entfernen   rechts: ohne Auswahl die Szene
```

„Neue Adresse“ sehen nur Besitzer und Admins, „Szene löschen“ auch Manager. In der Liste hat jede weitere Szene „Löschen“ mit derselben Rückfrage und Sperre; die erste Szene sagt im Editor, dass sie sich nicht löschen lässt. In der Liste der Szenen zählt „Alerts“ die dort eingeschalteten.

## Weitere Grenzfälle

| Fall | Verhalten |
|---|---|
| Szene gelöscht, OBS offen | Seite leert sich; Alerts, die nur dort liefen, zeigen die Warnung; Widgets sind dort ausgeblendet, ein Lauf ohne weitere Szene endet |
| Hot Words läuft in „Gaming“, wird in „IRL“ eingeblendet | „IRL“ zeigt sofort den laufenden Stand; die Zählung geht weiter |
| Hot Words blendet sich selbst aus | in allen Szenen zugleich |
| Widget ist in einer Szene eingeblendet, in der anderen aus; Rückfall | es ist in der ersten Szene zu sehen, sobald es dort liegt, auch wenn es dort aus war |
| Alert gelöscht | seine Plätze zählen nicht mehr und gelten beim Zurückholen wieder, soweit die Szenen noch bestehen |
| Größe einer Szene geändert | Prozentwerte bleiben, verbundene Seiten passen sich an, die OBS-Quelle stellt der Nutzer um |
| Dasselbe Widget in zwei sichtbaren Szenen | steht zweimal im Bild, mit demselben Stand |
| Seite aus der Zeit vor der Änderung noch offen | spielt weiter als erste Szene |
| Alert wird in einer Szene ein- oder ausgeschaltet, während er wartet | zählt der Stand beim Senden |
| Seite verarbeitet einen Alert erst nach der Frist, etwa nach einem langen Netzhänger | er spielt dort noch in voller Länge. Ist nur eine Seite offen, beendet ihn der nächste Alert; hat eine andere Seite derselben Szene übernommen, können sich beide überschneiden |
| „Erneut abspielen“ | nimmt die gespeicherte Szene und spielt in den heutigen Szenen des Alerts, je am heutigen Platz. Ist der Alert gelöscht: nur in den Szenen von damals, je am damaligen Platz; gibt es keine mehr, `replay_overlay_gone` |
| Kanal gesperrt | alle Seiten schließen wie heute, die Adressen gelten danach weiter |

## Prüfung

1. Nur die erste Szene: Ein vor der Änderung erzeugter Link zeigt Alerts, Topfi und Widgets wie zuvor, jeder Alert liegt auf demselben Pixel. Die bestehenden Tests der Wiedergabe laufen bis auf die zum Neueinreihen unverändert.
2. Verlorene Quittung: Verbindung reißt nach dem Senden vor `started` ab, mit einem und mit zwei Zielen; ein `started` trifft erst nach dem Abriss eines anderen Ziels ein. Der Alert wird in keinem Fall ein zweites Mal gesendet.
3. Versetztes Ende: Ein Ziel meldet `done`, das andere 1,5 s später. Der nächste Alert geht erst nach dem zweiten `done` hinaus, an beide zugleich. Ein Ziel meldet nie: Schluss an der Frist. Ein Ziel trennt sich: Schluss mit seinem `done` nach dem Wiederverbinden, sonst an der Frist. Ein verspätetes `started` nach `done` öffnet das Ziel nicht wieder.
4. Drei Szenen offen, der Alert ist in zweien eingeschaltet: genau diese zwei bekommen ihn mit eigenem Platz und Token. Seite kommt mittendrin dazu. Alert in keiner Szene.
5. Wartefrist über `nextWake()`: acht Alerts für eine geschlossene Szene gehen kurz nacheinander ein, danach einer für eine offene. Die acht verfallen zusammen 15 s nach Eingang, der neunte spielt dann sofort. Gar keine Seite offen: 120 s.
6. Topfi verlegen: während eines Auftrags abgelehnt; danach iframe, CSP und `topfi_msg` nur in der neuen Szene, ein `topfi_msg` der alten Seite wird verworfen. Die Topfi-Szene lässt sich nicht löschen. OBS-Szenenwechsel nur an eine Seite mit `obs`.
7. Tokens gelten nur für ihre Rolle und Szene; nach neuer Adresse, Löschen und Zurückholen ist das alte tot. Keine Nachricht an eine Szene enthält das Token einer anderen.
8. Rückfall als ein Ablauf: auf Schema 19 gehen, Alert in der ersten Szene ausschalten, zurück auf PR 1; dort einen Alert mit Regel anlegen und einen verschieben, Löschen und Einspielen einer Sicherung werden abgelehnt; wieder hoch. Alle Alerts des Rückfalls spielen am `/o`-Link an ihrem Platz, keiner endet mit `no_scene`.
9. Import: Sicherung mit umbenannter erster Szene, alter Export ohne Szenen, zu viele Szenen, Manager nimmt den Import zurück. Danach spielt der unveränderte `/o`-Link seine Alerts.
10. Widgets: in A einblenden, dann in B (Stand bleibt, `shown_at` gleich), in A ausblenden (B läuft weiter), in B ausblenden (Lauf endet, nächstes Einblenden zählt neu). Frist, `!hotwords`, Entfernen und Szene löschen. Jede Seite bekommt nur, was in ihrer Szene eingeblendet ist. Rückfall mit einem Lauf ohne Szenenzeile.
11. E2E: Szene als Kopie anlegen, Alert mit dem Auge ausschalten, zwei Seiten nebeneinander, Test abspielen; Widget mit dem Auge einblenden, gesperrtes Auge mit Grund; „Nur Gewähltes“ ändert nichts an den Seiten. Leiste bei 1280 × 470 und 1519 × 739 ohne Überlauf.
12. Von Hand in OBS **(U)**: der Versuch oben vor PR 3; danach drei Szenen mit demselben Video-Alert, CPU-Last von OBS gegen eine Szene, Wechsel mitten im Alert.

## Aufteilung in PRs

| PR | Inhalt | Wirkung für sich |
|---|---|---|
| 1 | Rückfallstand: Schema 19 dulden, Widget ohne Platz in `main` nicht zeigen, Verlauf mit Einträgen der neuen Art lesen | keine; wird vor PR 2 veröffentlicht |
| 2 | Zustellung mit einer Szene umbauen: Ziele statt Besitzer, Ende nach allen Zielen, kein Neueinreihen nach dem Senden, `place` und Token je Seite; Migration 19 | eine Szene, ein Link, dieselben Plätze. Einzige Änderung: Reißt die Verbindung beim Start eines Alerts ab, kommt er nicht noch einmal. |
| 3a | Wiedergabe: Link `/s/<token>`, Seite je Szene, Medien-Tor für die neue Rolle, Zustellung je Szene, Wartefrist, Replay, Topfi-Szene, `obs`, Vorladen, ein Widget-Lauf in mehreren Szenen, `scenes` im Status, Szenenangaben in den Ständen des Verlaufs | mit einer Szene wie nach PR 2, bis auf vier Kleinigkeiten: „Erneut abspielen“ nimmt den heutigen Platz; ein spätes `started` bekommt `stop`; `show` für ein sichtbares Widget beginnt nicht neu; die Seite meldet `obs`. Weitere Szenen lassen sich noch nicht anlegen |
| 3b | Verwaltung: Routen für Szenen, Plätze, Ein- und Ausschalten von Alerts je Szene, Einblenden von Widgets je Szene (`overlay` an `show` und `hide`), Topfi verlegen, Szenen im Verlauf, Export und Import (Widgets ohne Platz in `main` und unbekannte Arten lehnen eine Sicherung nicht mehr ab) | weitere Szenen über die API nutzbar |
| 4 | Dashboard: Ort „Szenen“ mit Liste und Editor, das Auge als Schalter samt Sperren und Live-Rückfrage, umbenannte Werkzeuge der Vorschau, Szenen je Widget in Pult und „Widgets“, Hinweise in Galerie, Regel, Widgets und Pult, Leiste, Kopfzeile, Anleitung für OBS | macht alles zugänglich |

PR 2 bis 4 erscheinen in einem gemeinsamen Release; Rückweg ist der Stand aus PR 1. Vor 3b gibt es keinen Weg, einen Alert in der ersten Szene auszuschalten oder in einer anderen einzuschalten, auch nicht über den Import; Einblenden wirkt bis dahin wie heute. Der Handversuch zum Ton liegt vor 3a, der zur Last nach 3b. Jeder PR zieht Spec und `AGENTS.md` nach: 2.3 Nr. 4 (Ziele statt eines Besitzers, kein Neueinreihen nach dem Senden) und Nr. 8 (eine Bühne, ein Halter, mehrere Seiten); PR 4 dazu `DESIGN.md` und die README.

## Belege

- obs-browser, `obs-browser-source.cpp` und `obs-browser-plugin.cpp` (Stand `master`): `SetShowing` und `SetActive` senden die beiden Ereignisse nur bei einem Wechsel; `reroute_audio` und `shutdown` sind ab Werk aus; mit `reroute_audio` wird die Seite stumm geschaltet und ihr Ton über `obs_source_output_audio` an OBS gereicht.
- OBS Studio, `libobs/obs-audio.c`: Der Mix entsteht aus `obs_source_enum_active_tree` über die Ausgabekanäle. Doku „Source API Reference“: `obs_source_active` („shown on the final mix“), `obs_source_showing` („displayed anywhere at all“).
- Cloudflare, Durable Objects: `acceptWebSocket` (höchstens 32.768 Sockets, zehn Tags je Socket), „Pricing“ (ausgehende Nachrichten frei, eingehende 20 zu 1).
- Nicht belegt, deshalb im Handversuch: verschachtelte Szenen und Studio-Modus im Ton, Zeitgeber und Video-Dekodierung einer verborgenen Seite, die Last mehrerer Szenen.
