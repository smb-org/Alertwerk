# Fremde und eigene HTML-Widgets

Vorschlag für #270 unter dem Epic #264, noch nicht freigegeben. Er baut auf [widgets-und-hot-words.md](widgets-und-hot-words.md) auf, ergänzt [alertwerk-spec.md](alertwerk-spec.md) (2.3, 7.5, 7.6) und beschreibt Verhalten und Verträge, keinen Code. Er kommt ohne Szenen (#271, [szenen.md](szenen.md)) aus; was mit ihnen besser wird, steht am jeweiligen Ort.

Herkunft der Aussagen: **(N)** vom Nutzer entschieden (Issue, Epic oder [ui-optimierungen.md](ui-optimierungen.md)), **(F)** Festlegung dieses Entwurfs, **(U)** ungeprüft. Was nichts trägt, folgt aus dem Code oder aus der Doku am Ende.

## Das musst du entscheiden

1. **Reicht es, zuerst nur fremde Seiten über ihre Adresse einzubinden, und eigener Code folgt danach?**
   Empfehlung: ja. Du fügst die Adresse ein, die du heute in OBS als Browserquelle einträgst, etwa für die geteilte Win-Challenge. Welche Widgets in der strengen Abschottung laufen, zeigt erst ein Test in OBS. Beides auf einmal hieße mehr Arbeit, bevor du das weißt.
2. **Darf eigener Code, der in Alertwerk gespeichert wird, nur aus HTML und CSS bestehen, ohne JavaScript?**
   Empfehlung: ja. Damit gehen Rahmen, Schriftzüge und Animationen, und der Code kann nichts ausspähen. Wer JavaScript braucht, legt die Seite bei einem Webspace ab und bindet sie über die Adresse ein. JavaScript in Alertwerk hieße, fremde Programme unter der eigenen Adresse auszuliefern und dauerhaft abzusichern.
3. **Bekommen diese Widgets Daten aus deinem Kanal, etwa Subs oder Chat?**
   Empfehlung: nein. Ein fremdes Widget holt sich seine Daten bei seinem eigenen Dienst. Daten zu liefern hieße, Namen und Nachrichten deiner Zuschauer an Dritte zu geben und eine Schnittstelle zu pflegen, die sich kaum noch ändern lässt.
4. **Dürfen Manager Adressen und Code eintragen, wie sie heute Alerts und Widgets ändern?**
   Empfehlung: ja. „Änderungen“ zeigt, wer es war. Bedenke: Der Betreiber einer eingetragenen Seite sieht die IP-Adresse des Rechners, auf dem OBS läuft. Dürfte es nur der Besitzer, bräuchte es eine eigene Rechteprüfung für einzelne Felder, und Manager könnten dir ein Widget nicht fertig einrichten.
5. **Ist es in Ordnung, dass Alertwerk die Adresse einer fremden Seite nach dem Speichern nicht mehr anzeigt und du sie nach einem Import oder nach dem Zurückholen neu eintragen musst?**
   Empfehlung: ja, denn solche Adressen enthalten oft einen Schlüssel. Bei Discord-Webhooks ist es heute genauso: Du siehst nur Name und Host. Bliebe die Adresse sichtbar, stünde sie samt Schlüssel im Verlauf und in jeder Exportdatei, auch wenn du sie längst ersetzt hast.

## Ziel und Nicht-Ziele

Widgets von anderen lassen sich einbinden, dazu eigene aus HTML und CSS **(N)**. Fremder Code kommt nicht an Alerts, Zugangsdaten oder den Overlay-Link **(N)**.

Nicht-Ziele **(F)**:

- Ereignisdaten, eine Schnittstelle für Widget-Autoren, ein Verzeichnis geteilter Widgets.
- Code, der für den Widget-Editor von StreamElements geschrieben ist und dessen Ereignisse erwartet. Ob sich fertige StreamElements-Overlays über ihre Adresse einbinden lassen, muss ein Versuch zeigen **(U)**.
- Bilder aus „Material“ in eigenem Code, ein Code-Editor mit Hervorhebung, Bedienung mit der Maus im Overlay.

## Was heute gilt

