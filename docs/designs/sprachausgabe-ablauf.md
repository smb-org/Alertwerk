# Ablauf der Sprachausgabe: vor, zum oder nach dem Video

Diese Spec ergänzt [alertwerk-spec.md](alertwerk-spec.md) (7.1, 7.3, 7.4 und 7.6) und [alert-ablauf.md](alert-ablauf.md) (Ebenen, die auf die Stimme warten). Sie beschreibt Verhalten und Verträge, keinen Code.

Herkunft der Aussagen: **(N)** vom Nutzer entschieden, **(F)** Festlegung dieser Spec. Was nichts trägt, folgt aus dem Bestand. **(U)** kennzeichnet Ungeprüftes.

## 1 Absicht

Die Stimme spricht heute immer am Anfang. Künftig ist für beide Teile getrennt wählbar, wann sie zu hören sind **(N)**:

- **Ansage:** wer was getan hat, etwa „Testperson, Sub seit 5 Monaten“.
- **Nachricht:** der Text des Zuschauers.

Jeder Teil steht „Vor dem Video“, „Zum Video“ oder „Nach dem Video“, alle neun Kombinationen gehen **(N)**.

**Startfall (N):** Video, dann Ansage, dann Nachricht. Der eingeblendete Text steht schon während des Videos, damit man erkennt, wozu der Alert gehört, und bleibt bis zum Ende.

**Nicht-Ziele:** freie Startzeiten oder Pausen, ein eigener Zeitpunkt je Ebene für „mit der Nachricht“, verschiedene Stimmen, mehr als 200 gesprochene Zeichen, ein eigener Schalter „Ansage nicht vorlesen“ (4.2).

## 2 Verhalten

### 2.1 Regeln

1. An derselben Stelle kommt erst die Ansage, dann die Nachricht **(N)**. Es spricht nie mehr als ein Teil zugleich.
2. Fehlt die Nachricht, entfällt sie ohne Pause **(N)**.
3. Der erste gesprochene Teil wartet immer wie heute auf den festen Sound, höchstens 4 s. „Zum Video“ heißt sonst: sobald das Video startet und kein anderer Teil mehr spricht. **(F)**
4. „Nach dem Video“ beginnt am tatsächlichen Ende des Videos, frühestens wenn der vorige Teil fertig ist. **(F)**
5. „Vor dem Video“ hält das Video zurück, bis der Teil gesprochen ist. Es startet dann von vorn und mit seinem Ton.
6. Lädt oder hängt das Video, wird trotzdem gesprochen **(N)**.
7. Alerts ohne die neue Einstellung laufen exakt wie bisher **(N)**.

### 2.2 Zeitabläufe

Beispiel: Video 10 s mit genauer Dauer, Ansage 3 s, Nachricht 5 s, kein Sound, keine Animation. Der Text steht jeweils von 0 bis zum Ende. Sekunden ab Start der Uhr.

| Nr. | Ansage | Nachricht | Video | Ansage spricht | Nachricht spricht | Ende | Ende ohne Nachricht | Audios |
|---|---|---|---|---|---|---|---|---|
| 1 | vor | vor | 8–18 | 0–3 | 3–8 | 18 | 13 | 1 |
| 2 | vor | zum | 3–13 | 0–3 | 3–8 | 13 | 13 | 2 |
| 3 | vor | nach | 3–13 | 0–3 | 13–18 | 20 | 13 | 2 |
| 4 | zum | vor | 5–15 | 5–8 | 0–5 | 15 | 10 | 2 |
| 5 | zum | zum | 0–10 | 0–3 | 3–8 | 10 | 10 | 1 |
| 6 | zum | nach | 0–10 | 0–3 | 10–15 | 17 | 10 | 2 |
| 7 | nach | vor | 5–15 | 15–18 | 0–5 | 20 | 15 | 2 |
| 8 | nach | zum | 0–10 | 10–13 | 0–5 | 15 | 15 | 2 |
| 9 | nach | nach | 0–10 | 10–13 | 13–18 | 20 | 15 | 1 |

Nr. 5 ist der heutige Standard, Nr. 1 geht heute schon über „Start: Am Sprachende“ an der Video-Ebene, **Nr. 9 ist der Startfall**:

