# Ablauf der Sprachausgabe: vor, zum oder nach dem Video

Diese Spec ergänzt [alertwerk-spec.md](alertwerk-spec.md) (7.1, 7.3, 7.4 und 7.6) und [alert-ablauf.md](alert-ablauf.md) (Ebenen, die auf die Stimme warten). Sie beschreibt Verhalten und Verträge, keinen Code.

Herkunft der Aussagen: **(N)** vom Nutzer entschieden, **(F)** Festlegung dieser Spec. Was nichts trägt, folgt aus dem Bestand. **(U)** kennzeichnet Ungeprüftes.

## 1 Absicht

Die Stimme spricht heute immer am Anfang. Künftig ist für beide Teile getrennt wählbar, wann sie zu hören sind **(N)**:

- **Ansage:** wer was getan hat, etwa „Testperson, Sub seit 5 Monaten“.
- **Nachricht:** der Text des Zuschauers.

Jeder Teil steht „Vor dem Video“, „Zum Video“ oder „Nach dem Video“, alle neun Kombinationen gehen **(N)**.

**Startfall (N):** Video, dann Ansage, dann Nachricht. Der eingeblendete Text steht vom ersten Moment an, damit man erkennt, wozu der Alert gehört, und bleibt bis zum Ende.

**Nicht-Ziele:** freie Startzeiten oder Pausen, ein eigener Zeitpunkt je Ebene für „mit der Nachricht“, verschiedene Stimmen, mehr als 200 gesprochene Zeichen.

## 2 Verhalten

### 2.1 Regeln

1. An derselben Stelle kommt erst die Ansage, dann die Nachricht **(N)**. Es spricht nie mehr als ein Teil zugleich.
2. Fehlt die Nachricht, entfällt sie ohne Pause **(N)**.
3. „Zum Video“ heißt: so früh wie heute, also nach dem festen Sound, spätestens nach 4 s. Spricht vorher schon ein Teil, beginnt der nächste mit dem Video. **(F)**
4. „Nach dem Video“ beginnt am tatsächlichen Ende des Videos. Spricht dann noch ein Teil „Zum Video“, wartet der nächste dessen Ende ab. **(F)**
5. „Vor dem Video“ hält das Video zurück, bis der Teil gesprochen ist. Es startet dann von vorn und mit Ton.
6. Lädt oder hängt das Video, wird trotzdem gesprochen **(N)**.
7. Texte und andere Ebenen richten sich nicht nach der Stimme, solange ihre eigenen Einstellungen das nicht verlangen **(N)**.
8. Alerts ohne die neue Einstellung laufen exakt wie bisher **(N)**.

### 2.2 Zeitabläufe

Beispiel: Video 10 s mit genauer Dauer, Ansage 3 s, Nachricht 5 s, kein Sound, keine Animation. Der Text steht jeweils von 0 bis zum Ende. Zeiten in Sekunden ab Start der Uhr.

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

Nr. 5 ist der heutige Standard, Nr. 1 geht heute schon über „Start: Nach der Sprachausgabe“ an der Video-Ebene, **Nr. 9 ist der Startfall**:

```
Video     ████████████████████
Ansage                        ██████
Nachricht                           ██████████
Text      ████████████████████████████████████████
          0                   10    13        18  20 s
```

### 2.3 Was „das Video“ ist (F)

Der erste zutreffende Fall gilt, bezogen auf die Ebenen, die in der Szene wirklich vorkommen:

| Inhalt | „Das Video“ | Zu Ende |
|---|---|---|
| Ebene mit Medienliste | allein der gewählte Eintrag, auch ein Bild oder GIF | Video: am Ende der Datei. Bild und GIF: nach ihrer Anzeigezeit |
| Ein oder mehrere Videos | alle Video-Ebenen, sie starten gemeinsam | wenn das letzte zu Ende ist |
| Kein Video, genau eine Bild-Ebene | dieses Bild oder GIF | nach seiner Anzeigezeit |
| Sonst (kein Medium, mehrere Bilder, im Zustand unsichtbar, Medium fehlt) | keines | sofort: Die Teile folgen direkt aufeinander, in der Reihenfolge vor, zum, nach |

