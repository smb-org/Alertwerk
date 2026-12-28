# Fremde und eigene HTML-Widgets

Vorschlag für #270 unter dem Epic #264, noch nicht freigegeben. Er baut auf [widgets-und-hot-words.md](widgets-und-hot-words.md) auf, ergänzt [alertwerk-spec.md](alertwerk-spec.md) (2.3, 7.5, 7.6) und beschreibt Verhalten und Verträge, keinen Code. Er kommt ohne mehrere Overlays (#271) aus; was mit ihnen besser wird, steht am jeweiligen Ort.

Herkunft der Aussagen: **(N)** vom Nutzer entschieden (Issue, Epic oder [ui-optimierungen.md](ui-optimierungen.md)), **(F)** Festlegung dieses Entwurfs, **(U)** ungeprüft. Was nichts trägt, folgt aus dem Code oder aus der Doku am Ende.

## Das musst du entscheiden

1. **Reicht es, zuerst nur fremde Seiten über ihre Adresse einzubinden, und eigener Code folgt danach?**
   Empfehlung: ja. Du fügst die Adresse ein, die du heute in OBS als Browserquelle einträgst. Das deckt die geteilte Win-Challenge und das Sponsoren-Widget ab. Beides auf einmal hieße mehr Arbeit, bevor du das erste fremde Widget siehst.
2. **Darf eigener Code, der in Alertwerk gespeichert wird, nur aus HTML und CSS bestehen, ohne JavaScript?**
   Empfehlung: ja. Damit gehen Rahmen, Schriftzüge und Animationen, und der Code kann nichts ausspähen. Wer JavaScript braucht, legt die Seite bei einem Webspace ab und bindet sie über die Adresse ein. JavaScript in Alertwerk hieße, fremde Programme unter der eigenen Adresse auszuliefern und dauerhaft abzusichern.
3. **Bekommen diese Widgets Daten aus deinem Kanal, etwa Subs oder Chat?**
   Empfehlung: nein. Ein fremdes Widget holt sich seine Daten bei seinem eigenen Dienst. Daten zu liefern hieße, Namen und Nachrichten deiner Zuschauer an Dritte zu geben und eine Schnittstelle zu pflegen, die sich kaum noch ändern lässt.
4. **Dürfen Manager Adressen und Code eintragen, wie sie heute Alerts und Widgets ändern?**
   Empfehlung: ja. „Änderungen“ zeigt, wer es war. Bedenke: Der Betreiber einer eingetragenen Seite sieht die IP-Adresse des Rechners, auf dem OBS läuft. Dürfte es nur der Besitzer, bräuchte es eine eigene Rechteprüfung für einzelne Felder, und Manager könnten dir ein Widget nicht fertig einrichten.
5. **Fehlt die Adresse einer fremden Seite im Export des Kanals?**
   Empfehlung: ja, denn solche Adressen enthalten oft einen Schlüssel. Nach einem Import trägst du sie neu ein. Stünde sie darin, bekäme sie jeder, dem du die Datei gibst, und eine fremde Datei könnte dir Seiten unterschieben.

## Ziel und Nicht-Ziele

Widgets von anderen lassen sich einbinden, dazu eigene aus HTML und CSS **(N)**. Fremder Code kommt nicht an Alerts, Zugangsdaten oder den Overlay-Link **(N)**.

Nicht-Ziele **(F)**:

- Ereignisdaten, eine Schnittstelle für Widget-Autoren, ein Verzeichnis geteilter Widgets.
- Code, der für den Widget-Editor von StreamElements geschrieben ist und dessen Ereignisse erwartet. Ob sich fertige StreamElements-Overlays über ihre Adresse einbinden lassen, muss ein Versuch zeigen **(U)**.
- Bilder aus „Material“ in eigenem Code, ein Code-Editor mit Hervorhebung, Bedienung mit der Maus im Overlay.

## Was heute gilt

