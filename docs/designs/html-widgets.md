# Fremde Widgets

Entwurf für #270 unter dem Epic #264. Schritt 1, „Fremde Seite“, ist gebaut; Schritt 2 ist offen. Er baut auf [szenen.md](szenen.md) (#271) und [widgets-und-hot-words.md](widgets-und-hot-words.md) auf, ergänzt [alertwerk-spec.md](alertwerk-spec.md) (2.3, 7.5, 7.6) und beschreibt Verhalten und Verträge, keinen Code. Schritt 2 nennt nur Grenzen.

Herkunft der Aussagen: **(N)** vom Nutzer entschieden, **(F)** Festlegung dieses Entwurfs, **(U)** ungeprüft. Was nichts trägt, folgt aus dem Code oder aus den Belegen am Ende.

## Ziel und Nicht-Ziele

- **Schritt 1:** Eine fremde Seite wird über ihre Adresse zum Widget **(N)**. Der Alltagsfall ist das Widget eines anderen Dienstes, dessen Link heute als Browserquelle in OBS steckt **(N)**.
- **Schritt 2, danach:** eigener Code mit JavaScript, abgeschottet **(N)**.
- Ein fremdes Widget gibt es wie jedes andere einmal. Platz und Größe gelten je Szene, das Auge blendet es dort ein und aus **(N)**.
- Manager dürfen Adressen eintragen. Nach dem Speichern ist die Adresse verborgen **(N)**.

Nicht-Ziele: Daten aus dem Kanal für fremde Seiten oder eigenen Code **(N, vorerst)**; Mausklicks im Overlay, Lautstärke je Widget, eine Prüfung der Seite durch den Server, eine Adresse je Szene, eine Vorschau der Seite im Dashboard **(F)**.

## Was heute gilt

- **Schichten:** Topfi liegt unten, die Widgets darüber, Alerts oben. Widgets nehmen keine Mausklicks an.
- **Rahmen (iframes) gibt es für Topfi und für fremde Seiten.** Die CSP jeder Overlay-Seite erlaubt `frame-src https:`, mit Topfi zusätzlich dessen Herkunft (`renderOverlayHtml`). Topfis Adresse muss zu einer Herkunft gehören, die der Betreiber freigegeben hat (`TOPFI_ALLOWED_ORIGINS`).
- **Nachrichten aus Rahmen** nimmt die Seite nur an, wenn Herkunft und Fenster zu Topfi gehören (`handleTopfiMessage`).
- **In der Overlay-Seite stecken** ihr Link, derselbe Schlüssel als `?t=` an Medienadressen, die Topfi-Adresse mit Schlüssel und, falls eingerichtet, das OBS-Passwort hinter dem `#`.
- **`renderWidgets` baut die Schicht bei jeder Nachricht `widgets` neu auf**, also nach jedem Verbinden und sobald irgendein Widget umschaltet. Nur ein Rahmen einer fremden Seite bleibt dabei stehen (unten).
- **Einstellungen eines Widgets** stehen vollständig in API-Antwort, Verlauf und Export. Adressen fremder Seiten liegen wie Webhook-Adressen getrennt in `kv`; API und Verlauf nennen nur den Host.
- **Das Dashboard** lässt keine Rahmen zu.

## Schritt 1: Fremde Seite

### Die neue Art (F)

| | |
|---|---|
| Art, Name in der Oberfläche | `web_page`, „Fremde Seite“ |
| Einstellungen | Breite und Höhe in Pixeln, je 100 bis 1 920, Vorgabe 800 × 600 wie eine neue Browserquelle in OBS |
| Adresse | getrennt von den Einstellungen; nur `https`, bis 2 048 Zeichen, ohne Benutzername und Passwort; weder Alertwerks eigener Host (aus `PUBLIC_BASE_URL`) noch eine Herkunft aus `TOPFI_ALLOWED_ORIGINS` |
| Höchstens je Kanal | 10, wie „Text und Bild“ |
| Chat, Alarm | keiner |
| Automatisches Ausblenden | keines; `hide_at` wie bei „Text und Bild“ zehn Jahre voraus |