```
Video     ████████████████████
Ansage                        ██████
Nachricht                           ██████████
Text      ████████████████████████████████████████
          0                   10    13        18  20 s
```

### 2.3 Was „das Video“ ist (F)

**Start:** Alle Video-Ebenen und die Ebene mit der Medienliste, die in der Szene vorkommen, starten gemeinsam.

**Ende:** Mit Medienliste entscheidet allein der gewählte Eintrag, sonst das Video, das zuletzt endet.

| Fall | Zu Ende |
|---|---|
| Video mit bekannter Länge | am Ende der Datei oder des Ausschnitts |
| Länge nicht gespeichert | Das Overlay nimmt die Länge der geladenen Datei. Kennt auch der Browser keine, zählt das gemeldete Ende. Geplant wird wie heute mit der Anzeigezeit |
| Bild oder GIF aus der Medienliste | nach seiner Anzeigezeit: „Bilder und GIFs zeigen“, ohne genaue Dauer die Mindestdauer oder die feste Dauer |
| Wiederholtes Video | nach der Länge, mit der es heute zählt |
| Immer spätestens | sobald es so lange gespielt hat wie die Obergrenze der Dauer-Einstellung: 30 s, Höchstdauer oder feste Dauer. Nur ein hängendes Video gilt erst 2 s später als zu Ende (4.5) |

- **Danach** bleibt das letzte Bild stehen, solange die Stimme spricht und bis zum Ende des Alerts **(N)**, ohne Ton. Ein wiederholtes Video läuft stumm weiter **(F)**. Endet eine Datei schwarz oder transparent, ist eben das zu sehen.
- **Kein Video** (weder Video-Ebene noch Medienliste, Medium fehlt, im Zustand unsichtbar): Die Teile folgen direkt aufeinander, in der Reihenfolge vor, zum, nach.
- **Einzelnes GIF oder Bild:** Es liegt ohne Medienliste in einer Bild-Ebene (`setLayerMedia`) und zählt deshalb **nicht** als Video. Die Stimme spricht dann sofort, auch bei „Nach dem Video“. Eine Liste mit zwei Einträgen verhält sich anders als ihr einziger übrig gebliebener. Wer den Ablauf braucht, nimmt eine Videodatei. Dafür hält kein Rahmen oder Logo die Stimme auf.

## 3 Ausgangslage im Code

**Sprechtext und Audio**

- Je Alert entsteht genau **ein** Audio. `alertSpeech` (`src/shared/speech.ts`) wählt die Vorlage: KI-Text, eigener Text der Regel, „Gesprochener Text“, Haupttext. `speakPolicy` setzt die Platzhalter ein, prüft und kürzt hinten auf 200 Zeichen und 400 Bytes.
- Die Nachricht steht dort, wo die Vorlage `{message}` oder `{args}` hat, sonst hinten. Eine Vorlage „{message}, sagt {name}“ spricht also erst die Nachricht, und eine lange Nachricht verdrängt die Ansage.
- Ein leerer Sprechtext gilt heute als Regelverstoß (`policy`).
- Erzeugt wird bei der Zustellung (`prepareAlertScene` in `src/channel/stage.ts`), im Alarm-Tick von 8 s. Die 4 s in `speak` (`src/voice.ts`) begrenzen nur Google und die Anmeldung; Lesen und Schreiben in R2 haben keine Frist.

**Szene und Wiedergabe**

- `scene.tts` trägt eine Adresse, einen Start und eine Länge. Beim Replay wird nur diese Sprachadresse mit frischem Medien-Token versehen.
- Mit #185 gibt es genau einen Übergang: Stimme zu Ende, späte Ebenen starten (`playVoiceOrder` in `src/stage.ts`, `src/shared/voice-order.ts`). Auf das Ende eines Videos wartet nichts.
- `aw-clip-end` melden nur zugeschnittene Videos. Ohne Zuschnitt gibt es das `ended` des Browsers, bei wiederholten Videos kein Ende.
- Mit **Startreserve** (genaue Dauer oder Zuschnitt) bleibt die **ganze Bühne** unsichtbar, auch der Text, bis alle sofort startenden Videos bereit sind, höchstens 2 s. Dann starten Uhr, Bild und Ton gemeinsam.