- **Schichten:** Topfi liegt unten, die Widgets darüber, Alerts oben. Widgets nehmen keine Mausklicks an (`src/stage.ts`).
- **Rahmen gibt es nur für Topfi.** Die Sicherheitsregeln der Overlay-Seite (Content-Security-Policy, kurz CSP) erlauben genau Topfis Adresse, sonst `frame-src 'none'`. Topfis Rahmen hat **kein** `sandbox`, nur `allow="autoplay"` und `referrerpolicy="no-referrer"`. Er ist deshalb kein Vorbild für fremden Code.
- **Nachrichten aus Rahmen** nimmt die Seite nur an, wenn Herkunft und Fenster zu Topfi gehören (`handleTopfiMessage`).
- **Was in der Overlay-Seite steckt:** der Overlay-Link in Adresse und Skript, derselbe Schlüssel als `?t=` an jeder Mediendatei, die Topfi-Adresse mit Schlüssel und, falls eingerichtet, das OBS-Passwort hinter dem `#` der Adresse.
- **Das Dashboard** lässt gar keine Rahmen zu (`default-src 'none'`, kein `frame-src`). Seine Sitzung liegt in einem Cookie, das Skripte nicht lesen können (`HttpOnly`, `SameSite=Lax`).
- **`renderWidgets` baut die Schicht bei jeder Nachricht `widgets` neu auf**, also nach jedem Verbinden und wenn irgendein Widget umschaltet. Ein Rahmen würde jedes Mal neu laden.
- **Einstellungen** liegen als JSON in `widget.settings` und stehen vollständig in Verlauf und Export. Die Adressen von Discord-Webhooks behandelt Alertwerk dagegen als Geheimnis: Export und Verlauf nennen sie nicht.

## Wege

| Weg | Dafür | Dagegen |
|---|---|---|
| **A: Fremde Seite über ihre Adresse, in einem abgeschotteten Rahmen** | Der Browser trennt sie schon durch ihre andere Herkunft. Deckt beide Beispiele aus dem Issue ab und nimmt auch selbst gehosteten Code auf. | Braucht einen fremden Dienst. Ausfälle erkennt Alertwerk nicht. |
| B: Eigener Code, in Alertwerk gespeichert | Kein Webspace nötig, der Code steht in Verlauf und Export. | Alertwerk liefert den Code selbst aus und muss ihn deshalb selbst abschotten. Eine Win-Challenge mit Zählstand geht ohne JavaScript nicht. |
| C: Nichts bauen, fremde Widgets bleiben eigene Browserquellen in OBS | Beste Trennung von den Alerts, kein Aufwand. | Kein Ein- und Ausblenden im Pult, kein Platz in der Szene. Das ist der Zustand, von dem das Epic wegwill. |

**Empfehlung: erst A, dann B ohne JavaScript, als getrennte PRs (F).** Der erste Schritt kann keinen Code speichern, keine Daten liefern und keinen Ausfall melden. C bleibt der richtige Rat für ein Widget, das OBS ausbremst.

## Der empfohlene Weg

### Zwei neue Arten (F)

| | „Fremde Seite“ | „Eigener Code“ |
|---|---|---|
| Einstellungen | Adresse, Breite, Höhe | HTML mit `<style>`, Breite, Höhe |
| Grenzen | `https`, bis 2 048 Zeichen, ohne Benutzername und Passwort, nicht Alertwerks eigene Adresse | 8 KiB |
| JavaScript | ja, im fremden Ursprung | nein |
| Höchstens je Kanal | 5 | 5 |

- Breite und Höhe sind die Pixel, die die Seite als ihr Fenster sieht, je 100 bis 1 920, Vorgabe 800 × 600 wie eine neue Browserquelle in OBS. Daraus folgt das Seitenverhältnis. Der Platz bleibt links, oben und Breite in Prozent; der Rahmen wird als Ganzes skaliert.
- Beide Arten brauchen keinen Chat, keinen Alarm und keine Abfrage durch den Server. Alertwerk ruft eine eingetragene Adresse nie selbst ab.
- Vorausgesetzt ist, was #268 und #269 ebenfalls brauchen: mehrere Widgets derselben Art, Maße je Widget, eine Liste auf der Seite „Widgets“ und kein Ausblenden nach sechs Stunden. Kommt #270 früher, gehört das in PR 1 und 2.

### Abschottung der fremden Seite (F)