Breite und Höhe sind das Fenster, das die Seite sieht. Der Rahmen wird als Ganzes auf den Platz in der Szene skaliert, wie jedes Widget.

### Der Rahmen (F)

Die Overlay-Seite bindet die Adresse **direkt** ein, ohne Zwischenseite von Alertwerk:

- `sandbox="allow-scripts allow-same-origin"`, `allow="autoplay"`, `referrerpolicy="no-referrer"`.
- **`allow-same-origin` heißt: Die Seite behält ihre eigene Herkunft, nicht die von Alertwerk.** Ohne diese Freigabe enden Zugriffe auf `localStorage` und Cookies mit einem Fehler, und Abfragen beim eigenen Dienst gelten als fremd. Damit liefe gerade der Alltagsfall oft nicht. Gefährlich wäre die Kombination nur für eine Seite mit Alertwerks Herkunft; deshalb ist der eigene Host gesperrt, und jede HTML-Seite von Alertwerk verbietet das Einbetten (`frame-ancestors 'none'`, auch die Goal-Seite).
- Gesperrt bleiben: das Hauptfenster oder Nachbarrahmen umleiten, neue Fenster, Downloads, Dialoge, Formulare, dazu Kamera, Mikrofon und alles Weitere, was `allow` nicht nennt.
- **Der Rahmen hat kein `name` und kein `title`.** Den Namen läse die fremde Seite als `window.name`.
- **CSP der Overlay-Seite: `frame-src https:`, bei Topfi zusätzlich dessen Herkunft, in jeder Szene.** So wirkt eine neue Adresse ohne Neuladen des Overlays, und die fremde Seite darf auf andere `https`-Adressen umleiten. [szenen.md](szenen.md) nennt für Szenen ohne Topfi keine Rahmen; der Vertrag zum Verlegen von Topfi bleibt, samt Neuladen bei einer neuen Herkunft.
- **Der Preis:** Eine Umleitung von Topfis Adresse auf einen fremden Host, bei der der Schlüssel hinter dem `#` mitginge, hält die CSP nicht mehr auf, in keiner Overlay-Seite mit Topfi. Umleiten kann nur, wer Topfis Server betreibt, und der kennt den Schlüssel. Auflage an Topfi: siehe „Sicherheit“.
- **Nie mit Topfis Herkunft.** Topfis Rahmen hat kein `sandbox`; ein Widget gleicher Herkunft könnte seinen Schlüssel lesen und aus seinem Fenster Nachrichten schicken. Der Server lehnt solche Adressen beim Speichern ab und prüft sie vor dem Senden noch einmal, weil der Betreiber die Liste später ändern kann; bis dahin gilt eine solche Adresse auch in der API und beim Einblenden als fehlend, bleibt aber gespeichert. Die Overlay-Seite der Topfi-Szene lässt außerdem einen Rahmen aus, dessen Herkunft der erwarteten von Topfi gleicht.

### Seitenberechtigungen in OBS (F)

OBS gibt jedem Rahmen `window.obsstudio` und prüft Aufrufe nur gegen die Stufe der Browserquelle; `sandbox` ändert daran nichts. Ob Aufrufe aus einem fremden Rahmen ankommen, ist offen **(U)**; Alertwerk rechnet damit. Ab Werk ist es Stufe 1, „Lesezugriff auf OBS-Statusinformation“. Ab Stufe 4 lassen sich Szenen wechseln, in Stufe 5 lässt sich der Stream beenden.

