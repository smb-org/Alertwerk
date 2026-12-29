# Fremde Widgets

Entwurf für #270 unter dem Epic #264, noch nicht freigegeben. Er baut auf [szenen.md](szenen.md) (#271) und [widgets-und-hot-words.md](widgets-und-hot-words.md) auf, ergänzt [alertwerk-spec.md](alertwerk-spec.md) (2.3, 7.5, 7.6) und beschreibt Verhalten und Verträge, keinen Code. Baureif ist Schritt 1; Schritt 2 nennt nur Grenzen.

Herkunft der Aussagen: **(N)** vom Nutzer entschieden, **(F)** Festlegung dieses Entwurfs, **(U)** ungeprüft. Was nichts trägt, folgt aus dem Code oder aus den Belegen am Ende.

## Ziel und Nicht-Ziele

- **Schritt 1:** Eine fremde Seite wird über ihre Adresse zum Widget **(N)**. Der Alltagsfall ist das Widget eines anderen Dienstes, dessen Link heute als Browserquelle in OBS steckt **(N)**.
- **Schritt 2, danach:** eigener Code mit JavaScript, abgeschottet **(N)**.
- Ein fremdes Widget gibt es wie jedes andere einmal. Platz und Größe gelten je Szene, das Auge blendet es dort ein und aus **(N)**.
- Manager dürfen Adressen eintragen. Nach dem Speichern ist die Adresse verborgen **(N)**.

Nicht-Ziele: Daten aus dem Kanal für fremde Seiten oder eigenen Code **(N, vorerst)**; Mausklicks im Overlay, Lautstärke je Widget, eine Prüfung der Seite durch den Server, eine Adresse je Szene, eine Vorschau der Seite im Dashboard **(F)**.

## Was heute gilt

- **Schichten:** Topfi liegt unten, die Widgets darüber, Alerts oben. Widgets nehmen keine Mausklicks an.
- **Rahmen (iframes) gibt es nur für Topfi.** Die CSP der Overlay-Seite erlaubt genau dessen Herkunft, sonst `frame-src 'none'` (`renderOverlayHtml`). Topfis Adresse muss zu einer Herkunft gehören, die der Betreiber freigegeben hat (`TOPFI_ALLOWED_ORIGINS`).
- **Nachrichten aus Rahmen** nimmt die Seite nur an, wenn Herkunft und Fenster zu Topfi gehören (`handleTopfiMessage`).
- **In der Overlay-Seite stecken** ihr Link, derselbe Schlüssel als `?t=` an Medienadressen, die Topfi-Adresse mit Schlüssel und, falls eingerichtet, das OBS-Passwort hinter dem `#`.
- **`renderWidgets` baut die Schicht bei jeder Nachricht `widgets` neu auf**, also nach jedem Verbinden und sobald irgendein Widget umschaltet. Ein Rahmen lüde jedes Mal neu.
- **Einstellungen eines Widgets** stehen vollständig in API-Antwort, Verlauf und Export. Webhook-Adressen liegen dagegen getrennt in `kv`; API und Verlauf nennen nur Name und Host.
- **Das Dashboard** lässt keine Rahmen zu.

## Schritt 1: Fremde Seite

### Die neue Art (F)

| | |
|---|---|
| Art, Name in der Oberfläche | `web_page`, „Fremde Seite“ |
| Einstellungen | Breite und Höhe in Pixeln, je 100 bis 1 920, Vorgabe 800 × 600 wie eine neue Browserquelle in OBS |
| Adresse | getrennt von den Einstellungen; nur `https`, bis 2 048 Zeichen, ohne Benutzername und Passwort, nicht Alertwerks eigener Host |
| Höchstens je Kanal | 10, wie „Text und Bild“ |
| Chat, Alarm | keiner |
| Automatisches Ausblenden | keines; `hide_at` wie bei „Text und Bild“ zehn Jahre voraus |

Breite und Höhe sind das Fenster, das die Seite sieht. Der Rahmen wird als Ganzes auf den Platz in der Szene skaliert, wie jedes Widget.

### Der Rahmen (F)

Die Overlay-Seite bindet die Adresse **direkt** ein, ohne Zwischenseite von Alertwerk:

- `sandbox="allow-scripts allow-same-origin"`, `allow="autoplay"`, `referrerpolicy="no-referrer"`.
- **`allow-same-origin` heißt: Die Seite behält ihre eigene Herkunft, nicht die von Alertwerk.** Ohne diese Freigabe enden Zugriffe auf `localStorage` und Cookies mit einem Fehler, und Abfragen beim eigenen Dienst gelten als fremd. Damit liefe gerade der Alltagsfall oft nicht. Gefährlich wäre die Kombination nur für eine Seite mit Alertwerks Herkunft; deshalb ist der eigene Host gesperrt, und jede HTML-Seite von Alertwerk verbietet das Einbetten. Der Goal-Seite fehlt `frame-ancestors 'none'` heute, das kommt dazu.
- Gesperrt bleiben: das Hauptfenster oder Nachbarrahmen umleiten, neue Fenster, Downloads, Dialoge, Formulare, dazu Kamera, Mikrofon und alles Weitere, was `allow` nicht nennt.
- **CSP der Overlay-Seite: `frame-src https:`, bei Topfi zusätzlich dessen Herkunft, in jeder Szene.** So wirkt eine neue Adresse ohne Neuladen des Overlays, und die fremde Seite darf auf andere `https`-Adressen umleiten. [szenen.md](szenen.md) nennt für Szenen ohne Topfi `'none'`; das ist damit überholt, der Vertrag zum Verlegen von Topfi bleibt.
- **Der Preis:** Heute hielte die CSP eine Umleitung von Topfis Adresse auf einen fremden Host auf, bei der der Schlüssel hinter dem `#` mitginge. Umleiten kann aber nur, wer Topfis Server betreibt, und der kennt den Schlüssel. Eine unterschriebene Zwischenseite könnte die enge Regel retten, bräuchte aber eine Route, eine Unterschrift und eine Kennung mehr; dafür lohnt sie nicht.

### Eingeblendet heißt geladen (F)

- **Einblenden lädt die Seite, Ausblenden entfernt den Rahmen**, je Szene. Danach läuft dort nichts weiter, auch kein Ton. Neu laden heißt: Auge aus, Auge an.
- **Die Folge:** Was die Seite nur im eigenen Speicher hält, etwa ein laufender Countdown, beginnt nach dem Einblenden von vorn, und was sie dazwischen verpasst hat, holt sie nur nach, wenn ihr Dienst es kann. Verborgen weiterlaufen zu lassen hieße Last und Ton für etwas, das aus ist. Wer nur kurz wechseln will, wechselt die OBS-Szene: Die Seite läuft dort weiter, solange die Quelle nicht herunterfährt.
- **Ein laufender Rahmen bleibt an seinem Platz im Dokument.** Er lädt nicht neu, wenn ein anderes Widget umschaltet, die Verbindung kurz weg war oder sich Platz, Größe oder Name ändern. `renderWidgets` muss dafür ein Element mit gleicher `id` und gleicher Adresse behalten und darf es auch nicht neu einhängen. Eine andere Adresse lädt neu.
- Lädt die Overlay-Seite selbst neu, lädt auch die fremde Seite neu.
- **Jede Szene lädt ihr eigenes Exemplar.** Drei offene Szenen mit demselben Widget sind drei Seiten mit eigenem Zustand, dreifacher Last und drei Verbindungen zum Dienst. Alertwerk begrenzt das nicht; der Hinweis steht am Formular.
- Ohne Verbindung zum Server wirkt „Ausblenden“ wie bei jedem Widget erst nach dem Wiederverbinden. Wer sofort Ruhe braucht, blendet die Quelle in OBS aus.

### Adresse: eintragen ja, auslesen nein

- **Ablage (F):** ein neuer Schlüssel in `kv`, je Widget unter seiner `record_id`, keine Migration. **Unverschlüsselt**, anders als Webhooks: Die Nachricht `widgets` entsteht synchron, Entschlüsseln geht nur asynchron. Verloren geht dabei nichts, denn daneben liegt schon `overlay_media_token` im Klartext, der Schlüssel zu der Seite, die die Adresse ohnehin bekommt.
- **API (F):** `POST` und `PUT /widgets` nehmen `address` an; weggelassen heißt unverändert. Keine Antwort gibt sie zurück, für keine Rolle, auch nicht als Teil eines Fehlers. `GET /widgets` nennt `address_host` oder `null`. Fehler: `validation_failed` am Feld `address`.
- **Ans Overlay** geht sie im Feld `data` der Nachricht `widgets`, nur an Szenen, in denen das Widget eingeblendet ist, und nur an Seiten mit der neuen Fähigkeit `web_page` in `hello.caps`. `isEmpty` und `view` in `kinds.ts` brauchen dafür zusätzlich die Adresse des Widgets.
- **Ohne Adresse** ist das Auge gesperrt, der Server antwortet `widget_empty`, die Zeile sagt „Adresse fehlt“.
- **Verlauf (F):** Eine neue Adresse gibt einen Eintrag mit Person und Host, nie mit der Adresse. Zurückholen ändert keine Adresse. Ersetzen, Löschen und Import entfernen die alte sofort; ein gelöschtes und zurückgeholtes Widget kommt mit „Adresse fehlt“ wieder. Jedes Schreiben räumt Adressen ohne Widget weg, die ein Rückfall übrig ließ.
- **Export und Import (F):** Der Export enthält nur Name, Größe und Plätze. Nach einem Import, auch dem der eigenen Sicherung, sind alle Adressen neu einzutragen.