- Der Rahmen bekommt `sandbox="allow-scripts allow-same-origin"`, `referrerpolicy="no-referrer"` und kein `allow`.
- **Warum `allow-same-origin`:** Die Seite behält damit **ihre eigene** Herkunft, nicht die von Alertwerk. Ohne diese Angabe verlöre sie ihren Speicher, und viele Widgets liefen nicht. MDN warnt vor beiden Angaben zusammen, wenn Rahmen und Seite dieselbe Herkunft haben. Deshalb lehnen Server **und** Overlay-Seite Alertwerks eigene Adressen ab.
- Nicht freigegeben und damit gesperrt sind: das Hauptfenster umleiten, neue Fenster, Downloads, Dialoge und Formulare.
- **`frame-src https:`** gilt künftig auf jeder Overlay-Seite. Nur die gerade benutzten Adressen zu nennen wäre enger, verlangte aber bei jeder neuen Adresse ein Neuladen des Overlays, auch mitten im Stream. Rahmen legt allein Alertwerks eigenes Skript an.

### Abschottung des eigenen Codes (F)

- Direkt in die Overlay-Seite geschrieben (`srcdoc`) geht er nicht: Ein solches Dokument erbt die CSP der Overlay-Seite, und die verbietet jeden `<style>` ohne Einmal-Kennung.
- Der Worker liefert ihn deshalb unter einer **eigenen, unterschriebenen Adresse** aus. Sie nennt Kanal, Widget und Revision und öffnet nur dieses Stück Code. Der Overlay-Link kommt darin nicht vor. Die Unterschrift wird vor jedem Zugriff auf das Kanal-Objekt geprüft (Regel 12) und lässt sich nicht als Overlay-Link verwenden.
- Kopfzeilen der Antwort: `Content-Security-Policy` mit `sandbox` ohne Freigaben, `default-src 'none'`, `style-src 'unsafe-inline'`, `img-src https: data:`, `font-src https: data:`, `base-uri 'none'`, `form-action 'none'` und `frame-ancestors 'self'`, dazu `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff` und `Cache-Control: no-store`. Der Rahmen selbst trägt zusätzlich ein leeres `sandbox`, und `frame-src` der Overlay-Seite nimmt `'self'` auf.
- `sandbox` als Kopfzeile schützt auch, wenn jemand die Adresse direkt öffnet. Skripte, Weiterleitungen per `<meta>` und Rahmen im Rahmen gehen nicht.
- Eigene Medien fehlen, weil ihr Schlüssel heute der Overlay-Link ist. Bilder kommen von einer `https`-Adresse oder stehen als `data:` im Code. Stylesheets von außen, etwa Google Fonts über `<link>`, gehen nicht.

### Ereignisdaten (F)

Keine. Die Overlay-Seite schickt nichts in den Rahmen und liest nichts daraus. Zeigt sich später ein Bedarf, wäre ein einzelner Zählerstand der kleinste nächste Schritt, denn er enthält keine Personendaten.

### Ein- und Ausblenden (F)

- **Einblenden lädt die Seite, Ausblenden entfernt den Rahmen.** Danach läuft nichts weiter, auch kein Ton. Neu laden heißt: ausblenden und wieder einblenden.
- Es gibt kein automatisches Aus. `hide_at` verlangt einen Wert und liegt weit in der Zukunft. Der Zeitgeber der Seite muss dafür seine Wartezeit begrenzen, denn `setTimeout` feuert oberhalb von rund 24 Tagen sofort.
- **Ein laufender Rahmen bleibt an seinem Platz im Dokument.** Schaltet ein anderes Widget um oder verbindet sich die Seite neu, lädt er nicht neu. Platz und Größe ändern nur seinen Stil. Neu geladen wird bei neuer Adresse, neuem Code und erneutem Einblenden. `renderWidgets` muss dafür vorhandene Elemente behalten; bloßes Wiedereinhängen lädt einen Rahmen bereits neu.
- Schließt der Server mit `link_rotated` oder `channel_suspended`, leert die Seite wie heute die Schicht und damit auch die Rahmen.
- Ohne Adresse oder Code ist „Einblenden“ gesperrt, der Server antwortet 409 `widget_empty`.

### Wenn eine Seite nicht lädt oder bremst (F)