- **Die Overlay-Seite fragt ihre Stufe beim Start einmal mit `getControlLevel` ab**, bevor es einen fremden Rahmen gibt. Nur die Antwort 0 oder 1 erlaubt Rahmen. Ist sie höher, fehlt die Funktion, wirft sie oder kommt binnen 2 s keine Antwort, legt die Seite bis zum Neuladen keinen Rahmen dieser Art an. Eine geänderte Stufe lädt die Quelle ohnehin neu. Außerhalb von OBS fehlt `window.obsstudio`, dann wird normal eingebettet. In OBS kam in der Voreinstellung nach 13 ms die Antwort 1.
- **Meldung:** In `hello.caps` nennt die Seite entweder `web_page` oder `web_page_denied`. In OBS wartet das erste `hello` dafür auf die Antwort, höchstens die 2 s; ohne OBS geht es sofort hinaus. `GET /widgets` nennt den Zustand als `overlay_denied` neben `overlay_outdated`.
- **Pult und „Widgets“ sagen** beim eingeblendeten Widget: „Seitenberechtigungen der Browserquelle zu hoch“, dazu die Abhilfe: in OBS „Lesezugriff auf OBS-Statusinformation“ wählen; steht das schon da, die Quelle neu laden; hilft das nicht, OBS aktualisieren. Die Funktion fehlt in OBS 27.0.1 und ist in 27.1.3 da.

### Eingeblendet heißt geladen (F)

- **Einblenden lädt die Seite, Ausblenden entfernt den Rahmen**, je Szene. Danach läuft dort nichts weiter, auch kein Ton. Neu laden heißt: Auge aus, Auge an.
- **Die Folge:** Was die Seite nur im eigenen Speicher hält, etwa ein laufender Countdown, beginnt nach dem Einblenden von vorn. Wer nur kurz wechseln will, wechselt die OBS-Szene: Die Seite läuft dort weiter, solange die Quelle nicht herunterfährt.
- **Ein laufender Rahmen bleibt an seinem Platz im Dokument.** Er lädt nicht neu, wenn ein anderes Widget umschaltet, die Verbindung kurz weg war oder sich Platz, Größe oder Name ändern. `renderWidgets` muss dafür ein Element mit gleicher `id`, Adresse und Einblendzeit behalten und darf es auch nicht neu einhängen.
- **Die Einblendzeit gilt je Szene** und geht als `since` in `data` mit. `shown_at` des Laufs taugt dafür nicht: Es bleibt gleich, solange das Widget in einer anderen Szene läuft. `since` ist `shown_at` aus `widget_live_overlay`, ohne Zeile das des Laufs, und wächst bei jedem neuen Einblenden, auch im selben Zeitwert. Verpasst eine Seite Aus- und Wiedereinblenden, lädt sie so trotzdem neu. Ein `show` für eine Szene, in der das Widget schon zu sehen ist, ändert nichts.
- **Jede Szene lädt ihr eigenes Exemplar.** Drei offene Szenen mit demselben Widget sind drei Seiten mit eigenem Zustand, dreifacher Last und drei Verbindungen zum Dienst.
- **Ohne Verbindung zum Server bleibt der Rahmen stehen**, wie jedes Widget. „Ausblenden“ wirkt dann erst nach dem Wiederverbinden: Das Pult zeigt schon „Ausgeblendet“, während die Seite in OBS weiterläuft.
- **Notausschalter** ist das Auge. Wirkt es nicht, hilft OBS: Die Quelle dort auszublenden nimmt das Bild weg und mit „Audio über OBS steuern“ auch den Ton; ohne den Haken läuft der Ton weiter. Beenden lässt sich die Seite nur, indem man die Quelle neu lädt („Cache der aktuellen Seite aktualisieren“).

### Adresse: eintragen ja, auslesen nein