**Verborgen heißt nicht geheim:**

| Wer | sieht die Adresse |
|---|---|
| Dashboard, jede Rolle | nein, nur den Host |
| Verlauf, Export, Fehlertexte, Protokolle des Servers | nein |
| wer den Link einer Szene kennt, in der das Widget eingeblendet ist, also auch jeder Manager | **ja**. Der Browser in OBS muss sie laden, das ist nicht zu vermeiden |
| wer eine Protokolldatei von OBS bekommt | möglich: OBS schreibt Fehler einer Seite samt Adresse der Fehlerstelle hinein, wie bei jeder Browserquelle |

Ist eine Adresse in falsche Hände geraten, hilft nur eine neue beim Dienst selbst.

### Wenn eine Seite nicht erscheint (F)

- **Alertwerk kann das nicht erkennen.** Browser melden für einen Rahmen nie einen Fehler und immer „geladen“, auch wenn die Seite fehlt oder das Einbetten verbietet (`X-Frame-Options`, `frame-ancestors`). Die Oberfläche sagt deshalb „Eingeblendet“, nie „läuft“. Im Bild steht dann nichts oder eine Fehlermeldung des Browsers **(U)**.
- **So merkt es der Nutzer vor dem Stream:** Nach dem Speichern fordert das Formular auf, das Widget einmal einzublenden und in OBS anzusehen, solange nichts gesendet wird. Den Link der Szene dafür nicht in einem Browser-Tab öffnen, denn die jüngste Seite bekommt die Alerts.
- **Erscheint sie nicht:** Das Widget bleibt eine eigene Browserquelle in OBS. Das ist auch der Rat für ein Widget, dessen Ton getrennt regelbar sein muss oder das OBS ausbremst.
- **Eine Prüfung durch den Server** beim Speichern gibt es nicht: Er sieht oft etwas anderes als OBS, und Alertwerk riefe dann beliebige Adressen ab. So bleibt es dabei, dass der Server eine eingetragene Adresse nie lädt. Interne Ziele sind deshalb kein Angriff auf ihn und brauchen keine Sperrliste.
- **Zwei Dienste vorab angesehen:** Die Overlay-Adressen von StreamElements und Streamlabs verbieten das Einbetten nicht (Antwortkopf mit erfundener Kennung, 29.12.2026). Ob die Widgets im Rahmen laufen, zeigt erst der Handversuch **(U)**.

### Ton und Last

- **Ton (F):** Eine fremde Seite darf Ton abspielen. Er gehört zum Ton der Szenen-Quelle in OBS, für ihn gilt also „Audio über OBS steuern“ aus [szenen.md](szenen.md). Leiser stellen lässt er sich nur beim Dienst oder zusammen mit den Alerts der Szene.
- **Last:** Chromium legt Rahmen fremder Herkunft auf dem Desktop in einen eigenen Prozess, und obs-browser schaltet das nicht ab. Eine hängende Seite sollte die Alerts deshalb nicht anhalten **(U)**. Grafikleistung und Speicher teilen sich trotzdem alle.
- **Notausschalter** ist das Auge. Reagiert das Overlay nicht mehr, danach die Quelle in OBS neu laden: Das Widget kommt nicht wieder.

### Oberfläche (F)

- **„Widgets“:** neue Art „Fremde Seite“ mit Name, Adresse und Größe. Nach dem Speichern ist das Adressfeld leer und nennt den Host. Speichern an einem eingeblendeten Widget geht wie heute durch die Live-Rückfrage.
- **„Szenen“:** Platzhalter in richtiger Größe mit Name und Host, sonst wie jedes Widget. **Das Dashboard lädt die fremde Seite nie**, seine CSP bleibt. Eine eingebettete Seite könnte dort eine falsche Anmeldung zeigen.
- Kennt die offene Seite in OBS die Art noch nicht, steht dort der vorhandene Hinweis „Lade die Browserquelle in OBS neu“.

```
Fremde Seite                                            Widget löschen
Name     [Win-Challenge      ]
Adresse  widget.example ist eingetragen.   Neue Adresse [https://…       ]
Größe    [800] × [600] Pixel
Blende das Widget vor dem Stream einmal ein und sieh in OBS nach: Ob die Seite
erscheint, kann Alertwerk nicht erkennen. Jede offene Szene lädt sie einmal.
Ihr Betreiber sieht die IP-Adresse deines Stream-Rechners.
```