- **Schichten:** Topfi liegt unten, die Widgets darüber, Alerts oben. Widgets nehmen keine Mausklicks an (`src/stage.ts`).
- **Rahmen gibt es nur für Topfi.** Die Sicherheitsregeln der Overlay-Seite (Content-Security-Policy, kurz CSP) erlauben genau Topfis Adresse, sonst `frame-src 'none'`. Topfis Rahmen hat kein `sandbox` und ist kein Vorbild für fremden Code. Die enge Regel schützt aber seinen Schlüssel: Der steht hinter dem `#`, und bei einer Umleitung gibt der Browser diesen Teil an das neue Ziel weiter, sofern es keinen eigenen hat.
- **Nachrichten aus Rahmen** nimmt die Seite nur an, wenn Herkunft und Fenster zu Topfi gehören (`handleTopfiMessage`).
- **Was in der Overlay-Seite steckt:** der Overlay-Link in Adresse und Skript, derselbe Schlüssel als `?t=` an jeder Mediendatei, die Topfi-Adresse mit Schlüssel und, falls eingerichtet, das OBS-Passwort hinter dem `#` der Adresse.
- **Das Dashboard** lässt gar keine Rahmen zu (`default-src 'none'`, kein `frame-src`). Seine Sitzung liegt in einem Cookie, das Skripte nicht lesen können (`HttpOnly`, `SameSite=Lax`).
- **`renderWidgets` baut die Schicht bei jeder Nachricht `widgets` neu auf**, also nach jedem Verbinden und wenn irgendein Widget umschaltet. Ein Rahmen würde jedes Mal neu laden.
- **Einstellungen** eines Widgets stehen vollständig in API-Antwort, Verlauf und Export. **Webhook-Adressen** dagegen liegen verschlüsselt in `kv.webhook_targets`. Die API nennt nur Name und Host, der Verlauf nur, dass es sie gab, mit Host. Zurückholen lassen sie sich nicht, der Export kennt nur den Namen.
- **Verbindung:** Bleibt die Antwort auf das Lebenszeichen 45 s aus, schließt die Overlay-Seite den Socket und verbindet sich neu.

## Wege

| Weg | Dafür | Dagegen |
|---|---|---|
| **A: Fremde Seite über ihre Adresse, in einem abgeschotteten Rahmen** | Deckt beide Beispiele aus dem Issue ab und nimmt auch selbst gehosteten Code auf. | Braucht einen fremden Dienst. Ausfälle erkennt Alertwerk nicht, und nicht jedes Widget läuft im strengen Rahmen. |
| B: Eigener Code, in Alertwerk gespeichert | Kein Webspace nötig, der Code steht in Verlauf und Export. | Alertwerk liefert den Code selbst aus und muss ihn deshalb selbst abschotten. Eine Win-Challenge mit Zählstand geht ohne JavaScript nicht. |
| C: Nichts bauen, fremde Widgets bleiben eigene Browserquellen in OBS | Beste Trennung von den Alerts, kein Aufwand. | Kein Ein- und Ausblenden im Pult, kein Platz in der Szene. Das ist der Zustand, von dem das Epic wegwill. |

**Empfehlung: erst A, dann B ohne JavaScript, als getrennte PRs (F).** Der erste Schritt kann keinen Code speichern, keine Daten liefern und keinen Ausfall melden. C bleibt der richtige Rat für ein Widget, das OBS ausbremst oder im strengen Rahmen nicht läuft.

## Der empfohlene Weg

### Zwei neue Arten (F)

| | „Fremde Seite“ | „Eigener Code“ |
|---|---|---|
| Einstellungen | Breite, Höhe; die Adresse liegt getrennt | HTML mit `<style>`, Breite, Höhe |
| Grenzen | `https`, bis 2 048 Zeichen, ohne Benutzername und Passwort, nicht Alertwerks eigene Adresse | 8 KiB |
| JavaScript | ja, ohne eigene Herkunft | nein |
| Höchstens je Kanal | 5 | 5 |

- Breite und Höhe sind die Pixel, die die Seite als ihr Fenster sieht, je 100 bis 1 920, Vorgabe 800 × 600 wie eine neue Browserquelle in OBS. Daraus folgt das Seitenverhältnis. Der Platz bleibt links, oben und Breite in Prozent; der Rahmen wird als Ganzes skaliert.
- Beide Arten brauchen keinen Chat und keinen Alarm. Alertwerk ruft eine eingetragene Adresse nie selbst ab.
- Vorausgesetzt ist, was #268 und #269 ebenfalls brauchen: mehrere Widgets derselben Art, Maße je Widget, eine Liste auf der Seite „Widgets“ und kein Ausblenden nach sechs Stunden. Kommt #270 früher, gehört das in PR 1 und 2.