- **Ablage (F):** der Schlüssel `widget_addresses` in `kv`, je Widget unter seiner `record_id`, mit der Revision, mit der die Adresse zuletzt geändert wurde; keine Migration. **Unverschlüsselt**, anders als Webhooks: Die Nachricht `widgets` entsteht synchron, Entschlüsseln geht nur asynchron. Verloren geht dabei nichts, denn daneben liegt schon `overlay_media_token` im Klartext, der Schlüssel zu der Seite, die die Adresse ohnehin bekommt.
- **API (F):** `POST` und `PUT /widgets` nehmen `address` an; weggelassen heißt unverändert. Keine Antwort gibt sie zurück, für keine Rolle, auch nicht als Teil eines Fehlers. `GET /widgets` nennt `address_host` und `address_revision`, beide `null` ohne Adresse. An der Revision erkennt das Formular, dass jemand anderes die Adresse geändert hat, auch beim selben Host. Fehler: `validation_failed` am Feld `address`.
- **Ans Overlay** geht sie im Feld `data` der Nachricht `widgets`, nur an Szenen, in denen das Widget eingeblendet ist, und nur an Seiten mit `web_page` in `hello.caps`.
- **Ohne Adresse** ist das Auge gesperrt, der Server antwortet `widget_empty`, die Zeile sagt „Adresse fehlt“.
- **Verlauf (F):** Eine neue Adresse gibt einen Eintrag mit Person und Host vorher und nachher, nie mit der Adresse. Dieselbe Adresse noch einmal zählt nicht als Änderung. Ersetzen, Löschen und Import entfernen die alte sofort. Jedes Schreiben und jeder Start des Objekts räumt Adressen ohne Widget weg, die ein Rückfall übrig ließ.
- **Zurückholen (F)** bringt nie eine Adresse zurück, und die Prüfung sagt es vorher: Hat sich nur die Adresse geändert, ist nichts zurückzuholen (`address_kept`). Mit anderen Änderungen kommen Name, Größe und Plätze zurück, die heutige Adresse bleibt. Ein gelöschtes Widget kommt ohne Adresse wieder (`address_missing`), das Auge ist dann gesperrt.
- **Export und Import (F):** Der Export enthält nur Art, Name, Größe und Plätze. Nach einem Import, auch dem der eigenen Sicherung, sind alle Adressen neu einzutragen; der Import-Dialog sagt das immer. Ein importiertes Widget, das seither eine Adresse bekommen hat, gilt als geändert und bleibt, wenn man den Import zurücknimmt.
- **Rückfall (F):** Die Fassung direkt vor dieser Art überspringt beim Import Widgets unbekannter Art, ohne ihren Inhalt zu prüfen, und nennt sie in der Meldung **nach** dem Import, nicht in der Rückfrage davor. Über einen Schemawechsel hinweg sperrt der Rückfall den Import ohnehin (`delete_locked`); diese Art braucht keinen.

**Verborgen heißt nicht geheim:**

| Wer | sieht die Adresse |
|---|---|
| Dashboard, jede Rolle | nein, nur den Host |
| Verlauf, Export, Fehlertexte, Protokolle des Servers | nein |
| wer den Link einer Szene kennt, in der das Widget eingeblendet ist, also auch jeder Manager | **ja**. Der Browser in OBS muss sie laden, das ist nicht zu vermeiden |
| wer eine Protokolldatei von OBS bekommt | möglich: OBS schreibt Fehler einer Seite samt Adresse der Fehlerstelle hinein, wie bei jeder Browserquelle |

Ist eine Adresse in falsche Hände geraten, hilft nur eine neue beim Dienst selbst.

### Wenn eine Seite nicht erscheint (F)