- **Alertwerk kann einen Ausfall nicht erkennen.** Browser melden das Ende des Ladens auch dann, wenn die Seite fehlt oder das Einbetten verbietet (`X-Frame-Options`, `frame-ancestors`), und geben für Rahmen nie einen Fehler aus. In den Rahmen hineinsehen darf die Overlay-Seite nicht. Das Pult sagt deshalb nur „Eingeblendet“, nie „läuft“. Im schlechtesten Fall steht eine Fehlerseite des Browsers im Bild **(U)**.
- Eine Prüfung durch den Server beim Speichern wurde verworfen: Er sieht oft etwas anderes als OBS, und jede Adresse abzurufen wäre eine neue Angriffsfläche.
- **Bremsen:** Chromium legt Rahmen fremder Herkunft auf dem Desktop in einen eigenen Prozess. `obs-browser` schaltet das nicht ab. Eine Endlosschleife sollte die Alerts deshalb nicht anhalten **(U, in OBS zu prüfen)**. Grafikleistung und Arbeitsspeicher teilen sich trotzdem alle; eine schwere Seite kann Alerts ruckeln lassen, und die Overlay-Seite kann das nicht zuordnen.
- **Notausschalter** ist „Ausblenden“ im Pult. Es wirkt auf dem Server, auch wenn OBS hängt. Reagiert das Overlay nicht mehr, danach die Quelle in OBS neu laden: Das Widget kommt nicht wieder.
- Bremst ein Widget dauerhaft, gehört es als eigene Browserquelle nach OBS. Mit #271 kann es stattdessen in ein weiteres Overlay ohne Alerts.

### Datenmodell, alte Links und alte Seiten (F)

- **Keine Migration.** Beide Arten nutzen `widget`, `widget_place` und `widget_live`. Ein älterer Stand lässt unbekannte Arten aus.
- Adresse oder Codeadresse gehen im Feld `data` der Nachricht `widgets` an das Overlay, nicht in `settings`. So zeichnet das Dashboard mit derselben Funktion einen Platzhalter und lädt nie versehentlich die fremde Seite.
- **Overlay-Links bleiben unverändert.** In OBS ist nur einmal neu zu laden: Eine schon offene, alte Seite kennt die Arten nicht, und ihre CSP verbietet Rahmen. Sie zeigt nichts. Je Art meldet eine neue Fähigkeit in `hello.caps`, ob die Seite sie kann; sonst steht im Pult „Lade die Browserquelle in OBS neu“.

### Rollen, Verlauf, Export, Import (F)

- Rollen und Routen wie bei allen Widgets: `owner`, `manager`, `admin`.
- **Wer sieht die Adresse?** Alle drei Rollen, denn sie dürfen sie ändern. Weil das Dashboard im Stream zu sehen sein kann, stehen auf „Widgets“, im Pult und in „Änderungen“ nur Name und Host. Die ganze Adresse erscheint erst nach „Adresse anzeigen“.
- **Verlauf:** Er speichert Adresse und Code, sonst ließe sich ein gelöschtes Widget nicht zurückholen. Eine ersetzte Adresse bleibt dort bis zum Ablauf der Fristen lesbar. Ist ein Schlüssel bekannt geworden, muss er beim fremden Dienst erneuert werden.
- **Export:** „Fremde Seite“ ohne Adresse, „Eigener Code“ vollständig. Wer Schlüssel in seinen Code schreibt, gibt sie mit weiter; das steht neben dem Feld.
- **Import:** Eine Adresse in der Datei ist ein Formfehler, bevor etwas geändert ist. Nach dem Import steht am Widget „Adresse fehlt“. Alle Widgets sind danach ausgeblendet, fremder Code läuft also nie von selbst an.

### Oberfläche (F)

- **Fremde Seiten zeigt das Dashboard nicht.** In der Szene steht ein Rahmen in richtiger Größe mit Name und Host. „Seite öffnen“ lädt sie in einem neuen Tab, ohne Verbindung zum Dashboard. Eine eingebettete Vorschau könnte dort eine falsche Anmeldung zeigen, und jeder Besuch der Szene verriete dem fremden Dienst die IP-Adresse.
- **Eigener Code** erscheint nach dem Speichern in Formular und Szene, im selben abgeschotteten Rahmen wie im Overlay. Das Dashboard bekommt dafür `frame-src 'self'`, erst mit PR 3.
- Speichern an einem eingeblendeten Widget wirkt sofort in den Stream und geht wie das Einblenden durch die Live-Rückfrage.