### Eine Rahmenadresse für beide Arten (F)

- Die Overlay-Seite bindet nie eine fremde Adresse ein, sondern eine **Rahmenadresse** von Alertwerk. Ihre CSP behält Topfis enge Regel und bekommt nur `'self'` dazu. Das gilt immer, eine neue Adresse verlangt also kein Neuladen des Overlays.
- Die Rahmenadresse nennt Kanal, Widget und eine Kennung des Inhalts und ist unterschrieben wie die Links, aber mit eigenem Zweck: Als Overlay-Link gilt sie nicht, und umgekehrt. Die Kennung wechselt nur mit der Adresse oder dem Code, nicht mit Name, Platz oder Größe; die Revision taugt dafür nicht, sie steigt bei jeder Änderung. Die Unterschrift wird vor jedem Zugriff auf das Kanal-Objekt geprüft (Regel 12). Der Overlay-Link kommt darin nicht vor.
- Unterschrieben wird einmal je Kanal, und das Ergebnis liegt wie `overlay_media_token` fertig in `kv`: Die Nachricht `widgets` entsteht synchron, das Unterschreiben nicht. Widget und Kennung prüft das Kanal-Objekt. Die Kennung ist bei einer Adresse zufällig, bei Code sein Fingerabdruck.
- Mit Szenen (#271, [szenen.md](szenen.md)) gilt alles Folgende samt Seitenberechtigung, Aufräumen und `hello.caps` für die Seite jeder Szene, auch `/s/<token>`. Die CSP einer Szene ohne Topfi erlaubt dann `frame-src 'self'` statt `'none'`. Wer von beiden zuletzt gebaut wird, zieht das nach.
- **„Fremde Seite“:** Der Worker setzt die gespeicherte Adresse in eine kleine Zwischenseite ein, die nur den fremden Rahmen enthält. Sie hat kein Skript und kein Geheimnis außer dieser Adresse. Ihre CSP: `default-src 'none'`, `frame-src https:`, Stile nur mit Einmal-Kennung, `base-uri 'none'`, `form-action 'none'`, `frame-ancestors 'self'`. Nur hier darf eine fremde Seite auf andere `https`-Adressen umleiten. Die Zwischenseite gibt es nur, solange das Widget eingeblendet ist, sonst 404.
- **„Eigener Code“:** Der Worker liefert den Code selbst, mit `sandbox` ohne Freigaben, `default-src 'none'`, `style-src 'unsafe-inline'`, `img-src https: data:`, `font-src https: data:`, `base-uri 'none'`, `form-action 'none'` und `frame-ancestors 'self'`. Skripte, Weiterleitungen per `<meta>` und Rahmen im Rahmen gehen damit nicht, auch wenn jemand die Adresse direkt öffnet.
- Beide Antworten tragen `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff` und `Cache-Control: no-store`.
- `srcdoc` statt einer Rahmenadresse geht nicht: Ein solches Dokument erbt die CSP der Overlay-Seite.
- Eigene Medien fehlen im Code, weil ihr Schlüssel heute der Overlay-Link ist. Bilder kommen von einer `https`-Adresse oder stehen als `data:` im Code. Stylesheets von außen, etwa Google Fonts über `<link>`, gehen nicht.

### Abschottung der fremden Seite: streng beginnen (F)

- Der fremde Rahmen in der Zwischenseite bekommt `sandbox="allow-scripts"`, `referrerpolicy="no-referrer"` und kein `allow`. Das `sandbox` sitzt genau dort, denn ein innerer Rahmen erbt jede Einschränkung des äußeren.
- Die Seite hat damit **gar keine Herkunft**. Sie bleibt von Alertwerk, Topfi und anderen Widgets getrennt, auch wenn sie sich später auf Alertwerks eigene Adresse umleitet. Gesperrt sind außerdem: Hauptfenster umleiten, neue Fenster, Downloads, Dialoge, Formulare.
- **Der Preis:** Zugriffe auf `localStorage` und Cookies enden mit einem Fehler. Abfragen an den eigenen Server gelten als fremd (`Origin: null`), ebenso eigene Schriften und Skripte vom Typ `module`; sie laden nur, wenn der Dienst das ausdrücklich erlaubt. Rechne damit, dass ein Teil der modernen Widgets so nicht läuft **(U)**.
- **Der Test in OBS nach PR 1 entscheidet**, mit echten Widgets. Gelockert wird auf `allow-scripts allow-same-origin`, die Seite behält dann ihre eigene Herkunft. Bedingungen, alle zusammen:
  1. Ein Widget, das gebraucht wird, scheitert nachweislich nur daran.
  2. Jede HTML-Seite von Alertwerk außer den Rahmenadressen verbietet das Einbetten. Heute fehlt das der Goal-Seite. Ein Test geht alle Seiten durch.
  3. Topfis Adresse ist als fremde Seite gesperrt, und der Entwurf nennt als Restrisiko, dass zwei Widgets derselben Website einander lesen können.
- Die Lockerung gilt dann für die ganze Art. Einen Schalter je Widget gibt es nicht.

### Seitenberechtigung in OBS (F)

- OBS gibt jedem Rahmen `window.obsstudio`. In der Voreinstellung (Stufe 1 von 5) lässt sich damit abfragen, ob gestreamt oder aufgenommen wird, ab Stufe 4 die Szene wechseln, in Stufe 5 der Stream beenden. Alertwerk selbst ruft davon nichts auf; Szenen wechselt es über den OBS-WebSocket.
- Die Overlay-Seite fragt ihre Stufe beim Laden mit `getControlLevel` ab, was in jeder Stufe erlaubt ist. **Über Stufe 1, oder wenn OBS nicht antwortet, legt sie keinen fremden Rahmen an.** Außerhalb von OBS fehlt `window.obsstudio`, dann gibt es nichts zu schützen. Eine Änderung der Stufe lädt die Quelle in OBS ohnehin neu.
- Gemeldet wird es ohne neuen Vertrag: Die Seite nennt ihre Fähigkeit für fremde Seiten in `hello.caps` nur, wenn die Stufe passt. Dafür wartet sie vor dem ersten Verbinden höchstens 0,5 s auf die Antwort. Das Pult sagt: „OBS kann diese Seite nicht zeigen. Stell die Seitenberechtigungen der Browserquelle auf die Voreinstellung und lade sie neu.“
- Eigener Code hat keine Skripte und ist nicht betroffen.

### Ereignisdaten (F)

Keine. Die Overlay-Seite schickt nichts in den Rahmen und liest nichts daraus. Zeigt sich später ein Bedarf, wäre ein einzelner Zählerstand der kleinste nächste Schritt, denn er enthält keine Personendaten.

### Ein- und Ausblenden (F)

- **Einblenden lädt die Seite, Ausblenden entfernt den Rahmen.** Danach läuft nichts weiter, auch kein Ton. Neu laden heißt: ausblenden und wieder einblenden.
- Es gibt kein automatisches Aus. `hide_at` verlangt einen Wert und liegt weit in der Zukunft. Der Zeitgeber der Seite muss dafür seine Wartezeit begrenzen, denn `setTimeout` feuert oberhalb von rund 24 Tagen sofort.
- **Ein laufender Rahmen bleibt an seinem Platz im Dokument.** Schaltet ein anderes Widget um oder verbindet sich die Seite nach kurzer Zeit neu, lädt er nicht neu. Platz und Größe ändern nur seinen Stil. `renderWidgets` muss dafür vorhandene Elemente behalten; bloßes Wiedereinhängen lädt einen Rahmen bereits neu.
- **Ohne Verbindung entfernt die Seite alle Rahmen nach 30 s selbst**, gezählt ab dem Schließen des Sockets. Sonst liefe ein fremdes Widget trotz „Ausblenden“ weiter. Reißt die Verbindung still ab, kommt das Lebenszeichen dazu, zusammen höchstens rund 80 s. Die nächste Nachricht `widgets` legt die noch eingeblendeten neu an. Hot Words bleibt wie bisher stehen.
- Bei `link_rotated` und `channel_suspended` leert die Seite wie heute die ganze Schicht.
- Ohne Adresse oder Code ist „Einblenden“ gesperrt, der Server antwortet 409 `widget_empty`.

### Wenn eine Seite nicht lädt oder bremst (F)

- **Alertwerk kann einen Ausfall nicht erkennen.** Browser melden das Ende des Ladens auch dann, wenn die Seite fehlt oder das Einbetten verbietet (`X-Frame-Options`, `frame-ancestors`), und geben für Rahmen nie einen Fehler aus. Das Pult sagt deshalb nur „Eingeblendet“, nie „läuft“. Im schlechtesten Fall steht eine Fehlerseite des Browsers im Bild **(U)**.
- Eine Prüfung durch den Server beim Speichern wurde verworfen: Er sieht oft etwas anderes als OBS, und jede Adresse abzurufen wäre eine neue Angriffsfläche.
- **Bremsen:** Chromium legt Rahmen fremder Herkunft auf dem Desktop in einen eigenen Prozess. `obs-browser` schaltet das nicht ab. Eine Endlosschleife sollte die Alerts deshalb nicht anhalten **(U, in OBS zu prüfen)**. Grafikleistung und Arbeitsspeicher teilen sich trotzdem alle; eine schwere Seite kann Alerts ruckeln lassen.
- **Notausschalter** ist „Ausblenden“ im Pult. Reagiert das Overlay nicht mehr, danach die Quelle in OBS neu laden: Das Widget kommt nicht wieder. Bremst es dauerhaft, gehört es als eigene Browserquelle nach OBS oder mit #271 in eine eigene Szene ohne Alerts.

### Adresse: eintragen ja, auslesen nein (F)

- Sie folgt den Webhooks: verschlüsselt in `kv` unter der `record_id` des Widgets, nie in `widget.settings`. So gelangt sie weder in gespeicherte Stände noch in den Export.
- `POST` und `PUT /widgets` nehmen ein Feld `address` an; weggelassen heißt unverändert. **Keine API-Antwort gibt sie zurück, für keine Rolle**, nur den Host. Eintragen dürfen sie `owner`, `manager` und `admin`.
- **Wer den Link eines Overlays hat, in dem das Widget liegt, kann die Adresse lesen**, solange das Widget eingeblendet ist: Die Overlay-Seite bekommt die Rahmenadresse, und die Zwischenseite enthält die fremde Adresse im Klartext. Das ist unvermeidbar, denn der Browser in OBS muss sie laden.
- **Verlauf:** Eine neue Adresse steht als eigener Eintrag mit Host und Person darin, ohne die Adresse. Ersetzen und Löschen entfernen die alte sofort. Zurückholen ändert nie eine Adresse; ein gelöschtes Widget kommt mit „Adresse fehlt“ zurück.
- **Export und Import:** „Fremde Seite“ kommt ohne Adresse an, „Eigener Code“ vollständig. Wer Schlüssel in seinen Code schreibt, gibt sie mit weiter; das steht neben dem Feld. Nach einem Import sind alle Widgets ausgeblendet, fremder Code läuft also nie von selbst an.

### Datenmodell, alte Links und alte Seiten (F)

- **Keine Migration.** Beide Arten nutzen `widget`, `widget_place` und `widget_live`, die Adressen einen neuen Schlüssel in `kv`. Ein älterer Stand lässt unbekannte Arten aus.
- Die Rahmenadresse geht im Feld `data` der Nachricht `widgets` ans Overlay. Ohne sie zeichnet dieselbe Funktion in der Szene einen Platzhalter. Das Dashboard bekommt sie nur für „Eigener Code“, für die Vorschau auf Klick.
- **Overlay-Links bleiben unverändert.** In OBS ist einmal neu zu laden: Eine schon offene, alte Seite kennt die Arten nicht und zeigt nichts. Jede Art hat eine eigene Fähigkeit in `hello.caps`; fehlt sie, sagt es das Pult.

### Oberfläche (F)

- **Das Dashboard lädt keine fremden Inhalte von selbst.** In der Szene steht für beide Arten ein Platzhalter in richtiger Größe mit Namen. Eine eingebettete fremde Seite könnte eine falsche Anmeldung zeigen und verriete dem Dienst bei jedem Besuch die IP-Adresse.
- **Fremde Seite:** „Seite öffnen“ lädt die eben eingetippte Adresse in einem neuen Tab. Nach dem Speichern ist das Feld leer und nennt den Host.
- **Eigener Code:** „Vorschau öffnen“ zeigt den gespeicherten Stand auf Klick in einem neuen Tab, über die Rahmenadresse und damit genauso abgeschottet. Das Dashboard braucht dafür kein `frame-src`.
- Speichern an einem eingeblendeten Widget wirkt sofort in den Stream und geht wie das Einblenden durch die Live-Rückfrage.

```
Fremde Seite                In der Szene platzieren  Widget löschen
[Einblenden]  Ausgeblendet
Name     [Win-Challenge      ]
Adresse  widget.example ist eingetragen.   Neue: [https://…     ]  Seite öffnen
Größe    [800] × [600] Pixel
Der Betreiber der Seite sieht die IP-Adresse deines Stream-Rechners.
Ob die Seite geladen ist, siehst du nur in OBS. Probier sie vor dem Stream aus.
```

## Sicherheit

| Was | Weg dorthin | Wodurch verhindert | Restrisiko |
|---|---|---|---|
| Overlay-Link, OBS-Passwort, `?t=`-Adressen | `parent`, Referrer | keine Herkunft, `no-referrer`; Rahmen bekommen nie eine solche Adresse | den Hostnamen von Alertwerk kann die Seite in älteren Browsern erfahren |
| Topfi-Adresse mit Schlüssel | Nachbarrahmen, Umleitung | keine Herkunft; Topfis enge CSP bleibt | keines bekannt |
| Alerts sehen oder auslösen | gefälschte Nachricht | nur Topfis Fenster wird gehört | keines bekannt |
| Sitzung des Dashboards | Vorschau, gleiche Herkunft | nichts Fremdes im Dashboard, eigener Code ohne Skripte und Herkunft | „Seite öffnen“ ist ein gewöhnlicher Besuch |
| Kanal-ID | Rahmenadresse | fremde Seite darf sie nicht lesen, Code ohne Skripte kann es nicht | die ID ist bei Twitch ohnehin öffentlich |
| Andere Widgets | Nachbarrahmen | keine Herkunft | erst nach einer Lockerung: Widgets derselben Website |
| Adresse des fremden Widgets | API, Verlauf, Export | wird nirgends zurückgegeben | wer den Link eines Overlays hat, in dem es liegt, liest sie, solange es eingeblendet ist |
| Steuerung von OBS | `window.obsstudio` | kein fremder Rahmen über Stufe 1 | Stream- und Aufnahmestatus sind lesbar; OBS meldet wohl auch Szenenwechsel **(U)** |
| Alerts überdecken | Schichten | Alerts liegen immer darüber, der Rahmen ist beschnitten | Topfi und andere Widgets kann es verdecken |
| Umleiten, Fenster, Downloads | Skript | `sandbox` | keines bekannt |
| Mikrofon, Kamera | Freigabe des Rahmens | ohne `allow` für fremde Herkunft gesperrt | keines bekannt |
| Ton | Autoplay | kein `allow="autoplay"` | OBS schaltet die Autoplay-Sperre ab, Ton ist deshalb wahrscheinlich möglich **(U)**; leiser stellen kann Alertwerk ihn nicht |
| Netzzugriffe | Skript der fremden Seite, Bilder im eigenen Code | nicht zu verhindern | der fremde Dienst sieht IP-Adresse, Browser und Sendezeiten |
| Dienste auf dem Stream-Rechner | WebSocket zu `localhost` | nicht zu verhindern, OBS lässt es zu | der OBS-WebSocket ist nur durch sein Passwort geschützt; es muss gesetzt sein |
| Bösartiger Export | Import | keine Adressen, nichts eingeblendet, Code ohne Skripte | Bilder im Code laden beim Einblenden oder bei der Vorschau |

**Vertrauen bleibt nötig.** Der Betreiber einer eingebundenen Seite kann ihren Inhalt jederzeit ändern und alles zeigen, was er will. Die Abschottung schützt Zugänge und Alerts, nicht das Bild.

## Grenzfälle

| Fall | Verhalten |
|---|---|
| Seite hat keinen durchsichtigen Hintergrund | Er bleibt sichtbar. Das eigene CSS der OBS-Quelle wirkt nicht in Rahmen |
| Mehrere Overlay-Seiten offen | Jede lädt das Widget selbst, Ton kommt mehrfach |
| Verbindung unter 30 s weg | Der Rahmen läuft weiter |
| Verbindung länger weg | Der Rahmen verschwindet und lädt nach dem Verbinden neu, falls noch eingeblendet |
| OBS-Szene nicht zu sehen | Die Seite läuft weiter, außer in OBS ist „Quelle herunterfahren, wenn nicht sichtbar“ an |
| Alert spielt | Das Widget läuft darunter weiter |
| Kanal gesperrt, Adresse oder Code geändert | Alte Rahmenadressen antworten 404 |

## Prüfung

1. **Bösartiges Widget (E2E):** Playwright beantwortet eine erfundene `https`-Adresse mit einer Testseite. Sie versucht, die Overlay-Seite zu lesen, das Hauptfenster umzuleiten, Fenster und Download zu öffnen, die Kamera zu starten, eine Topfi-Nachricht zu fälschen und sich auf Alertwerks Adresse umzuleiten. Alles bleibt ohne Wirkung, der Referrer ist leer, ein Alert spielt danach normal.
2. Leitet Topfis Adresse auf eine fremde um, lädt das Ziel nicht, auch mit eingeblendetem Widget.
3. Eigener Code mit Skript, `onerror`, `<meta>`-Weiterleitung und Rahmen: Nichts davon läuft, auch beim direkten Öffnen. Overlay-Link und Rahmenadresse gelten nicht füreinander.
4. Ein nachgestelltes `window.obsstudio` mit Stufe 1 lädt den Rahmen; Stufe 2 bis 5 und keine Antwort laden ihn nicht, das Pult meldet es, Alerts spielen weiter.
5. Hot Words umschalten, Platz ändern, 10 s ohne Verbindung: kein Neuladen. 30 s ohne Verbindung: Rahmen weg. Inzwischen ausgeblendet: Er kommt nicht wieder.
6. Die Adresse steht in keiner API-Antwort, keinem Verlaufsstand und keinem Export. Nach Löschen und Zurückholen fehlt sie. Abgelehnt werden `http`, `javascript:`, Zugangsdaten, eigene Adressen, zu langer Code und das sechste Widget.
7. Das Dashboard lädt ohne Klick nichts Fremdes, auch nicht nach einem Import.
8. **Von Hand in OBS (U):** echte Win-Challenge, Sponsoren-Widget und StreamElements-Adresse im strengen Rahmen, Endlosschleife während eines Alerts, Ton, gesperrtes Einbetten, erhöhte Seitenberechtigung.

## Aufteilung in PRs

| PR | Inhalt | Wirkung für sich |
|---|---|---|
| 1 | „Fremde Seite“ auf Server und Overlay: Art mit `available: false`, Adresse, Rahmenadresse, bleibende Rahmen, Stufe in OBS, Aufräumen ohne Verbindung | keine; anlegen geht nur lokal mit `TEST_MODE` |
| 2 | Ergebnis des OBS-Tests, Dashboard mit Formular, Platzhalter und Hinweisen, danach `available: true` | „Fremde Seite“ ist fertig |
| 3 | „Eigener Code“: Auslieferung mit eigenen Kopfzeilen, Formular, Vorschau auf Klick | zweite Art |

**Zwischen PR 1 und 2 liegt der Test in OBS**, gegen einen lokal gestarteten Stand. Er entscheidet zweierlei: ob die strenge Abschottung reicht oder unter den genannten Bedingungen gelockert wird, und ob eine Endlosschleife die Alerts anhält. Hält sie sie an, wird neu entschieden, ob fremde Seiten nur mit #271 in ein Overlay ohne Alerts dürfen. Jeder PR zieht Spec, `AGENTS.md` und, wo nötig, `DESIGN.md` nach.

## Quellen

- MDN: [iframe](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe), [CSP sandbox](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/sandbox), [Permissions Policy](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Permissions_Policy), [Modul-Skripte](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/script/type)
- [HTML-Standard, Sandboxing](https://html.spec.whatwg.org/multipage/browsers.html), [Fetch-Standard, Umleitungen](https://fetch.spec.whatwg.org/), [CSP Level 3](https://www.w3.org/TR/CSP3/), [Prozessmodell von Chromium](https://chromium.googlesource.com/chromium/src/+/main/docs/process_model_and_site_isolation.md)
- [obs-browser](https://github.com/obsproject/obs-browser) (README und Quelltext, Stand Dezember 2026), [obs-websocket](https://github.com/obsproject/obs-websocket)