- **Alertwerk kann das nicht erkennen.** Browser melden für einen Rahmen nie einen Fehler und immer „geladen“, auch wenn die Seite fehlt oder das Einbetten verbietet (`X-Frame-Options`, `frame-ancestors`). Die Oberfläche sagt deshalb „Eingeblendet“, nie „läuft“. In Chromium ohne Fenster blieb der Rahmen dabei durchsichtig; was in OBS dann im Bild steht, ist ungeprüft **(U)**.
- **So merkt es der Nutzer vor dem Stream:** Nach dem Speichern einer neuen Adresse fordert die Meldung auf, das Widget einmal einzublenden und in OBS anzusehen, solange nichts gesendet wird. Den Link der Szene dafür nicht in einem Browser-Tab öffnen, denn die jüngste Seite bekommt die Alerts.
- **Erscheint sie nicht:** Das Widget bleibt eine eigene Browserquelle in OBS. Das ist auch der Rat für ein Widget, dessen Ton getrennt regelbar sein muss oder das OBS ausbremst.
- **Eine Prüfung durch den Server** beim Speichern gibt es nicht: Er sieht oft etwas anderes als OBS. Weil er eine eingetragene Adresse nie lädt, brauchen interne Ziele auch keine Sperrliste.
- **Zwei Dienste vorab angesehen:** Die Overlay-Adressen von StreamElements und Streamlabs verbieten das Einbetten nicht (Antwortkopf mit erfundener Kennung, 29.12.2026). Ob deren Widgets im Rahmen laufen, ist damit nicht gesagt.

### Ton und Last

- **Ton (F):** Eine fremde Seite darf Ton abspielen. Er gehört zum Ton der Szenen-Quelle in OBS, für ihn gilt also „Audio über OBS steuern“ aus [szenen.md](szenen.md). Leiser stellen lässt er sich nur beim Dienst oder zusammen mit den Alerts der Szene.
- **Last:** Chromium legt Rahmen fremder Herkunft auf dem Desktop in einen eigenen Prozess, und obs-browser schaltet das nicht ab. Eine hängende Seite sollte die Alerts deshalb nicht anhalten; in Chromium lief die Overlay-Seite dabei weiter, in OBS ist es ungeprüft **(U)**. Grafikleistung und Speicher teilen sich trotzdem alle.

### Oberfläche (F)

- **„Widgets“:** die Art „Fremde Seite“ mit Name, Adresse und Größe. Nach dem Speichern ist das Adressfeld leer und nennt den Host. Speichern an einem eingeblendeten Widget geht wie bei jedem Widget durch die Live-Rückfrage. „Adresse fehlt.“ steht auch im Pult und sperrt dort das Einblenden.
- **„Szenen“:** Platzhalter in richtiger Größe mit Name und darunter Host, ohne Adresse „Adresse fehlt“, auch eingeblendet, ohne Schild „ausgeblendet“; sonst wie jedes Widget. **Das Dashboard lädt die fremde Seite nie**, seine CSP bleibt.
- **Verlauf:** Zeile „Adresse“ mit Host vorher und nachher.
- Kennt die offene Seite in OBS die Art noch nicht, steht beim eingeblendeten Widget der Hinweis, die Browserquelle neu zu laden.

```
Fremde Seite                                            Widget löschen
Name     [Win-Challenge      ]
Adresse  widget.example ist eingetragen.   Neue Adresse [https://…       ]
Größe    [800] × [600] Pixel
Blende das Widget vor dem Stream einmal ein und sieh in OBS nach: Ob die Seite
erscheint, kann Alertwerk nicht erkennen. Jede offene Szene lädt sie einmal.
Verschwindet sie beim Ausblenden nicht, ist die Verbindung weg: Blende die Quelle
in OBS aus oder lade sie neu. Ihr Betreiber sieht die IP-Adresse deines Stream-Rechners.
```

## Sicherheit