**Speichern**

- `validateComposition` prüft in `tts` nur die bekannten Felder: v0.4.0 nimmt ein zusätzliches Feld an und ignoriert es. Unbekannte Werte an `start` und `end` lehnt es ab.
- Der Server speichert das Dokument, wie es kommt. Beim Zurückholen prüft er das reparierte Dokument, schreibt aber den gespeicherten Stand über einen eigenen Weg (`storedDocument` in `src/channel/changes/target.ts`).

## 4 Entscheidungen

### 4.1 Speicherformat (F)

Ein optionales Feld `tts.order` mit zwei Pflichtangaben, `announcement` und `message`, je `before`, `with` oder `after`. Anderes ist ungültig (`voice_order`). Keine Schemaänderung, keine Migration, das Dokument bleibt `v: 2`.

**Eine Schreibweise je Ablauf:** Nr. 5 ist das fehlende Feld, Nr. 1 bleibt „Start: Am Sprachende“ am Video. Beide sind als `tts.order` ungültig (`voice_order_default`).

**Der Anker am Video ist abgeleitet:** Eine gemeinsame Funktion setzt bei gültigem `tts.order` an allen Ebenen „des Videos“ `start: "after_voice"`, wenn ein Teil davor steht, sonst entfernt sie es. `end: "with_voice"` entfernt sie dort immer.

- Sie läuft beim Speichern, Import und Zurückholen, nach dem Anpassen der Medien und vor der Prüfung. **Geschrieben wird das abgeleitete Dokument**, auch beim Zurückholen.
- Ein gültiges `tts.order` scheitert damit nie am Anker, ein eigener Konfliktcode entfällt.
- Den Anker brauchen nur v0.4.0 und alte Overlay-Seiten. So spielen sie wenigstens „erst Stimme, dann Video“.
- Beim Abspielen zählt allein `tts.order`, auch wenn v0.4.0 zwischendurch einen anderen Anker gespeichert hat.

Verworfen: neue Werte an `start` und `end` (v0.4.0 lehnt sie beim Speichern, Import und Zurückholen ab) und eine freie Liste von Schritten (jede Lücke braucht eigene Regeln).

### 4.2 Sprechtext und Audios (F)

Mit `tts.order` werden Ansage und Nachricht **immer vor der Synthese getrennt**:

- **Ansage:** die Vorlage nach heutiger Rangfolge, `{message}` und `{args}` leer. Aus „{name} schreibt: {message}“ wird „Testperson schreibt:“. Ein KI-Text ist immer Ansage.
- **Nachricht:** der Zuschauertext, wenn „Nachricht des Zuschauers vorlesen“ gilt (Alert oder Regel). `{args}` ist nur ein Teil davon und kommt nicht dazu.
- **Budget:** zusammen 200 Zeichen und 400 Bytes wie heute, die Ansage zuerst. Eine sehr lange Ansage, etwa von der KI, verdrängt die Nachricht.
- **Gleiche Stelle:** Ansage und Nachricht werden in dieser Reihenfolge zu **einem** Audio verbunden. **Verschiedene Stellen:** zwei Audios.
- **Leerer Text** heißt „nichts zu sagen“, der Teil entfällt ohne Eintrag im Event-Log. Eine Vorlage nur aus `{message}` spricht daher nur die Nachricht. Deshalb gibt es keinen eigenen Schalter für die Ansage; ein eigener Text der Regel hat aber Vorrang vor dieser Vorlage.

Alerts ohne `tts.order` behalten Sprechtext, Kürzung und Einträge von heute.

**Prüfung:** Jeder Teil durchläuft die Textregel, dazu beide aneinandergehängt, damit ein Sperrbegriff nicht über die Naht rutscht. Fällt die Nachricht oder nur die Verkettung durch, entfällt die Nachricht. Bleibt danach nichts zu sagen, steht `policy` im Event-Log. Fällt die Ansage durch, bleibt der Alert stumm, wie heute.