## Sicherheit

| Was | Wodurch geschützt | Restrisiko |
|---|---|---|
| Szenen-Link, `?t=`-Adressen, OBS-Passwort, Topfi-Adresse | fremde Herkunft, `no-referrer`; Alertwerk schickt nichts in den Rahmen | die Seite kann den Hostnamen von Alertwerk erfahren |
| Alerts auslösen, Topfi vortäuschen | nur Topfis Fenster mit Topfis Herkunft wird gehört | keines bekannt |
| Overlay oder Topfis Rahmen umleiten | `sandbox` | keines bekannt |
| Sitzung des Dashboards | nichts Fremdes im Dashboard; Alertwerks Seiten sind nicht einbettbar | keines bekannt |
| Zwei Widgets untereinander | verschiedene Herkunft | Widgets **desselben Hosts** können einander lesen |
| Steuern von OBS über `window.obsstudio` | Die Voreinstellung „Seitenberechtigungen“ der Quelle erlaubt nur, den Status abzufragen (Stream, Aufnahme). Alertwerk braucht nie mehr | Wer sie höher stellt, gibt das womöglich auch der fremden Seite, bis hin zum Beenden des Streams **(U)**. Die Anleitung am Szenen-Link sagt, sie so zu lassen |
| Dienste auf dem Stream-Rechner (`localhost`) | nichts; OBS lässt solche Zugriffe ausdrücklich zu | der OBS-WebSocket ist nur durch sein Passwort geschützt, wie bei jeder Browserquelle |
| Das Bild | Alerts liegen immer darüber, der Rahmen ist beschnitten | Topfi und andere Widgets kann die Seite verdecken |

**Vertrauen bleibt nötig.** Der Betreiber der Seite kann ihren Inhalt jederzeit ändern und alles zeigen, was er will. Die Abschottung schützt Zugänge und Alerts, nicht das Bild.

## Schritt 2: Eigener Code (Grenzen)

Eine eigene Art neben „Fremde Seite“, mit HTML, CSS und JavaScript in Alertwerk gespeichert **(N)**. Ihr Entwurf folgt nach Schritt 1. Diese Grenzen stehen fest **(F)**:

1. **Ausgeliefert wird der Code als eigene Antwort mit der CSP `sandbox allow-scripts`, nie mit `allow-same-origin`.** Er hat damit gar keine Herkunft, auch wenn jemand seine Adresse direkt öffnet, und kommt nicht an Overlay, Sitzung oder Speicher von Alertwerk. `srcdoc` scheidet aus, weil es die CSP der Overlay-Seite erbt.
2. **Seine Adresse öffnet nur ihn selbst.** JavaScript kann die eigene Adresse lesen; sie darf weder den Szenen-Link noch ein Medien-Token enthalten.
3. **Keine Nachrichten** zwischen Overlay und Rahmen, solange es keine Kanaldaten gibt **(N)**.
4. **Der Code ist nicht verborgen:** Er steht in API, Verlauf und Export, Schlüssel gehören nicht hinein. Nach einem Import ist nichts eingeblendet, fremder Code läuft also nie von selbst an.
5. Das Dashboard führt ihn nicht aus.

Schritt 1 verbaut nichts davon, wenn er drei Dinge einhält: Der Wert von `sandbox` hängt an der Art, nicht am Rahmen allgemein. Der gesperrte eigene Host gilt nur für eingetippte Adressen. Die Adresse liegt getrennt von den Einstellungen.

## Grenzfälle

| Fall | Verhalten |
|---|---|
| Die Seite hat einen eigenen Hintergrund | Er bleibt sichtbar. Das benutzerdefinierte CSS der OBS-Quelle wirkt nicht in Rahmen; durchsichtig muss es der Dienst machen |
| Fremde Alert-Box als Widget | Sie kennt Alertwerks Warteschlange nicht und spielt gleichzeitig, unter dem Alert |
| Das Widget braucht Klicks | Geht nicht; bedient wird es beim Dienst |
| Alert spielt | Das Widget läuft darunter weiter |
| Dasselbe Widget in zwei sichtbaren Szenen | Zweimal im Bild, jedes mit eigenem Zustand |
| Szene bekommt eine neue Adresse oder wird gelöscht, Kanal gesperrt | Die Seite leert sich wie heute, der Rahmen ist weg |
| Rückfall auf eine Fassung ohne diese Art | Das Widget fehlt überall und ist nach der Rückkehr samt Adresse wieder da |