| Was | Wodurch geschützt | Restrisiko |
|---|---|---|
| Szenen-Link, `?t=`-Adressen, OBS-Passwort, Topfi-Adresse | fremde Herkunft, `no-referrer`; Alertwerk schickt nichts in den Rahmen | die Seite kann den Hostnamen von Alertwerk erfahren (`location.ancestorOrigins`) |
| Topfis Schlüssel lesen, Topfi vortäuschen, Alerts auslösen | nur Topfis Fenster mit Topfis Herkunft wird gehört; Adressen mit Topfis Herkunft sind beim Speichern und im Overlay gesperrt | Leitet eine Seite sich später auf Topfis Herkunft um, schadet das nur, wenn dort fremde Inhalte liegen |
| Overlay oder Topfis Rahmen umleiten | `sandbox` | keines bekannt |
| Nachrichten an Topfis Rahmen (`parent.frames[n].postMessage`, geht trotz `sandbox`) | nichts in Alertwerk; Topfis Widget nimmt keine Nachrichten an ([Spec](alertwerk-spec.md) 7.7) | Auflage an Topfi: Nimmt es je welche an, muss es ihre Herkunft prüfen |
| Topfis Schlüssel bei einer Umleitung von Topfis Adresse | nichts: `frame-src https:` lässt jeden Host zu, und Topfis Rahmen hat kein `sandbox` | Auflage an Topfi: Die Overlay-Adresse leitet nie auf einen anderen Host um, und unter Topfis Host gibt es keine offene Umleitung |
| Sitzung des Dashboards | nichts Fremdes im Dashboard; Alertwerks Seiten sind nicht einbettbar | keines bekannt |
| Zwei Widgets untereinander | verschiedene Herkunft | Widgets **desselben Hosts** können einander lesen |
| Steuern von OBS über `window.obsstudio` | kein fremder Rahmen über Stufe 1 | Status und Ereignisse von OBS kann die Seite lesen, etwa ob gestreamt wird |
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

Zu den Fähigkeiten: `hello.caps` hat höchstens 8 Einträge. Mit „Fremde Seite“ nennt eine Seite höchstens sieben, genau einer ist frei.

Schritt 1 verbaut nichts davon, denn er hält drei Dinge ein: Der Wert von `sandbox` hängt an der Art, nicht am Rahmen allgemein. Der gesperrte eigene Host gilt nur für eingetippte Adressen. Die Adresse liegt getrennt von den Einstellungen.

## Grenzfälle

| Fall | Verhalten |
|---|---|
| Die Seite hat einen eigenen Hintergrund | Er bleibt sichtbar. Das benutzerdefinierte CSS der OBS-Quelle wirkt nicht in Rahmen; durchsichtig muss es der Dienst machen |
| Fremde Alert-Box als Widget | Sie kennt Alertwerks Warteschlange nicht und spielt gleichzeitig, unter dem Alert |
| Das Widget braucht Klicks | Geht nicht; bedient wird es beim Dienst |
| Die Seite setzt `color-scheme: dark` (oder umgekehrt) | Chromium kann ihr im Rahmen einen deckenden Grund geben, weil die Overlay-Seite hell ist. Dann bleibt sie eine eigene Browserquelle |
| Der Server ist länger als etwa 11 s nur für den WebSocket weg | Die Overlay-Seite lädt sich neu und mit ihr jede fremde Seite |
| Die Antwort von OBS kommt nicht in 2 s | Die Art bleibt bis zum Neuladen der Quelle gesperrt |
| Szene bekommt eine neue Adresse oder wird gelöscht, Kanal gesperrt | Die Seite leert sich wie heute, der Rahmen ist weg |
| Rückfall auf eine Fassung ohne diese Art | Overlay, „Widgets“ und Szenen-Editor lassen das Widget weg. Das Pult zeigt es weiter als Zeile, und die Szenenliste zählt es mit; Ausblenden geht, Einblenden endet mit `widget_kind_unknown`. Nach der Rückkehr ist es samt Adresse wieder da. Wird dort eine Sicherung eingespielt, ist es weg, und die nächste neue Fassung entfernt die Adresse |

## Prüfung