- Ein **Zuschnitt** zählt mit seinem Ausschnitt.
- Obergrenze ist immer die Länge, die das Medium nach der Dauer-Einstellung hat: bei genauer Dauer höchstens 30 s, sonst höchstens die Höchstdauer oder die feste Dauer. Ein längeres oder **wiederholtes** Video gilt dort als zu Ende.
- Die **Anzeigezeit** von Bild und GIF ist „Bilder und GIFs zeigen“, ohne genaue Dauer die Mindestdauer oder die feste Dauer. Wie lange ein GIF wirklich läuft, kennt Alertwerk nicht.
- Eine über das Auge in der Ebenenliste ausgeblendete Ebene zählt mit, denn das wirkt nur im Editor. Deckkraft 0 oder eine Lage außerhalb der Bühne ändern nichts.
- Nach seinem Ende steht das letzte Bild still und ohne Ton, bis der Alert endet, auch bei wiederholten Videos. GIFs bewegen sich weiter. (Frage 1)

## 3 Ausgangslage im Code

**Sprechtext und Audio**

- Je Alert entsteht genau **ein** Audio. `alertSpeech` (`src/shared/speech.ts`) wählt die Vorlage: KI-Text, eigener Text der Regel, „Gesprochener Text“, Haupttext. `speakPolicy` setzt Platzhalter ein, prüft und kürzt auf zusammen 200 Zeichen und 400 Bytes.
- Die Nachricht kommt auf zwei Wegen hinein: an der Stelle von `{message}` oder `{args}` in der Vorlage, sonst hinten angehängt. Ansage und Nachricht sind danach nicht mehr unterscheidbar.
- Lehnt die Textregel das Ganze ab, wird ohne Nachricht neu geprüft. Fällt auch das durch, bleibt der Alert stumm.
- Erzeugt wird erst bei der Zustellung, in `prepareAlertScene` (`src/channel/stage.ts`) im Alarm-Tick, nach dem KI-Text. `speak` (`src/voice.ts`) hat höchstens 4 s, der Tick 8 s. Der Cache-Schlüssel in R2 ist der Hash aus Stimme und fertigem Text.

**Szene und Wiedergabe**

- `scene.tts` trägt eine Adresse, einen Start und eine Länge. Den Start rechnet `sceneTiming` (`src/shared/compose.ts`) aus der Soundlänge, höchstens 4 s.
- Mit #185 gibt es genau einen Übergang: Stimme zu Ende, späte Ebenen starten (`playVoiceOrder` in `src/stage.ts`, Zeitrechnung in `src/shared/voice-order.ts`). Auf das Ende eines Videos wartet nichts.
- Das Ereignis `aw-clip-end` melden nur zugeschnittene Videos. Ohne Zuschnitt gibt es nur das `ended` des Browsers, bei wiederholten Videos gar keines.
- Ein einzelnes GIF ist eine Bild-Ebene **ohne** Medienliste (`setLayerMedia`). Deshalb der dritte Fall in 2.3.

**Speichern**

- `validateComposition` prüft in `tts` nur die bekannten Felder. Ein zusätzliches Feld lässt v0.4.0 durch und ignoriert es. Unbekannte Werte in `start` und `end` lehnt es dagegen ab.
- Die Editoren von v0.4.0 und PR #214 ändern eine Kopie des ganzen Dokuments, unbekannte Felder bleiben erhalten.

## 4 Entscheidungen

### 4.1 Speicherformat (F)

Ein optionales Feld `tts.order` mit zwei Pflichtangaben, `announcement` und `message`, je `before`, `with` oder `after`. Andere Schlüssel und Werte sind ungültig (`voice_order`).

- **Eine Schreibweise je Ablauf:** Nr. 5 wird durch das Fehlen des Felds ausgedrückt, Nr. 1 wie heute durch „Start: Nach der Sprachausgabe“ am Video. Beide sind als `tts.order` ungültig (`voice_order_default`). Das hält Bestandsalerts unberührt.
- **Kopplung ans Video:** Steht ein Teil auf `before`, trägt „das Video“ zusätzlich `start: "after_voice"`, sonst darf es das nicht (4.3). So spielen v0.4.0 und alte Overlay-Seiten wenigstens „erst Stimme, dann Video“.

| Verworfen | Grund |
|---|---|
| Neue Werte an `start` und `end` der Ebenen | v0.4.0 lehnt sie beim Speichern, Import und Zurückholen ab |
| Zwei einzelne Felder mit Standardwert | Fehlen hieße je nach Video-Ebene „Vor“ oder „Zum“ |
| Freie Liste von Schritten | mächtiger als nötig, jede Lücke braucht eigene Regeln |