```
Fremde Seite                In der Szene platzieren  Widget löschen
[Einblenden]  Ausgeblendet
Name     [Win-Challenge      ]
Adresse  widget.example/…     Adresse anzeigen   Seite öffnen
Größe    [800] × [600] Pixel
Der Betreiber der Seite sieht die IP-Adresse deines Stream-Rechners.
Ob die Seite geladen ist, siehst du nur in OBS. Probier sie vor dem Stream aus.
```

## Sicherheit

| Was | Weg dorthin | Wodurch verhindert | Restrisiko |
|---|---|---|---|
| Overlay-Link, OBS-Passwort | `parent.location`, Referrer | fremde Herkunft, `no-referrer` | den Hostnamen von Alertwerk kann die Seite in älteren Browsern erfahren, den Pfad nicht |
| Medienadressen mit `?t=` | Inhalt der Overlay-Seite | fremde Herkunft; Code bekommt nie eine solche Adresse | keines bekannt |
| Topfi-Adresse mit Schlüssel | Nachbarrahmen | fremde Herkunft | eine Seite unter Topfis eigener Adresse käme heran; dort liegt nur Topfis Code |
| Alerts sehen oder auslösen | gefälschte Nachricht an die Overlay-Seite | nur Topfis Fenster wird gehört, Widgets senden nichts | keines bekannt |
| Sitzung des Dashboards | Vorschau, gleiche Herkunft | keine fremde Vorschau; eigener Code ohne Skripte und ohne Herkunft | „Seite öffnen“ ist ein gewöhnlicher Besuch |
| Kanal-ID | Codeadresse | Code ohne Skripte kann sie nicht lesen, fremde Seiten bekommen sie nicht | die ID ist bei Twitch ohnehin öffentlich |
| Andere Widgets | Nachbarrahmen | verschiedene Herkunft | zwei Widgets **derselben** Website können einander lesen und verändern |
| `window.obsstudio` | OBS legt es in **jeden** Rahmen | nicht zu verhindern | siehe unten |
| Alerts überdecken | Schichten | Alerts liegen immer darüber, der Rahmen ist beschnitten | Topfi und andere Widgets kann es verdecken |
| Umleiten, Fenster, Downloads | Skript | `sandbox`; neue Fenster sperrt OBS zusätzlich | keines bekannt |
| Mikrofon, Kamera | Freigabe des Rahmens | ohne `allow` für fremde Herkunft gesperrt | keines bekannt |
| Ton | Autoplay | kein `allow="autoplay"` | OBS schaltet die Autoplay-Sperre ab, Ton ist deshalb wahrscheinlich möglich **(U)**; leiser stellen kann Alertwerk ihn nicht |
| Netzzugriffe | Skript der fremden Seite, Bilder im eigenen Code | nicht zu verhindern | der fremde Dienst sieht IP-Adresse, Browser und Sendezeiten |
| Dienste auf dem Stream-Rechner | WebSocket zu `localhost` | OBS lässt das ausdrücklich zu | der OBS-WebSocket ist nur durch sein Passwort geschützt; es muss gesetzt sein |
| Bösartiger Export | Import | keine Adressen, nichts eingeblendet, Code ohne Skripte | Bilder im Code laden, sobald jemand Formular oder Szene öffnet |

**`window.obsstudio`:** Mit der Voreinstellung der Browserquelle kann eine fremde Seite abfragen, ob gestreamt oder aufgenommen wird, und OBS meldet ihr nach dem Quelltext auch Ereignisse wie den Szenenwechsel **(U)**. Steht die Seitenberechtigung höher, kann sie Szenen wechseln oder den Stream beenden. Alertwerk braucht keine höhere Stufe. Die Anleitung neben dem Overlay-Link sagt: „Lass die Seitenberechtigungen der Browserquelle auf der Voreinstellung.“

**Vertrauen bleibt nötig.** Der Betreiber einer eingebundenen Seite kann ihren Inhalt jederzeit ändern und alles zeigen, was er will. Die Abschottung schützt Zugänge und Alerts, nicht das Bild.

## Grenzfälle