**Zustellfrist:** Jedes Audio entsteht unter einer Frist von 4 s, nie länger als der Tick, auch das einzelne eines Alerts ohne `tts.order`. Sie umfasst Anmeldung, Google sowie Lesen und Schreiben in R2; zwei Audios entstehen gleichzeitig unter **einer** Frist. Danach geht der Alert mit dem hinaus, was da ist. Fehlt von zwei Audios eines, spricht das andere, und das Event-Log nennt den fehlenden Teil (`announcement_unavailable` oder `message_unavailable`). Ist nichts zu hören, steht dort `unavailable`.

**Erneute Zustellung:** Baut der Server die Szene neu, ersetzt er auch die TTS-Diagnose des früheren Versuchs. Das gilt für alle Alerts.

**Kosten bei zwei Audios:** eine Anfrage an Google und je ein Lese- und Schreibzugriff in R2 mehr, gleich viele Zeichen. Der Cache trifft je Teil. Ein Audio mit Sprungmarke scheidet aus, es bräuchte SSML, das 7.3 der Spec ausschließt.

### 4.3 Andere Ebenen (F)

Für alle Ebenen außer „dem Video“ meint „die Sprachausgabe“ die **letzte eingestellte Stelle, die für diese Zustellung möglich ist**. Die Nachricht ist möglich, sobald ihr Vorlesen gilt, auch wenn der Zuschauer nichts geschrieben hat.

| Letzte mögliche Stelle | „Start: Am Sprachende“ und „Ende: Am Sprachende“ greifen |
|---|---|
| nach | nach dem letzten gesprochenen Teil, **frühestens am Ende des Videos** |
| zum | nach dem letzten gesprochenen Teil, frühestens am Start des Videos |
| vor | nach dem letzten gesprochenen Teil |

So erscheint ein „Danke!“ im Startfall immer nach dem Video, mit und ohne Nachricht. Gibt es gar kein Audio (aus, neutral, blockiert, beides nicht erzeugt), gilt wie in #185: späte Ebenen starten sofort, nichts endet vorzeitig. Die Sprechanzeige ist sichtbar, solange ein Teil spricht.

**Haupttext:** Er steht ohne eigenen Sprachanker ab dem **Start der Uhr** bis zum Ende, also gemeinsam mit dem ersten Bild des Videos und spätestens 2 s nach dem Empfang (Startreserve). Eine eigene Eingangsanimation kommt dazu. Hängt der Haupttext selbst an der Sprachausgabe, gilt das, und der Editor weist darauf hin.

### 4.4 Ende und 60 s (F)

Der Alert endet am spätesten dieser Punkte:

- Ende des letzten Teils plus 2 s
- Start des Videos plus seine Länge
- Einsatz der späten Ebenen (4.3) plus deren Länge, wie in #185
- Einsatz der Ebenen „Ende: Am Sprachende“ (4.3) plus deren längste Ausgangsanimation
- Mindestlänge der übrigen Ebenen, wie in #185

Enden alle Ebenen mit der Sprachausgabe, zählt wie in #185 nur ihre längste Ausgangsanimation.

Das echte Ende des Videos verlängert den Alert nur, solange noch ein Teil oder eine Ebene darauf wartet; sonst zählt die geplante Länge.

**Eine Grenze:** Ein Alert mit dem neuen Ablauf endet spätestens **58 s nach dem Empfang**, einschließlich Startreserve und aller Wartezeiten. Was dann noch läuft, wird abgeschnitten, was noch nicht begonnen hat, entfällt. Er meldet regulär `ok`. Die harte Frist ist für solche Szenen immer 60 s, es bleiben also 2 s Abstand. Vorschau und Plan rechnen wie in #185 mit 56 s bei Startreserve, sonst 58 s. Zeitleiste und Vorschau zeigen diese vorsichtige Planung: Ein Balken wird dort abgeschnitten, ein Teil dahinter entfällt samt Zeile. Das Overlay kann bis zu 2 s mehr spielen, wenn das Video sofort bereit ist; der Editor baut die Reserve nicht nach.