Es gibt **keine Schemaänderung und keine Migration**; das Dokument bleibt `v: 2`.

### 4.2 Ein Audio oder zwei (F)

**Zwei Audios nur, wenn Ansage und Nachricht an verschiedenen Stellen stehen.** Bei gleicher Stelle bleibt es bei einem Audio mit exakt dem heutigen Text. Der Startfall kostet damit nichts zusätzlich.

| Bei zwei Audios | Folge |
|---|---|
| Anfragen | zwei an Google statt einer, dazu je ein Lese- und Schreibzugriff in R2 |
| Zeichen | gleich viel: Beide Teile teilen sich weiter 200 Zeichen und 400 Bytes, die Ansage zuerst |
| Cache | je Teil ein Eintrag. Eine gleiche Ansage trifft auch bei anderer Nachricht |
| Latenz | beide laufen gleichzeitig unter derselben Frist von 4 s, es zählt die langsamere. Die Anmeldung per Service-Konto wird schon heute geteilt |

Verworfen: ein Audio mit Sprungmarke. Dafür bräuchte es SSML, das 7.3 der Spec für Zuschauertext ausschließt, oder eine geschätzte Schnittstelle.

**Trennung des Textes:**

- **Ansage:** die Vorlage nach heutiger Rangfolge, `{message}` und `{args}` leer. Auch ein KI-Text ist immer Ansage, selbst wenn er die Nachricht aufgreift.
- **Nachricht:** der Zuschauertext, wenn „Nachricht des Zuschauers vorlesen“ gilt (Alert oder Regel). `{args}` kommt nicht dazu, denn es ist ein Teil der Nachricht.
- **Gemischte eigene Vorlage:** Aus „{name} schreibt: {message}“ wird die Ansage „Testperson schreibt:“ und die Nachricht für sich. Text hinter `{message}` rückt an die Ansage. Der Editor weist darauf hin. (Frage 2)
- **Vorlage nur aus `{message}`:** Die Ansage ist leer und entfällt, nur die Nachricht spricht. So geht „Video mit Text, danach nur die Nachricht“.

**Prüfung:** Jeder Teil durchläuft die Textregel, dazu beide aneinandergehängt, damit ein gesperrter Begriff nicht über die Naht rutscht. Fällt die Nachricht oder nur die Verkettung durch, entfällt die Nachricht. Fällt die Ansage durch, bleibt der Alert stumm, wie heute.

**Ausfall:** Scheitert die Erzeugung eines Teils, spricht der andere trotzdem. Das Event-Log nennt den betroffenen Teil.

### 4.3 Zusammenspiel mit „Start“ und „Ende“ der Ebenen (F)

**Bei „dem Video“ entscheidet die Stelle der Sprachausgabe.** Für alle anderen Ebenen gilt: „die Sprachausgabe“ ist der letzte Teil, der wirklich gesprochen wird.

| Ebene | Einstellung aus #185 | Mit `tts.order` |
|---|---|---|
| Das Video | „Nach der Sprachausgabe“ | Pflicht, wenn ein Teil davor steht: Start nach diesem Teil. Sonst abgelehnt, das Video wartete auf eine Stimme, die auf das Video wartet |
| Das Video | „Mit der Sprachausgabe“ | immer abgelehnt |
| Andere | „Nach der Sprachausgabe“ | Start nach dem letzten Teil, etwa ein „Danke!“ am Schluss |
| Andere | „Mit der Sprachausgabe“ | Ende mit dem letzten Teil |
| Sprechanzeige | — | sichtbar, solange ein Teil spricht |

Abgelehnt wird mit `voice_order_conflict`. Hat ein Alert kein „Video“, ist `tts.order` erlaubt und nur eine Reihenfolge. Kommt trotzdem ein Widerspruch zur Wiedergabe, etwa nach einem Rückfall, gewinnt die Stelle der Sprachausgabe.

### 4.4 Ende, 60 s und Frist (F)

Der Alert endet am spätesten dieser Punkte:

- Ende des letzten Teils plus 2 s Nachlauf, oder plus die Länge später Ebenen, wie in #185
- Start des Videos plus seine Länge
- Mindestlänge der sofort startenden Ebenen, wie in #185

**Grenze:** Das reguläre Ende liegt wie bisher spätestens bei 58 s, mit Startreserve bei 56 s. Reicht das nicht, wird in dieser Reihenfolge gekürzt:

1. der Nachlauf
2. die Nachricht: Sie bricht so ab, dass alles Übrige passt. Bliebe weniger als 1 s, entfällt sie
3. was dann noch übersteht, hinten am Alert

Video und Ansage bleiben dadurch ganz, außer die Einstellungen selbst sprengen die Grenze. Bei einem gemeinsamen Audio nach dem Video trifft Schritt 3 von selbst das Ende der Nachricht. Für Nr. 1 und Nr. 5 bleibt die heutige Regel.

Einordnung: 200 Zeichen sind grob 15 s **(U, Schätzung)**. Mit genauer Dauer ergibt das höchstens 30 + 15 + 2 s, die Grenze greift also praktisch nur bei hoher Höchstdauer oder langer fester Dauer.

**Startreserve:** Wartet ein Teil auf ein Video, das sofort startet, bekommt die Szene immer die 2 s Startreserve. Heute hängt sie an genauer Dauer oder Zuschnitt.

**Frist:** Startreserve, spätestes reguläres Ende, je 2 s für jedes mögliche Warten (4.5) und 2 s, zusammen höchstens 60 s. Der nächste Alert folgt weiter auf `done`, eine längere Frist kostet im Normalfall nichts.

### 4.5 Wiedergabe im Overlay (F)

Maßgeblich sind die tatsächlichen Enden, geplante Zeiten sind nur die Sicherung. Das Overlay lädt alle Audios beim Empfang.

| Störung | Verhalten |
|---|---|
| Video meldet einen Ladefehler, darf nicht abspielen oder der Ausschnitt ist leer | gilt sofort als zu Ende |
| Video läuft 2 s nach seinem Start noch nicht | gilt als zu Ende. Wartet ein Teil „Nach dem Video“, erscheint es auch später nicht mehr, sonst liefe es mit Ton unter der Stimme |
| Video hängt mittendrin | gilt 2 s nach dem geplanten Ende als zu Ende, das Bild bleibt stehen |
| Video endet früher als berechnet | der nächste Teil beginnt sofort |
| Video „Nach der Sprachausgabe“ noch nicht geladen | höchstens 2 s warten, wie in #185. „Zum Video“ spricht dann trotzdem |
| Ein Teil lädt nicht, beginnt nicht binnen 2 s oder hängt 2 s über seine Länge | gilt als erledigt, der nächste Schritt folgt |

Ein ausgefallenes Video verkürzt den Alert nicht unter die geplante Videolänge, der Text bleibt also lesbar. Ein regulär beendeter Alert meldet `done` mit `ok`.

## 5 Grenzfälle

| Fall | Verhalten |
|---|---|
| Sprachausgabe aus, neutral, blockiert, anonym, beide Teile ausgefallen | Szene wie ohne `tts.order`: Das Video startet sofort, nichts wartet |
| Nur ein Teil vorhanden | seine Stelle gilt, die andere entfällt. Stünde nur die Nachricht davor und fehlt, startet das Video sofort |
| Ereignis ohne Zuschauertext (Geschenk, Follow, Raid, Follow-Welle) | nur die Ansage, an ihrer Stelle |
| Fester Sound länger als das Video | „Nach dem Video“ wartet nur auf das Video, aber nie kürzer als die heutige Wartezeit auf den Sound (höchstens 4 s) |
| Medienliste wählt ein Bild | Anzeigezeit statt Videolänge (2.3) |
| Video bei fester Dauer länger als diese | es gilt an der festen Dauer als zu Ende, danach spricht die Stimme |
| KI-Begrüßung (`src/greet.ts`) | unverändert erzeugt, zählt als Ansage |
| Topfi übernimmt | nicht betroffen, Topfi spricht und zeigt selbst. Der lokale Ersatz-Alert hält den Ablauf ein |
| Alert-Test | nutzt denselben Weg und damit den Ablauf |

## 6 Verträglichkeit