| Fall | Verhalten |
|---|---|
| Seite hat keinen durchsichtigen Hintergrund | Er bleibt sichtbar. Das eigene CSS der OBS-Quelle wirkt nur auf die Hauptseite, nicht in Rahmen |
| Seite leitet auf eine andere `https`-Adresse um | geht; eine Umleitung auf `http` wird blockiert |
| Mehrere Overlay-Seiten offen | Jede lädt das Widget selbst, Ton kommt mehrfach |
| Verbindung zu Alertwerk weg | Der Rahmen läuft weiter |
| OBS-Szene nicht zu sehen | Die Seite läuft weiter, außer in OBS ist „Quelle herunterfahren, wenn nicht sichtbar“ an |
| Alert spielt | Das Widget läuft darunter weiter |
| Kanal gesperrt | Overlay leert sich, die Codeadresse antwortet 404 |
| Alte Codeadresse nach dem Speichern | 404; das Overlay hat die neue schon bekommen |

## Prüfung

1. **Bösartiges Widget (E2E):** Playwright beantwortet eine erfundene `https`-Adresse mit einer Testseite. Sie versucht, Adresse und Inhalt der Overlay-Seite zu lesen, das Hauptfenster umzuleiten, ein Fenster und einen Download zu öffnen, die Kamera zu starten und eine gefälschte Topfi-Nachricht zu schicken. Alles scheitert, der Referrer ist leer, und ein Alert spielt danach normal.
2. Eigener Code mit Skript, `onerror`, `<meta>`-Weiterleitung und Rahmen: Nichts davon läuft, auch beim direkten Öffnen der Adresse. Ein Overlay-Link gilt nicht als Codeadresse und umgekehrt.
3. Ein laufender Rahmen lädt nicht neu, wenn Hot Words umschaltet, sich der Platz ändert oder die Verbindung abreißt. Er lädt neu bei neuer Adresse und erneutem Einblenden.
4. Abgelehnt werden `http`, `javascript:`, Zugangsdaten in der Adresse, Alertwerks eigene Adressen, zu langer Code und das sechste Widget.
5. Der Export enthält keine Adresse, ein Import mit Adresse ändert nichts. Löschen und Zurückholen stellt Adresse und Code wieder her.
6. Eine alte Overlay-Seite zeigt nichts und wird gemeldet. Das Dashboard lädt keine fremde Seite.
7. **Von Hand in OBS (U):** Endlosschleife im Rahmen während eines Alerts, Ton, gesperrtes Einbetten, eine echte Win-Challenge, eine StreamElements-Adresse.

## Aufteilung in PRs

| PR | Inhalt | Wirkung für sich |
|---|---|---|
| 1 | „Fremde Seite“ auf Server und Overlay: Art, Prüfung, Rahmen, `frame-src`, bleibende Rahmen, Fähigkeit, Export und Import | über die API nutzbar, im Dashboard noch nicht anlegbar |
| 2 | Dashboard: Formular, Platzhalter in der Szene, verkürzte Adresse, Hinweise, Anleitung für OBS | „Fremde Seite“ ist fertig |
| 3 | „Eigener Code“: Auslieferung mit eigenen Kopfzeilen, Formular mit Vorschau | zweite Art, unabhängig von der ersten |

Nach PR 1 folgt der Test in OBS. Hält eine Endlosschleife dort die Alerts an, wird vor PR 2 neu entschieden, ob fremde Seiten nur mit #271 in ein Overlay ohne Alerts dürfen. PR 3 entfällt, falls sich zeigt, dass Adressen genügen. Jeder PR zieht Spec, `AGENTS.md` und, wo nötig, `DESIGN.md` nach.

## Quellen

- MDN: [iframe](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe), [CSP sandbox](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/sandbox), [Permissions Policy](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Permissions_Policy), [ancestorOrigins](https://developer.mozilla.org/en-US/docs/Web/API/Location/ancestorOrigins)
- [HTML-Standard, Sandboxing und Policy Container](https://html.spec.whatwg.org/multipage/browsers.html), [CSP Level 3](https://www.w3.org/TR/CSP3/), [Prozessmodell von Chromium](https://chromium.googlesource.com/chromium/src/+/main/docs/process_model_and_site_isolation.md)
- [obs-browser](https://github.com/obsproject/obs-browser) (Quelltext, Stand Dezember 2026), [obs-websocket](https://github.com/obsproject/obs-websocket)