- Hinten steht meist die Nachricht. **Bei langer fester Dauer oder Höchstdauer kann es auch die Ansage treffen**, bei 58 s fester Dauer kommt „Nach dem Video“ gar nicht mehr zu Wort. Der Editor warnt davor.
- Mit genauer Dauer reicht der Platz: höchstens 30 s Video, grob 15 s Sprache für 200 Zeichen **(U, Schätzung)** und die Wartezeiten.
- Preis der festen Frist: Hängt eine verbundene Overlay-Seite ganz, wartet der nächste Alert bis zu 63 s. Bei einem Verbindungsabbruch greift wie heute die erneute Zustellung.

**Startreserve:** Startet ein Video sofort und wartet ein Teil darauf, bekommt die Szene immer die Startreserve, nicht nur bei genauer Dauer oder Zuschnitt.

### 4.5 Wiedergabe im Overlay (F)

Maßgeblich sind die tatsächlichen Enden, geplante Zeiten sind die Sicherung. Das Overlay lädt alle Audios beim Empfang.

| Störung | Verhalten |
|---|---|
| Video meldet einen Fehler, darf nicht abspielen oder der Ausschnitt ist leer | gilt sofort als zu Ende |
| Sofortiges Video läuft 2 s nach Start der Uhr noch nicht | gilt als zu Ende |
| Video nach einem Teil davor ist noch nicht bereit | höchstens 2 s warten, dann gilt es als zu Ende. „Zum Video“ spricht ab da |
| Video hängt mittendrin | gilt 2 s nach seinem erwarteten Ende als zu Ende |
| Video endet früher | der nächste Teil beginnt sofort |
| Ein Audio lädt nicht, beginnt nicht binnen 2 s oder hängt 2 s über seine Länge | gilt als erledigt, der nächste Schritt folgt |

Ein Audio, das schon vorab ausgefallen ist, zählt erst an seiner Stelle im Ablauf als erledigt. Stockt das Video davor, läuft es deshalb zu Ende, höchstens 2 s über sein erwartetes Ende hinaus.

Folgt auf ein ausgefallenes Video noch ein Teil „nach“, erscheint es auch später nicht mehr, sonst liefe sein Ton unter der Stimme. Sonst darf es wie in #185 nachkommen. Ein Ausfall verkürzt den Alert nicht unter die geplante Videolänge, der Text bleibt also lesbar.

**Zwei Darstellungen bleiben bewusst nebeneinander:** `after_voice` für Bestand und Nr. 1, die neue Schrittfolge für `tts.order`. Zusammenlegen würde Bestandsalerts und gespeicherte Szenen anfassen und lohnt erst, wenn sich die Schrittfolge bewährt hat.

## 5 Grenzfälle

| Fall | Verhalten |
|---|---|
| Kein Audio vorhanden | Szene wie ohne `tts.order` und ohne Stimme, nichts wartet |
| Nur ein Teil vorhanden | seine Stelle gilt. Steht nur die Nachricht davor und fehlt sie, startet das Video sofort |
| Ereignis ohne Zuschauertext (Geschenk, Follow, Raid, Follow-Welle) | nur die Ansage, an ihrer Stelle |
| Fester Sound länger als 4 s | läuft wie heute unter der Stimme weiter |
| KI-Begrüßung (`src/greet.ts`) | unverändert erzeugt, zählt als Ansage |
| Topfi übernimmt | nicht betroffen. Der lokale Ersatz-Alert hält den Ablauf ein |
| Alert-Test | nutzt denselben Weg und damit den Ablauf |

## 6 Verträglichkeit