| Thema | Ergebnis |
|---|---|
| Alerts ohne das Feld | derselbe Codeweg, Szene und Frist bytegleich |
| Szene | Der Ablauf steht in einem eigenen, optionalen Block mit den Teilen (Adresse, Länge, Stelle, erlaubte Länge) und den Zeiten des Videos. `scene.tts` bleibt mit dem ersten Teil und seinem geplanten Start gefüllt, der Block `after_voice` fehlt dann |
| Zuschnitt | `render.trim` trägt denselben Block mit den Zeiten der zugeschnittenen Fassung |
| Offene ältere Overlay-Seite | Neue Seiten melden `voice_parts` in `hello.caps`. Fehlt es beim Besitzer, baut der Server den Alert ohne `tts.order`, also mit einem Audio am Anfang. Es geht nichts verloren, nur die Reihenfolge. Das Dashboard rät wie heute zum Neuladen der OBS-Quelle |
| Replay | spielt die gespeicherte Szene. Eine alte Seite spielt davon nur den ersten Teil. Alle Adressen im Block brauchen das frische Medien-Token, heute erneuert der Code nur `scene.tts` |
| Sperrbegriffe beim Replay, Event-Log | `render.tts_text` enthält beide Teile hintereinander. `cache_hit` gilt nur, wenn alle Teile aus dem Cache kamen |
| Export, Import, Duplizieren | das Dokument wandert als Ganzes, das Feld ist dabei. v0.4.0 nimmt den Export an |
| Änderungsverlauf | speichert vollständige Alert-Stände, das Feld ist ohne Zutun dabei und zurückholbar |
| Rückweg auf v0.4.0 | möglich. Das Feld bleibt gespeichert und wirkt nicht: ein Audio am Anfang, danach späte Videos. Nach dem erneuten Update gilt es wieder |
| Älterer Dashboard-Tab | erhält das Feld. Stellt er den Start des Videos um, kann der Server mit `voice_order_conflict` ablehnen |

## 7 Bedienung

Alles unter „Alert“, Gruppe „Sprachausgabe“, nur bei eingeschalteter Sprachausgabe:

- Zwei Auswahlfelder nebeneinander: **„Ansage“** und **„Nachricht des Zuschauers“**, je „Vor dem Video“, „Zum Video“, „Nach dem Video“. PR #214 hält neben „Stimme“ nur **eine** Zelle dafür frei, gebraucht wird eine eigene Zeile.
- Ein Satz darunter fasst zusammen, etwa: „Erst das Video, dann die Ansage, dann die Nachricht.“
- Ist das Vorlesen der Nachricht aus, bleibt ihr Feld bedienbar mit dem Hinweis: „Wirkt nur, wenn die Nachricht vorgelesen wird.“ Eine Regel kann das einschalten.
- Ohne „Video“ steht dort: „Dieser Alert hat kein Video. Die Teile werden nacheinander gesprochen.“ Bei genau einem Bild oder GIF: „Zählt mit der Zeit aus ‚Bilder und GIFs zeigen‘.“
- Eine Auswahl setzt Stelle und Start des Videos in einem Schritt für Rückgängig. Dieselbe Funktion gleicht beides an, wenn Medien oder Ebenen wechseln.
- Bestandsalerts zeigen „Zum Video“, oder „Vor dem Video“, wenn alle Ebenen „des Videos“ nach der Stimme starten.

**Ebene „Video“:** Mit gespeichertem Ablauf sind „Start“, „Ende“ und die Marken der Zeitleiste gesperrt: „Richtet sich nach Alert → Sprachausgabe.“ Ohne ihn bleiben sie wie heute. Bei anderen Ebenen fehlt nichts und ändert sich nichts.

**Zeitleiste und Vorschau:** Die Beispielstimme bleibt zusammen 5 s: Ansage 2 s, Nachricht 3 s, als zwei beschriftete Balken in der Sprachspur, sobald ein Ablauf gespeichert ist. Fehlt beim Vorschauereignis die Nachricht, bleibt nur die Ansage. „Sprachende“ steht am Ende des letzten Teils. Abspielen und Vorspulen nutzen dieselbe Rechnung wie das Overlay.

**Hinweise,** keiner sperrt das Speichern:

| Anlass | Text |
|---|---|
| Video, Sound und eine lange Nachricht passen nicht in die Grenze | „Mit langer Nachricht wird dieser Alert zu lang. Dann wird die Nachricht gekürzt.“ |
| Verschiedene Stellen, Vorlage enthält `{message}` oder `{args}` | „Die Nachricht wird aus dem gesprochenen Text herausgenommen und einzeln vorgelesen.“ |
| Ein Teil „Zum Video“, das Video hat Ton | „Die Stimme spricht über den Ton des Videos.“ (heute vorhanden, richtet sich künftig nach der Stelle) |

## 8 Abnahmekriterien