## Prüfung

1. **Bösartiges Widget (E2E):** Playwright beantwortet eine erfundene `https`-Adresse mit einer Testseite. Sie versucht, die Overlay-Seite zu lesen, Hauptfenster und Topfis Rahmen umzuleiten, Fenster und Download zu öffnen, die Kamera zu starten, eine Topfi-Nachricht zu fälschen und sich auf Alertwerks Seiten umzuleiten. Alles bleibt ohne Wirkung, der Referrer ist leer, ein Alert spielt danach normal. `localStorage` funktioniert.
2. **Kein Neuladen**, wenn Hot Words umschaltet, Platz, Größe oder Name sich ändern oder die Verbindung kurz weg ist. Neuladen bei neuer Adresse und nach Aus- und Einblenden.
3. **Je Szene:** In A eingeblendet, in B aus: Nur A bekommt die Adresse. Ausblenden in A lässt B stehen.
4. **Die Adresse steht nirgends**: keine API-Antwort, kein Verlaufsstand, kein Export, kein Fehlertext. Nach Löschen und Zurückholen und nach einem Import fehlt sie, das Auge ist gesperrt.
5. **Abgelehnt werden** `http`, `javascript:`, `data:`, Zugangsdaten, der eigene Host, 2 049 Zeichen und das elfte Widget der Art.
6. Jede HTML-Seite von Alertwerk trägt `frame-ancestors 'none'`. Das Dashboard lädt nichts Fremdes.

## Reihenfolge

**Handversuch zuerst (U), sofort möglich und ohne Produktcode:** eine kleine Testseite auf einem beliebigen `https`-Platz mit genau diesem Rahmen, als Browserquelle in OBS.

1. Die Widgets, die du wirklich nutzt: Erscheinen sie, reagieren sie, ist der Hintergrund durchsichtig?
2. Ton mit und ohne „Audio über OBS steuern“.
3. Eine Seite, die das Einbetten verbietet: Was steht im Bild?
4. Eine Endlosschleife im Rahmen: Läuft eine Animation daneben weiter?
5. Was liefert `window.obsstudio` im Rahmen?

Scheitert ein Widget, bleibt es eine eigene Browserquelle. Scheitern die meisten, lohnt Schritt 1 nicht und wird neu entschieden. Hält Punkt 4 die Animation an, rät das Formular zu einer Szene ohne Alerts.

**Danach ein PR, nach PR 4 der Szenen (F).** Was woran hängt:

| Teil | Braucht von den Szenen |
|---|---|
| Handversuch; Art, Adresse, API, Verlauf; `renderWidgets` mit bleibendem Rahmen; Goal-Seite nicht einbettbar | nichts |
| CSP mit `frame-src https:`, Adresse nur an Szenen, in denen das Widget eingeblendet ist | PR 3 (Seite und Einblenden je Szene) |
| Auge, Platzhalter im Szenen-Editor | PR 4 |

Technisch ginge Schritt 1 schon vorher, mit der einen heutigen Szene. Dann fassen aber beide Vorhaben dieselben Stellen an (`renderOverlayHtml`, `live.ts`, `SceneView.tsx`), und PR 3 und 4 müssten die neue Art mitziehen. Der PR zieht Spec, `AGENTS.md`, `DESIGN.md`, README und die Aussage zu `frame-src` in [szenen.md](szenen.md) nach.

## Belege

- MDN: [iframe](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe) (`sandbox`, Warnung zu `allow-same-origin` nur bei gleicher Herkunft; `load` kommt immer, `error` nie), [CSP sandbox](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/sandbox), [Permissions-Policy autoplay](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Permissions-Policy/autoplay) (Vorgabe `self`)
- [HTML-Standard](https://html.spec.whatwg.org/multipage/browsers.html) (Sandboxing), [Fetch-Standard](https://fetch.spec.whatwg.org/) (Teil hinter dem `#` bei Umleitungen), [CSP Level 3](https://www.w3.org/TR/CSP3/), [Prozessmodell von Chromium](https://chromium.googlesource.com/chromium/src/+/main/docs/process_model_and_site_isolation.md)
- [obs-browser](https://github.com/obsproject/obs-browser), Stand `master` am 29.12.2026: `browser-app.cpp` (Autoplay ohne Klick erlaubt, `window.obsstudio` in jedem Rahmen angelegt, Prozesstrennung nicht abgeschaltet), `browser-client.cpp` (Stufen der Seitenberechtigungen, Zugriff auf `localhost` erlaubt, eigenes CSS nur im Hauptrahmen, Fehler samt Quelladresse im Protokoll)
