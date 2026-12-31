# Lautheit von Videos messen

Entwurf zu Schritt 2 von #313. Er baut auf dem Regler je Video auf (`media.volume`, Dialog „Zuschnitt und Ton“) und beschreibt Verhalten und Verträge, keinen Code.

Herkunft der Aussagen: **(N)** vom Nutzer entschieden, **(F)** Festlegung dieses Entwurfs, **(U)** ungeprüft. Was nichts trägt, folgt aus dem Code oder aus den [Belegen](#belege) am Ende.

## Ziel und Nicht-Ziele

Alertwerk misst, wie laut ein Video empfunden wird, sagt, welche Videos deutlich lauter sind als die anderen, und schlägt dafür einen Wert für den Regler vor.

- Gemessen wird im Browser, nicht im Worker **(N)**.
- Maßstab ist die mittlere Lautheit der Videos des Kanals **(N)**.
- Es gibt nur einen Vorschlag mit „Übernehmen“. Nichts wird von allein verstellt **(N)**.
- Leiser ja, lauter als das Original nein **(N)**.

Nicht-Ziele: Sounds, Stimme und Topfi messen; Spitzenpegel und Verzerrungen erkennen; einen Zielwert einstellen lassen; ein Knopf „Alle übernehmen“; eine Anzeige der Messwerte in Zahlen; Messen in OBS oder im Overlay.

## Messen

### Ablauf im Browser

1. Länge aus den Metadaten des Videos lesen. Ist sie unbekannt oder über **3 Minuten (F)**, gilt das Video als nicht messbar. `duration_ms` taugt dafür nicht, es ist bei 60 s gekappt.
2. Prüfen, ob die Datei sicher keine Tonspur hat (siehe unten).
3. `decodeAudioData` an einem `OfflineAudioContext` mit 48.000 Hz. Der Browser rechnet jede Abtastrate auf 48.000 Hz um. Deshalb genügen die Koeffizienten, die die Norm für 48 kHz nennt.
4. Lautheit des Ausschnitts zwischen Start und Ende rechnen, in Stücken, damit die Oberfläche bedienbar bleibt. Kein Worker-Thread, keine neue Abhängigkeit.

Die Grenze von 3 Minuten gibt es, weil `decodeAudioData` immer die ganze Tonspur in den Speicher legt, auch bei einem kurzen Ausschnitt: 48.000 × 4 Byte je Sekunde und Kanal. Bei 3 Minuten sind das in Stereo rund 66 MB, mit sechs Kanälen rund 200 MB PCM. Die Dateigröße begrenzt das nicht; 50 MB können Stunden an Ton enthalten.

### Rechenweg

ITU-R BS.1770-5, integrierte Lautheit:

- K-Bewertung mit den beiden Filtern der Norm, Blöcke von 400 ms mit 75 % Überlappung, absolute Schwelle −70 LUFS, danach relative Schwelle 10 LU unter dem Zwischenwert. Angefangene Blöcke am Ende zählen nicht.
- Stereo: beide Kanäle mit Gewicht 1. Bei sechs Kanälen zählt der Basskanal nicht, die hinteren mit 1,41.
- **Mono zählt doppelt (F).** Der Browser spielt eine Monospur auf beiden Lautsprechern. Nach der Norm käme sie 3 LU zu leise heraus, und ein lautes Monovideo bliebe unerkannt.
- **Kürzer als 400 ms (F):** ein einziger Block über die ganze Länge. Einen Ausschnitt unter 1 s lässt der Zuschnitt nicht zu; betroffen sind nur sehr kurze Dateien. Zwischen 400 ms und 3 s gilt der normale Weg ohne Sonderfall, der Wert beruht dann auf wenigen Blöcken.
- Ergebnis auf 0,1 gerundet.

### Ohne Ton oder nicht lesbar

`decodeAudioData` meldet für beides denselben Fehler. Deshalb liest eine kleine Prüfung vorher den Aufbau der Datei und antwortet nur, ob sie **sicher keine Tonspur** hat **(F)**: in MP4 die Spurarten (`hdlr`) im `moov`-Kasten, in WebM die Spuren im Element `Tracks`. Ist die Datei abgeschnitten oder anders aufgebaut als erwartet, ist nichts sicher. Die Prüfung muss vorher laufen, weil das Dekodieren den Puffer leert.

| Zustand | Wann | Gespeichert |
|---|---|---|
| nie gemessen | kein Eintrag, oder der Eintrag gehört zu anderer Datei oder anderem Ausschnitt | nein |
| gemessen | Wert über −70 LUFS | `ok` mit Wert |
| ohne Ton | sicher keine Tonspur (und nicht dekodierbar), oder der Ausschnitt ist still | `silent` |
| nicht messbar | nicht dekodierbar und eine Tonspur nicht sicher ausgeschlossen; Länge unbekannt oder zu groß | `unreadable` |

Bricht das Netz ab, ist die Datei nicht da oder wird abgebrochen, wird nichts gespeichert: Das Video bleibt „nie gemessen“. Ein `unreadable` aus einem Browser darf ein anderer später mit `ok` überschreiben. Umgekehrt **überschreibt `unreadable` nie ein `ok`**, das für dieselbe Datei und denselben Zuschnitt gilt: Der Server lässt den Wert stehen und antwortet mit dem gültigen Stand.

### Wann gemessen wird

- **Nach dem Hochladen und nach dem Ersetzen:** aus der Datei, die der Browser noch hat, erst wenn der Server den Upload bestätigt hat. `sendUpload` gibt dafür die Antwort mit ID und Adresse zurück. Ein Fehler der Messung ändert die Meldung zum Upload nicht und zeigt keine Fehlermeldung.
- **Nach dem Speichern eines geänderten Zuschnitts:** aus der Adresse des Videos, meist aus dem Zwischenspeicher des Browsers. Der Dialog schließt sofort. Eine reine Änderung der Lautstärke misst nicht neu.
- **Bestand:** „Lautstärke messen“ in der Mediathek nimmt alle nie gemessenen Videos.

Alle Wege nutzen **eine Warteschlange je Tab, immer ein Video zur Zeit**, auch wegen des Speichers. Sie läuft beim Wechsel der Ansicht weiter und endet mit dem Tab; was fehlt, bleibt „nie gemessen“. „Abbrechen“ leert sie und verwirft das laufende Video. Das Dekodieren selbst lässt sich nicht anhalten, nur sein Ergebnis verwerfen. Fertige Werte bleiben. Ein wartender Auftrag wird durch den zuletzt gespeicherten Zuschnitt ersetzt, auch wenn das wieder der des laufenden ist. Bei mehreren Videos steht jeder Wert sofort da; die Liste wird erst am Ende neu geladen, bei 404 und 409 gleich.

**Fehlschläge** (Datei lässt sich nicht laden, Wert lässt sich nicht speichern): Nur was jemand mit „Lautstärke messen“ oder „Erneut messen“ verlangt hat, meldet ihn: „1 Video konnte nicht gemessen werden.“ bzw. „2 Videos konnten nicht gemessen werden.“ Automatische Messungen nach Hochladen, Ersetzen und Zuschnitt bleiben still. Ist ein Video inzwischen gelöscht oder ersetzt (die neu geladene Liste nennt das Medium nicht mehr mit dieser Adresse), wird es ohne Meldung verworfen; fehlt nur die Datei im Speicher, bleibt die Meldung.

Messen ändert nichts am Stream und löst deshalb keine Live-Rückfrage aus.

## Speichern

### Wo

Eine Spalte `loudness` (Text, JSON, voreingestellt leer) an `media` **(F)**. Sie hält den Zustand, den Wert und **wofür er gilt**: `r2_key`, `trim_start_ms`, `trim_end_ms` zum Zeitpunkt der Messung.

Beim Lesen zählt der Eintrag nur, wenn alle drei noch zur Zeile passen. Damit muss **kein** Schreibweg den Wert löschen: Zuschnitt, Ersetzen der Datei und Zurückholen aus dem Verlauf lassen ihn von selbst verfallen, auch künftige Wege. Wird ein Zuschnitt zurückgenommen, bevor neu gemessen wurde, gilt der alte Wert wieder, zu Recht.

`GET /media` und die übrigen Antworten, die ein ganzes Medium zeigen, nennen `loudness: { state, lufs }` oder `null`, nie den Schlüssel der Datei.

### Wer schreibt, was wird geprüft

`PUT /media/:id/loudness`, Rollen und Herkunftsprüfung wie `PATCH /media/:id`. Der Körper nennt Zustand, bei `ok` den Wert, dazu `url`, `trim_start_ms` und `trim_end_ms`, mit denen gemessen wurde.

| Prüfung | Antwort |
|---|---|
| Medium fehlt oder liegt im Papierkorb | 404 `media_not_found` |
| kein Video, unbekannter Schlüssel oder Zustand | 400 mit Feld |
| Wert keine endliche Zahl, nicht zwischen −70 und +10, oder bei anderem Zustand als `ok` vorhanden | 400 mit Feld |
| Datei oder Zuschnitt passt nicht mehr | 409 `media_changed` |
| `unreadable`, aber für diese Datei und diesen Zuschnitt gilt ein `ok` | 200 mit dem gültigen Stand, nichts wird geschrieben |

Vergleich und Schreiben laufen ohne `await` dazwischen. Mehr lässt sich nicht prüfen: Der Server kennt den Ton nicht. Das genügt, denn ein falscher Wert führt nur zu einem falschen Vorschlag; das Overlay liest ihn nie.

Bei 409 verwirft das Dashboard den Wert still und lädt die Liste neu. Wer den Zuschnitt geändert oder die Datei ersetzt hat, misst danach selbst. Messen zwei Tabs dasselbe Video, gewinnt der letzte mit demselben Ergebnis.

### Kein Teil des Verlaufs

Der Messwert ist abgeleitet: Er folgt aus Datei und Zuschnitt, niemand stellt ihn ein, und es gibt nichts zurückzuholen. Er schreibt **keinen Eintrag** und gehört **nicht in den Stand und nicht in den Fingerabdruck**. Sonst gälte ein Video nach jeder Messung als seit dem Eintrag geändert, und Zurückholen meldete einen Konflikt, den niemand verursacht hat.

`loudness` steht deshalb wie `r2_key` in `omitted` der Medien in `src/channel/changes/state.ts`. Ein Schritt in `STATE_UPGRADES` ist nicht nötig. Die Route wird in der Inventur (`tests/worker/changes-coverage.test.ts`) mit diesem Grund ausgenommen. „Übernehmen“ und „Speichern“ ändern `volume` und stehen wie bisher im Verlauf.

Export und Import enthalten den Wert nicht.

### Schema

**Eigene Migration 21**, Version 20 bleibt unverändert. Jede Datenbank, die schon auf 20 steht (lokale Entwicklung, ein vorgezogenes Release), würde eine erweiterte Migration 20 überspringen und hätte die Spalte nie. Version 21 kostet dagegen nur ein Fixture `schema-21.json` und den angehobenen Stand (`SCHEMA_VERSION`, `SCHEMA_TOLERATED_VERSION`). Bestehende Videos starten als „nie gemessen“.

**Schema 20 und 21 erscheinen nur gemeinsam in einem Release.** Code mit Schema 19 startet schon auf 20 nicht. Es gibt deshalb keinen Rückfallstand auf Schema 19: Nach diesem Release kommt man nur vorwärts, mit einem Fix.

## Vergleichen und vorschlagen

Reine Funktionen in einem gemeinsamen Modul; gerechnet wird im Dashboard aus `GET /media`. Der Server speichert weder Maßstab noch Vorschlag.

- **Klang eines Videos** = Messwert + 20 · log₁₀(Lautstärke). Die eingestellte Lautstärke zählt also mit: Verglichen wird, was man hört. Ein leiser gestelltes Video gilt nicht weiter als zu laut.
- **Maßstab** = unterer Median des Klangs aller Videos mit Zustand `ok`, deren Datei da ist und die nicht auf 0 % stehen. „Unterer“ heißt: bei gerader Anzahl der kleinere der beiden mittleren Werte.
- **Mindestens 3 solche Videos (F)**, das betrachtete eingeschlossen. Ab drei kann ein einzelner Ausreißer den Median nicht über oder unter die übrigen ziehen.
- **Zu laut** ab **3 LU (F)** über dem Maßstab. Allein die Schwelle entscheidet.
- Ein Vorschlag wird nur gezeigt, wenn er unter der jetzigen Lautstärke liegt. Sonst steht nur „Deutlich lauter als die anderen Videos.“, ohne Vorschlag und ohne Knopf. Das geht nur bei sehr kleiner Lautstärke: Maßstab −49, Messwert −10, Regler auf 2 %.
- **Vorschlag** = 100 · 10^((Maßstab − Messwert) / 20), **aufgerundet** auf volle Prozent, begrenzt auf 1 bis 100.

**Warum Median und nicht Mittelwert:** Fünf Videos mit −20, −20, −20, −20 und −5 haben den Mittelwert −17 und den Median −20. Der Mittelwert ließe sich vom Ausreißer hochziehen, gerade von dem Video, das gefunden werden soll.

**Warum der Vorschlag nicht wandert:** „Übernehmen“ setzt ein Video, das über dem Maßstab liegt, auf den Maßstab oder durch das Aufrunden knapp darüber. Es bleibt also in der oberen Hälfte, und der untere Median ist danach derselbe. Beim gewöhnlichen Median mit gerader Anzahl oder beim Abrunden sänke er mit jedem Übernehmen. Von Hand gesetzte Lautstärken dürfen den Maßstab verschieben, denn dann sind die anderen Videos wirklich leiser.

**Beispiel:** Fünf Videos auf 100 % messen −24, −22, −20, −19 und −12. Maßstab ist −20. Das letzte liegt 8 LU darüber: 100 · 10^(−8/20) = 39,8, Vorschlag **40 %**. Danach klingt es wie −19,96, der Maßstab bleibt −20. Das Video mit −19 liegt 1 LU darüber und wird nicht erwähnt.

**Verhältnis zum Regler:** `HTMLMediaElement.volume` wirkt in Chrome als Faktor auf die Amplitude, 50 % sind −6 dB. Darauf beruht die Formel. Die HTML-Spezifikation schreibt das nicht vor. Die Lautstärke des Alerts bleibt außen vor, sie gilt für alle Videos des Alerts gleich.

Ein Kanal mit etwa gleich vielen leisen und lauten Videos bekommt für die lauten Vorschläge nach unten. Das ist gewollt: Lauter machen geht nicht.

## Oberfläche

Keine Zahlen und Fachwörter außer Prozent. „Deutlich lauter“ ist ein Hinweis, kein Fehler: nicht rot, mit Symbol und Text.

### Mediathek

- **Leiste über den Kacheln**, mit Inhalt nur wenn es nie gemessene Videos gibt: „3 Videos noch nicht gemessen“, Text-Knopf „Lautstärke messen“. Ihre Zeile bleibt, solange der Kanal ein Video hat, damit die Kacheln nicht springen **(F)**.
- **Während der Messung:** „Lautstärke wird gemessen: 2 von 7“, Text-Knopf „Abbrechen“. Nur Beginn und Ende werden vorgelesen, nicht jeder Schritt.
- **Danach** eine Meldung, nur wenn der Knopf der Auslöser war: „7 Videos gemessen.“, bei Bedarf „6 Videos gemessen, 1 nicht messbar.“ oder „Messung abgebrochen.“ Ließ sich ein Video nicht messen: „1 Video konnte nicht gemessen werden.“
- **Fokus:** Verschwindet ein fokussierter Knopf, weil die Messung fertig ist, geht der Fokus ohne Scrollen an die Leiste bzw. auf der Karte an „Zuschnitt und Ton“. Wer inzwischen woanders ist, bleibt dort.
- **Kachel:** „deutlich lauter“ bei zu lauten Videos.
- **Karte des gewählten Videos**, unter Zuschnitt und Lautstärke: „Deutlich lauter als die anderen Videos“, „Ohne Ton“ oder „Lautstärke nicht messbar“ mit „Erneut messen“. Sonst nichts. Das Ergebnis von „Erneut messen“ wird vorgelesen.

### Medienliste eines Alerts

Die Zeile hängt „deutlich lauter als die anderen“ an, hinter einer eigenen Lautstärke: „Video · 8,2 s · 80 % Lautstärke · deutlich lauter als die anderen“. Der Vergleich gilt gegen alle Videos des Kanals, nicht nur gegen die der Liste.

### Dialog „Zuschnitt und Ton“

Eine Zeile unter dem Regler. Sie richtet sich nach dem Stand des Reglers, nicht nur nach dem gespeicherten Wert; der Maßstab steht für die Dauer des Dialogs fest.

| Zustand | Text | Knopf |
|---|---|---|
| zu laut | „Deutlich lauter als die anderen Videos. Vorschlag: 40 %“ | „Übernehmen“ |
| zu laut, kein niedrigerer Wert möglich | „Deutlich lauter als die anderen Videos.“ | |
| nicht zu laut | „Nicht lauter als die anderen Videos.“ | |
| Regler auf 0 % | „Das Video ist stumm.“ | |
| zu wenige gemessen | „Für einen Vergleich müssen mindestens 3 Videos mit Ton gemessen sein.“ | |
| nie gemessen | „Noch nicht gemessen.“ | „Lautstärke messen“ |
| wird gemessen | „Lautstärke wird gemessen …“ | |
| ohne Ton | „Das Video hat keinen Ton.“ | |
| nicht messbar | „Die Lautstärke lässt sich nicht messen. Der Regler geht trotzdem.“ | „Erneut messen“ |
| verlangte Messung fehlgeschlagen | „Das Video konnte nicht gemessen werden.“ | „Erneut messen“ bzw. „Lautstärke messen“ |
| Zuschnitt im Dialog geändert | „Wird nach dem Speichern neu gemessen.“ | |

Der letzte Zustand geht allen anderen außer „stumm“ vor. „Übernehmen“ stellt nur den Regler; gespeichert wird wie bisher mit „Speichern“, samt Live-Rückfrage. Der Fokus geht danach auf den Regler, weil der Knopf verschwindet. Die Zeile hat eine feste Höhe, damit der Dialog nicht springt.

## Grenzfälle

- **Datei fehlt:** wird nicht gemessen, zählt nicht im Maßstab und nicht unter „noch nicht gemessen“.
- **Papierkorb:** zählt nicht. Nach dem Zurückholen gilt der Wert wieder, wenn Datei und Zuschnitt passen.
- **Mehrere Tonspuren:** gemessen wird die erste.
- **Stille in einem Video mit Ton:** zählt durch die Schwellen kaum mit. Ein Video mit einem kurzen lauten Moment misst sich laut.
- **Tonspur kürzer als das Bild:** Der Ausschnitt endet spätestens mit dem Ton. Bleibt nichts übrig, gilt „ohne Ton“.
- **Dateien, deren Metadaten eine falsche Länge nennen:** Die Grenze von 3 Minuten greift dann nicht sicher. Das ist ein bekanntes Restrisiko. Im schlimmsten Fall geht dem Tab der Speicher aus; der Upload ist da schon gespeichert.
- **WebM ohne Längenangabe** (etwa Aufnahmen aus dem Browser): Die Länge ist unbekannt, das Video gilt als nicht messbar.
- **Löschen oder Ersetzen während der Messung oder des Wartens:** Die Adresse liefert nichts mehr oder der Server antwortet mit 404 bzw. 409; das Ergebnis wird still verworfen.

Bewusst hingenommen:

- **Zweiter Tab:** Er ändert Zuschnitt oder Datei, während im Dialog ein Vorschlag übernommen wird. Der Vorschlag passt dann nicht mehr. Das gilt für den Regler schon heute, und der Nutzer bestätigt selbst mit „Speichern“.
- **R2 antwortet nicht:** Fehlt `file_missing` in der Antwort, zählt das Video als vorhanden.

## Tests

- **Rechenweg (Vitest, ohne Browser):** die Prüftöne 1 bis 6 aus EBU Tech 3341 und der 997-Hz-Ton der ITU mit ±0,1; Mono doppelt; 100 ms, 400 ms, 1 s; Stille; Ausschnitt laut gegen leise.
- **Tonspur-Prüfung:** kleine Dateien je Format mit und ohne Ton, abgeschnittene Dateien ohne Absturz und nie als „sicher ohne Ton“.
- **Vergleich:** Beispiel oben; gerade Anzahl; Ausreißer; unter drei Videos; stumme Videos; der Maßstab bleibt nach jedem „Übernehmen“ gleich, mit Zufallswerten.
- **Server:** alle Prüfungen der Route; Verfall bei Zuschnitt, Ersetzen und Zurückholen; 409 bei Änderung während der Messung; kein Eintrag im Verlauf und gleicher Fingerabdruck vor und nach der Messung; Migration von 20 nach 21 mit bestehenden Videos.
- **Dashboard:** jede Zeile der Tabelle; Upload gelingt trotz fehlgeschlagener Messung; nacheinander; Abbrechen; „Übernehmen“ speichert nicht.
- **E2E:** ein kurzes WebM mit Ton hochladen, messen, Vorschlag übernehmen, speichern.

## Reihenfolge

1. Rechenweg, Tonspur-Prüfung und Vergleich als reine Module mit Tests.
2. Migration 21, Route, Antworten, Ausnahme vom Verlauf.
3. Warteschlange im Dashboard, angebunden an Hochladen, Ersetzen und Zuschnitt.
4. Mediathek, Medienliste und Dialog, danach E2E.
5. Spec, Landkarte in `AGENTS.md` und Handtest in Chrome und Firefox.

Ein PR genügt.

## Belege

Der Upload nimmt Videos als `video/mp4` und `video/webm` bis 50 MB an (`src/media.ts`). Geprüft wird nur der Dateianfang, nicht der Codec.

Dekodieren und Rechnen, je mit 48.000 Hz am `OfflineAudioContext`, in Chrome for Testing 159 und Chromium 155 unter Linux:

| Datei | Ergebnis |
|---|---|
| MP4 mit H.264 und AAC; MP4 mit H.264 oder VP9 und Opus; WebM mit VP8 oder VP9 und Opus | lesbar |
| 1-kHz-Ton mit −23 LUFS, in den Formaten mit Opus aufgenommen | −22,98 bis −23,00 |
| MP4 und WebM ohne Tonspur | `EncodingError`, derselbe wie bei nicht dekodierbarem Ton |
| Tonspur mit Stille | lesbar, Ergebnis „still“ |

| MP4 mit 49,9 MB | Dekodieren | Rechnen | PCM | Spitze des Tab-Prozesses (leer rund 115 MB) |
|---|---|---|---|---|
| 30 s mono | 0,05 s | 0,03 s | 5 MB | 214 MB |
| 5 min stereo | 0,9 s | 0,3 s | 110 MB | 539 MB |
| 10 min stereo | 1,9 s | 0,5 s | 220 MB | 619 MB |
| 30 min mono | 2,8 s | 1,2 s | 330 MB | 844 MB |

Diese Dateien bestehen aus einer AAC-Spur und Füllbytes, ohne Bild. Ein echtes Video dieser Größe ist nicht gemessen **(U)**.

In 20.000 zufälligen Beständen verschob „Übernehmen“ den Maßstab nie. Der Rechenweg trifft die Prüftöne 1 bis 6 aus EBU Tech 3341 auf höchstens 0,03 LU (erlaubt sind 0,1) und den Prüfton der ITU auf 0,001 LU. Die Lautstärke des Elements wirkt in Chrome als Faktor: 0,5 ergab −6,02 dB, 0,1 ergab −20,00 dB.

Quellen: [ITU-R BS.1770-5](https://www.itu.int/rec/R-REC-BS.1770/en), [EBU Tech 3341](https://tech.ebu.ch/docs/tech/tech3341.pdf), [Web Audio API](https://webaudio.github.io/web-audio-api/#dom-baseaudiocontext-decodeaudiodata), [HTML, Lautstärke von Medien](https://html.spec.whatwg.org/multipage/media.html#dom-media-volume).

**Ungeprüft (U):**

- Firefox und Safari. Scheitert dort ein Format, zeigt das Dashboard „nicht messbar“.
- WebM mit Vorbis, MP4 mit HE-AAC, AC-3 oder HEVC, Ton mit sechs Kanälen aus einer echten Datei.
- Abgleich mit einem fremden Messgerät (etwa ffmpeg `ebur128`) an echter Musik und Sprache.
- Speicherbedarf auf schwachen Geräten und Telefonen.
- Ob 3 LU als Schwelle zum Bestand eines echten Kanals passen.