1. Alle neun Kombinationen laufen mit den Zeiten aus 2.2 ab, mit und ohne Nachricht.
2. Im Startfall steht der Text ab Beginn und bis zum Ende, auch wenn beide Teile ausfallen.
3. Ein Alert ohne `tts.order` ergibt dieselbe Szene, dieselbe Frist und denselben Sprechtext wie zuvor.
4. Endet das Video 1 s früher als berechnet, beginnt der nächste Teil 1 s früher.
5. Startfall, Video mit Ladefehler bei 1 s: Ansage 1–4 s, Nachricht 4–9 s, Ende 11 s. Video beginnt nie: Ansage 2–5 s, Nachricht 5–10 s, Ende 12 s. Video hängt bei 5 s: Ansage ab 12 s.
6. Fällt ein Audio aus, spricht das andere, und `done` meldet `ok`.
7. 1,5 s Sound und „Zum Video“: Die Stimme beginnt bei 1,5 s. Mit 6 s Sound beginnt sie bei 4 s.
8. Medienliste mit Video und GIF, mehrere Videos, Zuschnitt, wiederholtes Video, einzelnes GIF und Alert ohne Medium verhalten sich wie in 2.3.
9. Bei gleicher Stelle geht eine Anfrage an Google, bei verschiedenen gehen zwei gleichzeitig hinaus; zusammen höchstens 200 Zeichen.
10. Ein Sperrbegriff in der Nachricht oder über der Naht entfernt nur die Nachricht, einer in der Ansage macht den Alert stumm.
11. Sprengt der Alert die Grenze, wird zuerst der Nachlauf, dann die Nachricht gekürzt. Er endet regulär vor der Frist.
12. Der Server lehnt alle Widersprüche aus 4.1 und 4.3 ab. Ein trotzdem gespeicherter Widerspruch spielt ohne Hänger.
13. Eine Seite ohne `voice_parts` spricht Ansage und Nachricht in einem Audio am Anfang, das Dashboard zeigt den Hinweis.
14. Ein Replay spielt beide Teile mit gültiger Adresse, auch mit Zuschnitt und nach einem Wechsel des Overlay-Links.
15. v0.4.0 speichert, exportiert, importiert und spielt ein Dokument mit `tts.order`, und das Feld bleibt erhalten.
16. Der Topfi-Ersatz-Alert hält den Ablauf ein.
17. Editor: Zeitleiste, Vorschau und Overlay zeigen für dasselbe Dokument und dieselben Längen dieselben Zeiten. Widersprüche sind nicht wählbar.

## 9 Lieferschritte

| PR | Inhalt | Wirkung ohne Bedienung |
|---|---|---|
| 1 | Format mit Prüfung, Rechnung, Overlay und Szenenblock für **ein** Audio nach dem Video (Nr. 9), `voice_parts`, Hinweis für alte Seiten | keine: Kein Alert trägt das Feld. Der Server nimmt vorerst nur Nr. 9 an |
| 2 | Trennung in zwei Audios, übrige Kombinationen, Kürzung der Nachricht, Replay | keine |
| 3 | Editor, Zeitleiste und Vorschau, nach dem Merge von PR #214 | macht die Einstellung zugänglich |

- PR 1 und 2 berühren PR #214 kaum: Dort sind `src/stage.ts`, `src/voice.ts` und die Zeitrechnung in `src/shared` nicht geändert.
- Jeder PR zieht 7.1 bis 7.6 der Hauptspec nach.
- Der größte Eingriff ist der Ablauf im Overlay: aus einem Übergang wird eine Folge von Schritten. Er greift nur mit dem neuen Block, `after_voice` bleibt für Nr. 1 unverändert.
- Echte Stimme bis OBS lässt sich lokal nicht prüfen. Nach dem Release gehören OBS-Quelle neu laden und ein Test-Alert im Startfall dazu.

## 10 Offene Fragen

1. **Was ist zu sehen, wenn das Video vorbei ist und noch gesprochen wird?** Empfehlung: Das letzte Bild bleibt stehen, wie heute bei einer langen Stimme. Alternative: Das Video blendet aus, dann bleibt über dem Text eine leere Fläche.
2. **Eigene Vorlage mit `{message}` mitten im Satz, aber verschiedene Stellen:** Empfehlung: Die Nachricht herausnehmen und den Rest als Ansage sprechen, mit Hinweis im Editor. Alternative: Solche Alerts erlauben nur gleiche Stellen.
3. **Braucht die Ansage auch „Nicht vorlesen“?** Empfehlung: nein. „Gesprochener Text“ nur mit `{message}` leistet das schon, außer eine Regel hat einen eigenen Text.