1. **Bösartiges Widget (E2E):** Playwright beantwortet eine erfundene `https`-Adresse mit einer Testseite. Sie versucht, die Overlay-Seite zu lesen, Hauptfenster und Topfis Rahmen umzuleiten, Fenster und Download zu öffnen, die Kamera zu starten, eine Topfi-Nachricht zu fälschen und sich auf Alertwerks Seiten umzuleiten. Alles bleibt ohne Wirkung, der Referrer ist leer, ein Alert spielt danach normal. `localStorage` funktioniert.
2. **Kein Neuladen**, wenn Hot Words umschaltet, Platz, Größe oder Name sich ändern oder die Verbindung kurz weg ist. Neuladen bei neuer Adresse und nach Aus- und Einblenden, auch wenn Szene A beides ohne Verbindung verpasst und das Widget in B durchläuft. Ausblenden ohne Verbindung: Der Rahmen bleibt und verschwindet mit dem Wiederverbinden.
3. **Je Szene:** In A eingeblendet, in B aus: Nur A bekommt die Adresse. Ausblenden in A lässt B stehen.
4. **Die Adresse steht nirgends**: keine API-Antwort, kein Verlaufsstand, kein Export, kein Fehlertext. Nach Löschen und Zurückholen und nach einem Import fehlt sie, das Auge ist gesperrt.
5. **Abgelehnt werden** `http`, `javascript:`, `data:`, Zugangsdaten, der eigene Host, jede Herkunft aus `TOPFI_ALLOWED_ORIGINS`, 2 049 Zeichen und das elfte Widget der Art. Kommt trotzdem eine Adresse mit Topfis Herkunft an, legt die Overlay-Seite keinen Rahmen an.
6. **OBS-Stufe:** Ein nachgestelltes `window.obsstudio` mit Stufe 0 und 1 und sein Fehlen laden den Rahmen. Stufe 2 bis 5, fehlende Funktion und keine Antwort laden ihn nicht; die Adresse geht nicht hinaus, das Pult nennt den Grund, Alerts spielen.
7. **Rückfall:** Eine Sicherung mit „Fremde Seite“, Regeln und Alerts lässt sich in der Fassung davor einspielen. Die Meldung danach nennt das Widget, alles andere kommt an; nach der Rückkehr läuft der Kanal.
8. Jede HTML-Seite von Alertwerk trägt `frame-ancestors 'none'`. Das Dashboard lädt nichts Fremdes.

## Handversuch

In echtem OBS mit der Voreinstellung der Browserquelle und einer eigenen Testseite, am 30.12.2026:

| Belegt | Nicht belegt **(U)** |
|---|---|
| Ein echtes Widget eines fremden `https`-Dienstes erscheint im Rahmen, mit seinen Daten | Eine hängende fremde Seite: In Chromium stand die Overlay-Seite dabei nicht still |
| Der Hintergrund ist über einem Bild durchsichtig | Die höchste Stufe der Seitenberechtigungen |
| Aus- und Einblenden wirkt sofort | Ton |
| `getControlLevel` antwortet auf der Overlay-Seite mit 1, nach 13 ms | |

## Belege

- MDN: [iframe](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe) (`sandbox`, Warnung zu `allow-same-origin` nur bei gleicher Herkunft; `load` kommt immer, `error` nie), [CSP sandbox](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/sandbox), [Permissions-Policy autoplay](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Permissions-Policy/autoplay) (Vorgabe `self`)
- [HTML-Standard](https://html.spec.whatwg.org/multipage/browsers.html) (Sandboxing), [Fetch-Standard](https://fetch.spec.whatwg.org/) (Teil hinter dem `#` bei Umleitungen), [CSP Level 3](https://www.w3.org/TR/CSP3/), [Prozessmodell von Chromium](https://chromium.googlesource.com/chromium/src/+/main/docs/process_model_and_site_isolation.md)
- [obs-browser](https://github.com/obsproject/obs-browser), Stand `master` am 29.12.2026: `browser-app.cpp` (Autoplay ohne Klick erlaubt, `window.obsstudio` in jedem Rahmen angelegt, Prozesstrennung nicht abgeschaltet), `browser-client.cpp` (Prüfung nur gegen die Stufe der Quelle, Zugriff auf `localhost` erlaubt, eigenes CSS nur im Hauptrahmen, Fehler samt Quelladresse im Protokoll), `obs-browser-source.cpp` (geänderte Stufe baut den Browser neu auf)
- OBS Studio, `libobs/obs-scene.c`: Eine ausgeblendete Quelle zählt nicht mehr als aktiv und fehlt damit im Mix.