| Thema | Ergebnis |
|---|---|
| Szene | Ein eigener, optionaler Block trägt eine **Liste von Teilen** (Adresse, Länge, Stelle) und die Zeiten des Ablaufs. `after_voice` fehlt dann. `scene.tts` bleibt mit dem ersten Teil und seinem geplanten Start gefüllt |
| Zuschnitt | `render.trim` trägt nur die Zeiten der zugeschnittenen Fassung, keine Adressen. Die Teile stehen einmal in `render.scene` |
| Replay | Vor dem Senden bekommen **alle** Sprachadressen der Szene das aktuelle Medien-Token, mit und ohne Zuschnitt. Eine alte Seite spielt nur den ersten Teil |
| Offene ältere Overlay-Seite | Neue Seiten melden `voice_parts` in `hello.caps`. Fehlt es, baut der Server den Alert ohne `tts.order`: ein Audio am Anfang, nichts geht verloren außer der Reihenfolge. Das Dashboard rät wie heute zum Neuladen der OBS-Quelle. Entfällt die Fähigkeit erst während der Synthese, wird das Ereignis neu eingereiht (`owner_changed`) und neu gebaut |
| Event-Log, Sperrbegriffe beim Replay | `render.tts_text` enthält beide Teile hintereinander. `cache_hit` gilt nur, wenn alle Teile aus dem Cache kamen |
| Export, Import, Duplizieren, Änderungsverlauf | Das Dokument wandert als Ganzes, das Feld ist dabei. v0.4.0 nimmt den Export an |
| Rückweg auf v0.4.0 | möglich. Das Feld bleibt gespeichert und wirkt nicht: ein Audio am Anfang, danach späte Videos. Ein Replay eines neuen Ereignisses spielt nur den ersten Teil. Nach dem erneuten Update gilt das Feld wieder |
| Älterer Dashboard-Tab | erhält das Feld. Ein dort geänderter Start des Videos wird beim Speichern neu abgeleitet |

## 7 Bedienung

Unter „Alert“, Gruppe „Sprachausgabe“, bei eingeschalteter Sprachausgabe:

- Zwei Auswahlfelder nebeneinander in einer eigenen Zeile: **„Ansage“** und **„Nachricht des Zuschauers“**, je „Vor dem Video“, „Zum Video“, „Nach dem Video“.
- Ein Satz darunter fasst zusammen: „Erst das Video, dann die Ansage, dann die Nachricht.“ Hinweise stehen unter Feldern und Satz, damit sich die Felder beim Bedienen nicht verschieben.
- Neue Alerts starten mit Video, dann Ansage, dann Nachricht (beide „Nach dem Video“). Bestehende Alerts bleiben unverändert **(N)**.
- Ist das Vorlesen der Nachricht aus, bleibt ihr Feld bedienbar: „Wirkt nur, wenn die Nachricht vorgelesen wird.“ Eine Regel kann das einschalten.
- Ohne „Video“ sind beide Felder gesperrt: „Dieser Alert hat kein Video. Die Teile werden nacheinander gesprochen.“ Gespeichertes bleibt erhalten.

**Der Start „des Videos“ wird nur noch hier gesteuert (F)**, auch bei Nr. 1 und Nr. 5. An der Ebene ist er sichtbar, aber gesperrt: „Richtet sich nach Alert → Sprachausgabe.“ Dort steht, was gilt: „Sofort“, „Nach der Ansage“, „Nach der Nachricht“ oder bei Nr. 1 „Am Sprachende“. Der gespeicherte Anker allein hieße auch bei „vor, nach“ „Am Sprachende“. „Ende: Am Sprachende“ bleibt am Video nur bei Nr. 5 wählbar. Neben dem Hinweis führt „Öffnen“ in das Feld, nach dem sich der Start richtet, ohne etwas zu verstellen. Andere Ebenen behalten beide Einstellungen.

**Wann der Editor den Anker am Video schreibt (F):** nur bei einer Auswahl in den beiden Feldern, bei neuen oder gewechselten Medienebenen und beim Speichern, dort erst nach dem Vergleich auf Änderungen. Sonst ist er für die Anzeige abgeleitet; Lautstärke oder Name fassen ihn im Entwurf nicht an. Eine neue Video-Ebene bei Nr. 1 übernimmt den gemeinsamen Start der vorhandenen, bei „Gemischt“ startet sie sofort.

**Bestand:** Starten alle Ebenen „des Videos“ sofort, steht „Zum Video“ da, starten alle nach der Stimme, „Vor dem Video“. Starten sie verschieden, zeigen beide Felder „Gemischt“ mit „Die Videos starten zu verschiedenen Zeiten.“ Das bleibt so, auch beim Speichern anderer Änderungen. Erst eine bewusste Auswahl gleicht sie an; das andere Feld steht danach auf „Zum Video“. Jede Auswahl ist ein Schritt für Rückgängig.

**Zeitleiste und Vorschau:** Die Beispielstimme bleibt zusammen 5 s, bis das Abspielen mit Ton die echten Audios geholt hat; dann gelten deren Längen. Sprechen Ansage und Nachricht an derselben Stelle, sind sie wie im Stream ein Audio, und die Zeilen teilen seine Länge geschätzt nach der Textlänge. Mit gültigem `tts.order` zeigt sie zwei Zeilen mit je einem Balken, „Ansage · 2,0 s“ und „Nachricht · 3,0 s“; auf schmalen Achsen passte die Beschriftung nicht in den Balken. Nur gesprochene Teile haben eine Zeile. Ob die Nachricht möglich ist, entscheidet die Vorleseeinstellung des Alerts, auch wenn das Vorschauereignis keine Nachricht hat; dann steht nur die Ansage da. Alerts ohne `tts.order` (auch Nr. 1 und Nr. 5) behalten „Beispielstimme · 5,0 s“, denn im Stream ist es ein gemeinsames Audio. Ein Klick auf eine Sprachzeile oder ihren Balken öffnet „Alert“, rollt zur Gruppe „Sprachausgabe“ und setzt den Fokus in das passende Feld; die Beispielstimme führt zu „Ansage“. Ist das Feld gesperrt oder nicht da, geht der Fokus auf den Schalter „Vorlesen“. Die Linie „Videoende“ zeigt, wann das Video zur Ruhe kommt, danach steht sein letztes Bild. Die Linie „Sprachende“ steht dort, wo andere Ebenen einsetzen (4.3). Abspielen und Vorspulen nutzen dieselbe Rechnung wie das Overlay. Auch die Startreserve gilt: Startet das Video sofort, hält die Vorschau die Uhr an, bis es bereit ist, höchstens 2 s.

**Hinweise,** keiner sperrt das Speichern:

| Anlass | Text |
|---|---|
| Video, Sound und lange Sprache passen nicht in die Grenze (nur mit `tts.order`) | „Dieser Alert kann zu lang werden. Dann wird die Sprachausgabe am Ende abgeschnitten.“ |
| `tts.order` gesetzt, die Nachricht wird vorgelesen, Vorlage enthält `{message}` oder `{args}` | „Die Nachricht wird aus dem gesprochenen Text herausgenommen und einzeln vorgelesen.“ |
| Haupttext hängt an der Sprachausgabe | „Der Haupttext ist nicht die ganze Zeit zu sehen, weil seine Ebene an der Sprachausgabe hängt.“ |
| Ein Teil „Zum Video“, das Video hat Ton | „Die Stimme spricht über den Ton des Videos.“ |

„Kann zu lang werden“ rechnet mit 15 s Sprache (Schätzung aus 4.4) auf dem letzten eingestellten Teil, jedem Eintrag der Medienliste und dem Sound des Alerts. Der Hinweis erscheint, sobald die Sprache bei einem Eintrag abgeschnitten wird; der längste allein genügt nicht, weil mit einem Video die Startreserve abgeht. Er hängt nicht am Vorschauereignis und erscheint auch, wenn schon die Beispielstimme abgeschnitten wird. Ohne `tts.order` wird keine Sprache abgeschnitten.

## 8 Abnahmekriterien

1. Alle neun Kombinationen laufen mit den Zeiten aus 2.2 ab, mit und ohne Nachricht.
2. Im Startfall steht ein Haupttext ohne Sprachanker ab Start der Uhr bis zum Ende, auch bei verspäteter Videobereitschaft (Bühne spätestens nach 2 s sichtbar) und wenn beide Audios ausfallen. Mit Sprachanker folgt er 4.3.
3. Ein Alert ohne `tts.order` ergibt dieselbe Szene, Frist und denselben Sprechtext wie in v0.4.0, Byte für Byte.
4. Startfall, Video endet 1 s früher als berechnet: Ansage 9–12 s, Nachricht 12–17 s, Ende 19 s. Dasselbe Video ohne gespeicherte Länge: Zeiten wie in 2.2.
5. Startfall, Ladefehler bei 1 s: Ansage 1–4 s, Nachricht 4–9 s, Ende 11 s. Video beginnt nie: Ansage 2–5 s, Nachricht 5–10 s, Ende 12 s. Video hängt bei 5 s: Ansage ab 12 s.
6. Startfall mit einer Ebene „Start: Am Sprachende“: Sie erscheint mit Nachricht bei 18 s, ohne bei 13 s. Nr. 6: mit Nachricht bei 15 s, ohne bei 10 s, nicht schon bei 3 s. Eine Ebene „Ende: Am Sprachende“ beginnt dort ihren Ausgang.
7. Mit 1,5 s Sound beginnt der erste Teil bei Nr. 2, 4 und 6 bei 1,5 s, mit 6 s Sound bei 4 s.
8. Vorlage „{message}, sagt {name}“ mit 200 Zeichen Nachricht: Mit `tts.order` kommt die Ansage zuerst und vollständig, die Nachricht wird gekürzt.
9. Gleiche Stelle ergibt eine Anfrage an Google, verschiedene ergeben zwei gleichzeitige, warmer Cache keine. Hängt R2 bei einem Teil, geht der Alert nach höchstens 4 s mit dem anderen hinaus.
10. Ein Sperrbegriff in der Nachricht oder über der Naht entfernt nur die Nachricht, einer in der Ansage macht den Alert stumm. Leerer Text erzeugt keinen Fehlereintrag.
11. 52 s feste Dauer, 4 s Ansage danach, Startreserve verbraucht, Video hängt: Die Ansage beginnt 56 s nach dem Empfang und wird bei 58 s abgeschnitten, `done` meldet `ok`.
12. Ein Dokument mit gültigem `tts.order` und falschem oder fehlendem Anker am Video lässt sich speichern, importieren und zurückholen, auch wenn dabei die Medienliste entfällt. Gespeichert ist danach der abgeleitete Anker.
13. Eine Seite ohne `voice_parts` spricht alles in einem Audio am Anfang, das Dashboard zeigt den Hinweis.
14. Ein Replay spricht nach einem Wechsel des Overlay-Links alle Teile, mit und ohne Zuschnitt.
15. v0.4.0 speichert, exportiert, importiert und spielt ein Dokument mit `tts.order`, das Feld bleibt erhalten.
16. Medienliste mit Video und GIF, mehrere Videos, Zuschnitt, wiederholtes Video, einzelnes GIF und Alert ohne Medium verhalten sich wie in 2.3. Nach dem Videoende steht das letzte Bild, bis der Alert endet.
17. Der Topfi-Ersatz-Alert hält den Ablauf ein.
18. Editor, Vorschau und Overlay zeigen für dasselbe Dokument und dieselben Längen dieselben Zeiten. Ein gemischter Bestand bleibt ohne bewusste Auswahl unverändert.

## 9 Lieferschritte

| PR | Inhalt | Wirkung ohne Bedienung |
|---|---|---|
| 1 | Format, Ableitung und Prüfung, Trennung des Sprechtexts, Zustellfrist, Szenenblock als Liste, Schrittfolge im Overlay, `voice_parts`, **Token-Erneuerung und Replay**, Hinweis für alte Seiten. Der Server nimmt nur Nr. 9 an | keine, kein Alert trägt das Feld. Kriterium 3 gilt ab hier |
| 2 | zwei Audios, übrige Kombinationen | keine |
| 3 | Editor, Zeitleiste und Vorschau | macht die Einstellung zugänglich |

- Das Overlay aus PR 1 spielt schon jede Liste und jede Stelle, geprüft mit nachgebauten Szenen. Sonst bräuchte PR 2 eine weitere Fähigkeit und ein erneutes Neuladen in OBS.
- **Nach PR 1 folgt ein echter Test des Startfalls in OBS**, bevor PR 2 beginnt: das Feld bei einem einzelnen Test-Alert über den vorhandenen Endpunkt in der Browser-Konsole des angemeldeten Dashboards setzen, OBS-Quelle neu laden, Test-Alert senden und das Feld ebenso wieder entfernen.
- PR 1 und 2 ändern nichts unter `src/dashboard`, dort wird parallel weitergearbeitet. PR 3 stimmt sich damit ab.
- Jeder PR zieht 7.1 bis 7.6 der Hauptspec nach.
