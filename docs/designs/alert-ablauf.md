# Ablauf im Alert: erst die Stimme, dann das Video

Diese Spec ergänzt [alertwerk-spec.md](alertwerk-spec.md), vor allem die Abschnitte 7.1 (Alert-Dokument), 7.4 und 7.6 (Frist, Overlay), sowie [medienliste-und-geschenke.md](medienliste-und-geschenke.md) (genaue Dauer).

## Ziel und Nicht-Ziele

Ein Sub-Alert spricht zuerst den Ansagetext und die Sub-Nachricht. Erst danach startet das Video mit Ton. Wie lange die Stimme braucht, steht vorher nicht fest, feste Verzögerungen reichen deshalb nicht.

Nicht-Ziele:

- mehrere Texte je Ereignis im Alert (dafür gibt es den eigenen Text der Regel)
- frei verschiebbare Startzeiten und ein Versatz zum Sprachende („nach der Stimme + 0,5 s“); auch Einrasten beim Ziehen gehört nicht dazu
- Umbau der Regel-Oberfläche
- die Grenze von 200 Zeichen anheben, die sich Ansagetext und Sub-Nachricht teilen (`src/voice.ts`). Längere Texte werden wie heute am Ende abgeschnitten

## Entscheidungen

| Entscheidung | Verworfen | Grund |
|---|---|---|
| „Start“ und „Ende“ je Ebene | Ein Schalter je Alert nur für Videos | Auch der Text soll mit der Stimme enden können |
| Zwei feste Bezugspunkte | Freie Zeitleiste mit Zeiten | Passt nicht zu einer Stimme mit wechselnder Länge |
| Marken an den Balken der Zeitleiste schalten zwischen den Ankern um | Balken frei verschieben | Feste Zeiten gegen eine Beispielstimme wären vorgetäuscht |
| Start beim tatsächlichen Ende der Stimme, mit Obergrenze | Start nach berechneter Zeit | Lädt die Stimme verzögert, spräche sie sonst ins Video |
| Ein Zeitbudget ab Empfang | Eigene Reserven je Abschnitt | Plan, Übergang und Fehlerfälle enden an derselben Grenze |
| Kein vorzeitiges Ende (`early_end`) mit der neuen Reihenfolge | Umrechnung auf den Übergang | Ein zweiter Weg zum Ende; alte Seiten würden ihn falsch auswerten |
| Eine Szene für alle Overlay-Seiten | Eigene Fassung für alte Seiten | Alte Seiten spielen sie ohne Hänger, nur ohne Reihenfolge |

## Verhalten

| Einstellung | Werte | Standard |
|---|---|---|
| Start | „Sofort“, „Nach der Sprachausgabe“ | „Sofort“ |
| Ende | „Am Schluss“, „Mit der Sprachausgabe“ | „Am Schluss“ |

- Eine Ebene mit spätem Start ist bis dahin unsichtbar. Ein Video ist außerdem stumm und angehalten. Es läuft dann von vorn, bei einem Zuschnitt ab dessen Beginn.
- Alle späten Ebenen starten gemeinsam.
- Ohne Stimme starten späte Ebenen sofort, und Ebenen mit „Mit der Sprachausgabe“ bleiben bis zum Schluss. Das gilt, wenn die Stimme aus ist, ausfällt, durch die Textregeln blockiert ist oder der Alert neutral läuft.
- Bestehende Alerts laufen unverändert.

Beispiel mit 1,5 s Sound, 8 s Stimme und 12 s Video:

```
Sound     ███
Stimme       ████████████████
Text      ███████████████████                          Ende: Mit der Sprachausgabe
Video                        ████████████████████████  Start: Nach der Sprachausgabe
          0  1,5            9,5                     21,5 s
```

## Datenmodell und Validierung

Zwei optionale Felder an jeder Ebene außer der Sprechanzeige:

```ts
start?: "after_voice";
end?: "with_voice";
```

- Der Standard wird nicht gespeichert. Jeder andere Wert ist ungültig (`layer_timing`), auch ein ausgeschriebener Standard.
- Beide Felder zusammen sind ungültig (`layer_timing_conflict`), denn die Ebene wäre nie zu sehen.
- Die Sprechanzeige ist ohnehin nur während der Stimme sichtbar. Dort sind beide Felder ungültig (`unsupported`).
- Die Felder sind auch bei ausgeschalteter Stimme erlaubt.
- Das Dokument bleibt bei `v: 2`, eine Migration ist nicht nötig. Älterer Code ignoriert die Felder und spielt alles ab Beginn. Ein Rollback bleibt also möglich.
- Duplizieren und der Wechsel zwischen Bild und Video in der Medienliste behalten die Felder.

## Zeitberechnung

`sceneTiming` (`src/shared/compose.ts`) bleibt die einzige Rechenstelle für Server und Editor. Auch der Beginn der Stimme zieht dorthin um. Heute rechnet ihn der Server in `scene-media.ts`, die Vorschau lässt ihn weg, und die Zeitleiste hat eine eigene Formel.

Die neue Rechnung gilt nur, wenn die Szene eine Stimme und mindestens eine sichtbare Ebene mit einem der Felder hat. Sonst bleiben alle Werte wie heute.

| Größe | Bedeutung |
|---|---|
| `V` | berechnetes Ende der Stimme: Beginn plus Länge. Die Stimme beginnt wie heute nach dem festen Sound, spätestens nach 4 s |
| `N` | Länge, die derselbe Alert ohne Stimme hätte |
| `A` | Mindestlänge ab Beginn, siehe unten |
| `R` | Rest nach der Stimme, siehe unten |

**Sichtbare Länge = das Größere aus `A` und `V + R`, begrenzt durch das [Zeitbudget](#zeitbudget-von-60-s).**

`R` ist der erste zutreffende Fall:

1. Es gibt späte Ebenen: die Länge dieser Gruppe nach der gewählten Dauer-Einstellung.
2. Alle sichtbaren Ebenen enden mit der Stimme: ihre längste Ausgangsanimation. So bleibt danach keine leere Bühne. Eine Sprechanzeige zählt dabei nicht mit. `R` ist die geplante Länge. Entfällt ein Ausgang, endet der Alert im Overlay [früher](#wiedergabe-im-overlay), Vorschau und Zeitleiste zeigen weiter den Plan.
3. Sonst: 2 s Nachlauf wie heute.

`A` hängt davon ab, ob es späte Ebenen gibt:

- Mit späten Ebenen zählt die Gruppe der Ebenen, die sofort starten und bis zum Schluss bleiben:
  - „Feste Dauer“: `A` ist null. Ein langes Video hebelt die feste Dauer nicht aus, wie heute.
  - „Wie Medium“: Enthält die Gruppe ein Video, gilt ihre Länge nach denselben Regeln wie bei der späten Gruppe.
  - Hat der Alert gar kein Video und gilt die genaue Dauer, zählt der feste Sound, höchstens 30 s. Sonst ist `A` null.
- Ohne späte Ebenen ist `A` gleich `N`, im Fall 2 null.

| Dauer-Einstellung | Länge einer Gruppe |
|---|---|
| „Wie Medium“, genau | nach den heutigen Regeln (`exactVisual`), nur auf diese Gruppe angewandt: das längste Video mit der Länge seines Ausschnitts, höchstens 30 s. Ein kürzeres wiederholtes Video zählt mit „Bilder und GIFs zeigen“. Bild, GIF, Text, Formen und Videos ohne bekannte Länge zählen nur, wenn kein Video die Länge bestimmt, ebenfalls mit „Bilder und GIFs zeigen“. Ein spätes Bild (6 s) neben einem späten 2-s-Video ergibt also 2 s |
| „Wie Medium“, ungenau | nach den heutigen Regeln (`resolveDuration`) zwischen Mindest- und Höchstdauer, bei der späten Gruppe gezählt ab ihrem Start. Ein längeres Video endet an der Höchstdauer |
| „Feste Dauer“ | die feste Dauer, gezählt ab dem späten Start. Ab Alert-Beginn gezählt bliebe bei langer Stimme nichts vom Video übrig |

Weitere Regeln:

- **Medienliste:** Der gewählte Eintrag bestimmt allein die Länge seiner Gruppe. Die andere Gruppe rechnet wie ein Alert ohne Liste.
- **Fester Sound:** Er startet bei 0 und endet spätestens mit dem Bild. Ist er länger als 4 s, läuft er wie heute unter der Stimme weiter, bei kurzer Stimme auch ins Video. In die Länge der späten Gruppe zählt er nie.
- **Unsicheres Ende:** Szenen mit der neuen Reihenfolge haben kein `end_uncertain` und kein `early_end`. Endet ein Video mit unbekanntem Dateiende früher als geschätzt, bleibt sein letztes Bild bis zum geplanten Ende stehen. Das betrifft nur Zuschnitte, deren Dateiende nicht feststeht.
- **Startreserve:** Vor Beginn wartet das Overlay nur auf Videos, die sofort starten. Nur sie lösen eine Startreserve aus, ein spätes Video lädt während der Stimme.

### Zeitbudget von 60 s

Es gibt eine Grenze: Der Alert endet regulär spätestens 2 s vor seiner Frist, beides ab Empfang gerechnet. Die Frist beträgt höchstens 60 s, das reguläre Ende liegt also spätestens bei 58 s.

- **Frist** = Startreserve (2 s, falls vorhanden) + spätestes reguläres Ende + 2 s, zusammen höchstens 60 s. Das späteste reguläre Ende ist das Größte aus:
  - `A` und `N`
  - `V` + 2 s + `R`: die Stimme hängt, oder ein spätes Video lädt lange
  - nur ohne späte Ebenen: Beginn der Stimme + 2 s + längste Ausgangsanimation aller Ebenen, denn so endet der Alert bei ausgefallener Stimme

  Szenen ohne den Block behalten ihre heutige Frist.
- **Plan:** Server und Editor begrenzen die sichtbare Länge auf 58 s, mit Startreserve auf 56 s.
- **Overlay:** Jedes Ende wird am Übergang an der verbleibenden Zeit gekappt, auch in den Fehlerfällen. Gekürzt wird immer hinten.
- **Kein Platz mehr:** Bleibt bis zur Grenze weniger als 1 s, entfallen die späten Ebenen, und der Alert endet sofort, aber nicht vor `A`. Die Regel gilt im Plan (gemessen ab `V`), beim Abschluss der Stimme, also vor dem Warten auf Videos, und noch einmal am Übergang. `R` bleibt im Block ungekürzt: Endet die Stimme früher als berechnet, laufen die späten Ebenen doch noch.
- Die Warteschlange bleibt unverändert: Der nächste Alert folgt auf `done` oder nach der Frist des Servers.

## Wiedergabe im Overlay

Der Übergang richtet sich nach dem tatsächlichen Ende der Stimme. Die berechnete Zeit ist nur die Sicherung.

**Abschluss der Stimme:** Jede Szene mit dem Block `after_voice` schließt die Stimme genau einmal ab, auch wenn nur Ebenen mit „Mit der Sprachausgabe“ vorkommen. Es zählt, was zuerst eintritt. Danach ist die Stimme gestoppt, spätere Rückmeldungen werden ignoriert.

| Auslöser | Gilt als |
|---|---|
| Stimme ist zu Ende | gesprochen |
| Fehler, nachdem sie zu hören war | gesprochen |
| 2 s nach `V` noch nicht zu Ende, oder das Zeitbudget ist erreicht | gesprochen |
| Ladefehler oder Abspielen abgelehnt, auch schon vor ihrem geplanten Beginn, frühestens beim Start der Uhr | ausgefallen |
| 2 s nach ihrem geplanten Beginn noch nicht zu hören | ausgefallen |

**Übergang:**

1. Das Overlay lädt die Stimme schon beim Empfang, damit sie pünktlich beginnt.
2. Wurde gesprochen, beginnt mit dem Abschluss der Ausgang der Ebenen mit „Mit der Sprachausgabe“. Ist die Stimme ausgefallen, bleiben sie bis zum Schluss.
3. Die späten Ebenen starten, sobald die Stimme abgeschlossen ist und ihre Videos am Startpunkt bereitstehen. Darauf wartet das Overlay höchstens 2 s, nie länger als bis 2 s nach `V` und nie länger als bis 1 s vor der Grenze. Danach geht es ohne das Video weiter. Wird es später doch noch abspielbar, erscheint es und läuft von seinem Startpunkt bis zum Ende, das sich dadurch nicht verschiebt. Ein Ladefehler zählt als bereit. Ohne späte Ebenen ist der Übergang der Abschluss selbst.
4. Erst am Übergang steht das Ende fest, immer innerhalb des Zeitbudgets:
   - gesprochen: Übergang plus `R`, aber nicht vor `A`. Enden alle Ebenen mit der Stimme (Fall 2), zählt statt `R` der längste tatsächlich gespielte Ausgang. Entfallen alle Ausgänge, endet der Alert am Übergang
   - ausgefallen: Übergang plus Länge der späten Gruppe, ohne späte Ebenen plus längste Ausgangsanimation, aber nicht vor `A` und `N`

Das Video behält so seine volle Länge, wenn die Stimme kürzer oder länger läuft als berechnet, außer an der 60-s-Grenze und wenn es erst nach der Wartezeit abspielbar wird. Ein Ladefehler oder leerer Ausschnitt eines späten Videos verkürzt nichts: Die übrigen Ebenen laufen für die geplante Länge. Stopp und Frist beenden alles wie heute. Ein regulär beendeter Alert meldet `done` mit `ok`, auch nach einem Ausfall oder Hänger der Stimme.

### Animationen und Effekte

- **Eingang:** Die Verzögerung zählt ab dem Start der Ebene, bei späten Ebenen also ab dem Übergang. Ein Video läuft wie heute schon während der Verzögerung.
- **Ausgang mit der Stimme:** Verzögerung und Dauer beginnen, wenn die Stimme endet. Danach ist die Ebene weg, ein Video angehalten. Ausgang und Eingang der nächsten Ebenen überlappen sich also, das wirkt wie ein Überblenden. Wartet beim Ende der Stimme noch der Eingang einer Ebene (Einblenden oder Hineingleiten), verschwindet sie sofort und ohne Ausgang.
- **Ausgang am Schluss:** Das gemeinsame Ausblendfenster bleibt, beginnt aber frühestens am Übergang. Ist die Zeit bis zum Ende kürzer als die Ausgangsanimation, startet sie dort sofort und wird am Ende abgeschnitten, wie heute bei sehr kurzen Alerts. Ein noch wartender Eingang entfällt dann. Overlay, Zeitleiste und Vorschau nutzen dieselbe Regel. Ebenen, die mit der Stimme enden, zählen im Fenster nicht mit.
- **Ebeneneffekte** zählen ab dem Start ihrer Ebene und laufen bis zu deren tatsächlichem Ausgang, auch wenn er früher oder später liegt als berechnet.

### Szene, Replay und offene Overlay-Seiten

Die Szene bekommt die beiden Felder an ihren Ebenen und einen Block mit den Zeiten:

```ts
after_voice?: {
  voice_end_ms: number;   // V
  wait_ms: number;        // 2000
  min_visible_ms: number; // A
  rest_ms: number;        // R
};
```

- `visible_ms` ist die berechnete Länge, `visual_ms` ist hier `N`. Ohne Stimme fehlen Block und Ebenenfelder, die Szene gleicht dann der heutigen.
- `render.trim` überschreibt Zeitwerte der gespeicherten Szene. Es bekommt deshalb denselben Block mit den Werten für die zugeschnittene Fassung. Ohne Reihenfolge fehlt das Feld, Datensätze von Bestandsalerts bleiben also bytegleich, und ein fehlendes Feld heißt ohne Reihenfolge. Alle bisherigen Felder bleiben mit ihren bisherigen Wertebereichen vorhanden, `end_uncertain` und `early_end` stehen auf `null`. So liest auch älterer Code nach einem Rollback neue Datensätze.
- Ein Replay spielt Reihenfolge und Zeiten der gespeicherten Szene. Fehlt die Sprachdatei inzwischen, gilt der Fall „Stimme lädt nicht“.
- Eine alte offene Overlay-Seite ignoriert die Felder. Das Video startet dann mit dem Alert, und die Bühne bleibt bis zum berechneten Ende stehen. Weil `early_end` fehlt, beendet auch eine Seite, die nur `trim` kennt, den Alert nicht zu früh.
- Für alte Seiten trägt jede Szene mit dem Block ohne genaue Dauer `audio_end_ms` gleich `visible_ms`. Neue Seiten werten es neben dem Block nicht aus, dort endet der Sound mit dem Bild. Auf alten Seiten gilt:
  - Seite kennt `trim`, Szene mit `audio_end_ms`: Sound und Stimme enden spätestens mit dem Bild, auch bei hängender Stimme. `done` meldet `ok`.
  - Seite kennt `trim`, genaue Dauer, also ohne `audio_end_ms`: Der Sound endet über `sound.ms`. Hängt die Stimme, greift wie heute die Frist, `done` meldet `timeout`.
  - Seite älter als `trim`: Sie kennt `audio_end_ms` nicht. Bei langem Sound oder hängender Stimme greift die Frist.
- Neue Seiten melden dafür die Fähigkeit `after_voice` in `hello.caps`. Fehlt sie und nutzt ein Alert die Felder, zeigt das Dashboard den Hinweis zum Neuladen der OBS-Quelle, wie heute beim Zuschnitt.

### Topfi

Die Delegation ist nicht betroffen. Topfi spricht und zeigt seine Alerts selbst. Der lokale Ersatz-Alert läuft über den normalen Weg und hält die Reihenfolge ein. `src/topfi.ts` und `src/channel/topfi.ts` bleiben unverändert.

## Oberfläche

### Reiter „Ebene“ und „Alert“

Heute steht der Block „Alert-Einstellungen“ unter der Überschrift „Eigenschaften · Video“ und wirkt, als gehöre er zur Ebene. Zwei Reiter ersetzen Überschrift und Aufklappblock:

```
[ Ebene ]  Alert                       Ebene  [ Alert ]
─────────────────────────────          ─────────────────────────────
Ebenenname  [ Video           ]        Text
x % y % w % h %                        [ {name} {event}            ]
ABLAUF                                 Jede Regel kann einen eigenen Text
Start [ Nach der Sprachausg. ▾]        haben: Regel → „Erweitert“ →
Ende  [ Am Schluss           ▾]        „Eigener Text“.
ANIMATION                              Lautstärke, Sound, Dauer
…                                      Sprachausgabe
```

- „Alert“ enthält Text, KI-Text, Lautstärke, Sound, Dauer und Sprachausgabe. „Bilder und GIFs zeigen“ steht heute bei Medien-Ebenen in der Medienliste und zieht ebenfalls dorthin.
- Der Hinweis zum eigenen Text sagt auch, dass er angezeigten und gesprochenen Text ersetzt.
- In der Regel unter „Erweitert“ steht statt des Verweises auf die „Alert-Einstellungen“: „Ob der Alert spricht, stellst du im Alert-Editor im Reiter „Alert“ ein.“
- „Die Stimme spricht über den Ton des Videos.“ erscheint nur, wenn ein Teil zum hörbaren Video spricht ([Bedienung](sprachausgabe-ablauf.md#7-bedienung)).

Verhalten der Reiter:

- Ein vorhandener Alert öffnet mit „Ebene“, ein neuer mit „Alert“, wie heute der Aufklappblock.
- Wer eine Ebene in Liste, Leinwand oder Zeitleiste anwählt, landet auf „Ebene“, auch wenn sie schon gewählt war. Der Tastaturfokus bleibt, wo er ist. Rückgängig und Wiederholen wechseln den Reiter nicht, ebenso wenig die [Marken der Zeitleiste](#anker-auf-der-zeitleiste).
- Ohne gewählte Ebene steht unter „Ebene“: „Keine Ebene gewählt. Links eine Ebene auswählen oder hinzufügen.“
- Betrifft ein Prüffehler beim Speichern eine Ebene, öffnet „Ebene“ mit ihr, sonst „Alert“. Netzfehler und Konflikte lassen den Reiter stehen.
- „Haupttext anlegen“ und das Einfügen einer Vorlage wechseln den Reiter nicht.
- Der gewählte Reiter ist reiner Editor-Zustand und macht den Alert nicht „geändert“.

Tastatur, Screenreader und Platz:

- Umgesetzt als `tablist`, `tab` und `tabpanel` mit `useTabStrip` für das Scrollen der Leiste. Pfeiltasten, Pos1 und Ende wechseln, Tab führt in den Inhalt. Der Bereich „Ebene“ trägt den Namen der Ebene als Beschriftung.
- Die Reiter nehmen den Platz der heutigen Überschrift ein und stehen außerhalb des Scrollbereichs. Es bleibt bei genau einem Scrollbereich im Panel, nichts klebt. Jeder Reiter behält seine Scrollposition.
- Bei 1519 × 739 px sollen Reiter und „Ablauf“ ohne Scrollen zu sehen sein, das ist am gebauten Stand zu prüfen. Die Breiten 300 px (Panel) und 360 px (Handy) funktionieren ohne waagerechtes Scrollen.

### Einstellungen „Start“ und „Ende“

An Video-Ebenen und der Ebene mit der Medienliste ist der Start gesperrt: Er richtet sich nach Alert → Sprachausgabe, in den Feldern wie an den Marken der Zeitleiste. Das Ende ist dort nur wählbar, wenn Ansage und Nachricht „Zum Video“ stehen ([Bedienung](sprachausgabe-ablauf.md#7-bedienung)). Das Folgende gilt für alle anderen Ebenen.

- Zwei Auswahlfelder nebeneinander in der Gruppe „Ablauf“ direkt über „Animation“, bei Bild- und Video-Ebenen schon vor der Medienliste, damit sie bei 1519 × 739 ohne Scrollen sichtbar sind. Die Sprechanzeige hat die Gruppe nicht.
- Ist ein Feld auf die Stimme eingestellt, ist die passende Option im anderen gesperrt. So entsteht die unsinnige Kombination nicht, und nichts stellt sich von selbst um. Für die Marken der Zeitleiste gilt dieselbe Sperre.
- Beide Felder bleiben bei ausgeschalteter Sprachausgabe bedienbar. In einer reservierten Zeile steht dann: „Die Sprachausgabe ist aus, die Einstellung wirkt erst mit ihr.“ Die Zeile ist den Feldern als Beschreibung zugeordnet.
- Bei „Feste Dauer“ und späten Ebenen steht an der Dauer: „Zählt ab dem Ende der Sprachausgabe.“

### Zeitleiste und Vorschau

- Im Editor hat die Stimme eine Beispiellänge von 5 s. Eine Schätzung aus dem Text wäre bei der Sub-Nachricht genauso geraten. Der Rückfallwert 1,2 s entfällt. Die Beispielstimme gibt es nur, wenn beim gewählten Vorschauereignis auch der Server etwas zu sprechen hätte. Darüber entscheidet dieselbe Funktion wie im Stream, mit den Beispielwerten, die dieses Ereignis wirklich liefert, und den gesperrten Begriffen des Kanals. Besteht der gesprochene Text nur aus `{message}` und ist „Nachricht des Zuschauers vorlesen“ aus, gibt es also keine. Eigene Texte und Vorgaben einer Regel kennt der Editor dabei nicht.
- Die Sprachspur endet mit der Stimme, statt wie heute bis zum Schluss zu reichen. Die Balken der Ebenen liegen dort, wo sie wirklich laufen, Einzelheiten unter [Anker auf der Zeitleiste](#anker-auf-der-zeitleiste). Ziehen ändert weiter nur Verzögerung und Dauer der Animation.
- Damit zeigt die Zeitleiste auch bei bestehenden Alerts mit Stimme eine andere, richtigere Länge. Im Stream ändert sich dort nichts.
- **Abspielen:** Die Vorschau folgt den berechneten Zeiten. Die Stimme selbst ist wie heute nicht zu hören. Späte Videos stehen bis zum Übergang still und unsichtbar, die Sprechanzeige erscheint nur während der Stimme.
- **Ton:** Der Sound beginnt nur mit einem Durchlauf bei 0 von vorn. Startet die Wiedergabe später, beginnt er an der Stelle des Abspielkopfs, hinter seinem Ende bleibt er still. Heute startet ihn jede Änderung am Alert während der Wiedergabe neu.
- **Vorspulen:** Der Abspielkopf zeigt den Zustand an dieser Stelle. Die Stelle im Video folgt aus der Zeit seit dem Start der Ebene, der Länge des Ausschnitts und „Video wiederholen“, auch ohne Zuschnitt. Heute rechnet `clipTimeSeconds` die Wiederholung nur bei zugeschnittenen Videos ein. Abspielen, Vorspulen und Schleife zeigen so dasselbe Bild.
- **Schleife:** Jeder Durchlauf beginnt mit dem Anfangszustand, späte Videos wieder am Startpunkt.
- **Bearbeiten:** Steht der Kopf bei 0 und läuft nichts, zeigt die Leinwand alle Ebenen. An anderen Stellen behält eine gewählte, gerade unsichtbare Ebene ihren Umriss.
- Kacheln, Szenen- und Regel-Vorschau bleiben Standbilder ohne Beispielstimme und zeigen alle Ebenen.
- Die echte Länge prüft „Test senden“.

### Anker auf der Zeitleiste

```
                  0      1,5                 6,5                                  18,5 s
Beispielst… · 5,0 s      ███████████████████┊ Sprachende
Text             [━━━━━━━━━━━━━━━━━━━━━━━━━◆┊]                                       Ende: Mit der Sprachausgabe
Video                                      [┊◆━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━]   Start: Nach der Sprachausgabe
Rahmen           [━━━━━━━━━━━━━━━━━━━━━━━━━━┿━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━]
```

`[` ist die Startmarke, `]` die Endmarke, `◆` das Symbol für einen Anker am Sprachende.

**Anzeige**

- **Sichtbarkeitsbalken:** Jede Ebene, die in der gezeigten Szene vorkommt, hat genau einen Balken von ihrem Start bis zu ihrem Ende. Eingang und Ausgang liegen darauf und bleiben ziehbar. Bei „Mit der Sprachausgabe“ reicht der Balken bis zum Ende der Ausgangsanimation, also über die Linie hinaus.
- **Linie:** Eine senkrechte, gestrichelte Linie steht am Ende der Beispielstimme und läuft über alle Spuren. Es gibt sie, sobald die Beispielstimme da ist, auch wenn keine Ebene an ihr hängt. Ihre Beschriftung „Sprachende“ steht in der Sprachspur rechts der Linie. Liegt die Linie hinter 70 % der Breite, steht sie links davon. Linie und Beschriftung nehmen keine Zeigeraktionen an.
- **Symbol:** Hängt Start oder Ende einer Ebene an der Linie, trägt der Balken dort eine kleine Raute: beim Start rechts, beim Ende links der Linie. Sie ist reine Anzeige, ein Zug an dieser Stelle trifft den Animationsbalken darunter.
- **Sprachspur:** Sie heißt „Beispielstimme · 5,0 s“, die Zahl ist die Länge der Beispielstimme. Wird der Platz knapp, wird nur „Beispielstimme“ gekürzt, die Sekunden bleiben lesbar. `title` nennt den vollen Namen. Der Balken trägt das `aria-label` „Beispielstimme von 1,5 s bis 6,5 s“ mit den jeweiligen Zeiten.
- In der Anzeige über der Zeitleiste entfällt der Zusatz „TTS ab … s“, Spur und Linie sagen es genauer.

**Marken**

- Jeder Balken hat eine Startmarke direkt vor seinem Anfang und eine Endmarke direkt hinter seinem Ende. Sie liegen immer außerhalb des Balkens und damit nie auf einem Animationsbalken oder dessen Griff. Damit sie auch bei 0 und am Schluss Platz haben, bleibt links und rechts der Zeitachse je ein Rand von 16 px frei. Balken, Marken, Linie, Abspielkopf und die Umrechnung beim Ziehen nutzen dasselbe Rechteck: die Achse ohne die Ränder.
- Eine Marke ist 16 px breit und so hoch wie die Spur (18 px), die Zeilenhöhe bleibt 22 px. Das liegt unter dem üblichen Zielmaß von 24 px; die Felder im Panel sind der gleichwertige größere Weg.
- Klick, Enter oder Leertaste schaltet um: „Sofort“ ↔ „Nach der Sprachausgabe“, „Am Schluss“ ↔ „Mit der Sprachausgabe“. Ein Tastendruck schaltet genau einmal, auch wenn die Taste gehalten wird. Ein Zug an einer Marke bewirkt nichts, auch wenn er auf ihr endet; als Zug gilt eine Bewegung von mehr als 4 px. Solange ein Zug an Animationsbalken oder Leinwand läuft, schaltet keine Marke um.
- Marken und Panel ändern dieselben Felder über denselben Store und dieselbe Funktion. Jedes Umschalten ist genau ein Schritt für Rückgängig und Wiederholen, der Standard wird auch hier nicht gespeichert.
- Der Tastaturfokus bleibt auf der Marke, auch wenn sie an eine andere Stelle rückt. Die Reihenfolge mit Tab ist je Zeile Startmarke, Animationsbalken, Endmarke.
- Umschalten wählt die Ebene nicht an und wechselt den Reiter nicht. So verschiebt sich außerhalb der Zeitleiste nichts.
- **Sperre:** Hängt eine Seite schon am Sprachende, ist die Marke der anderen Seite gesperrt, wie die Option im Panel. Sie bleibt fokussierbar (`aria-disabled`), ist gedämpft gezeichnet und tut nichts.

`aria-label` und `title` der Marken sind gleich, „Video“ steht für den Namen der Ebene:

| Marke | Zustand | Text |
|---|---|---|
| Start | „Sofort“ | „Video, Start: Sofort. Umschalten auf: Nach der Sprachausgabe“ |
| Start | „Nach der Sprachausgabe“ | „Video, Start: Nach der Sprachausgabe. Umschalten auf: Sofort“ |
| Start | gesperrt | „Video, Start: Sofort. Gesperrt, weil die Ebene mit der Sprachausgabe endet“ |
| Ende | „Am Schluss“ | „Video, Ende: Am Schluss. Umschalten auf: Mit der Sprachausgabe“ |
| Ende | „Mit der Sprachausgabe“ | „Video, Ende: Mit der Sprachausgabe. Umschalten auf: Am Schluss“ |
| Ende | gesperrt | „Video, Ende: Am Schluss. Gesperrt, weil die Ebene nach der Sprachausgabe startet“ |

**Grenzfälle**

- **Ohne Beispielstimme** (Sprachausgabe aus, Zustand „Neutral“ oder kein sprechbarer Text): Sprachspur, Linie, Symbole und Marken fehlen, alle Balken reichen vom Beginn bis zum Schluss. Die gespeicherten Felder bleiben erhalten und gelten wieder, sobald die Stimme da ist. Im Panel bleiben sie bedienbar.
- **Sprechanzeige:** Ihr Balken reicht vom Beginn bis zum Ende der Beispielstimme. Sie hat weder Marken noch Symbol. Ohne Beispielstimme bleibt ihre Spur leer, denn sie ist dann nie zu sehen. Ihre Animationsbalken bleiben, wo sie heute sind.
- **Ausgeblendete Ebene:** Das Auge in der Ebenenliste wirkt nur auf die Leinwand. Balken, Zeiten und Marken bleiben unverändert und bedienbar.
- **Gesperrte Ebene:** Das Schloss schützt nur Lage und Größe. Marken und Animationsbalken bleiben bedienbar, wie die Felder im Panel.
- **Ebene nicht in der Szene** (im gezeigten Zustand nicht sichtbar oder ohne Medium): Die Zeile bleibt, die Spur ist leer. Einstellen lässt sich die Ebene im Panel.
- **Kurze Balken:** Ein Animationsbalken ist mindestens 8 px breit und liegt immer innerhalb seines Sichtbarkeitsbalkens; was darüber hinausragt, wird nur in der Anzeige gekappt oder hineingerückt. Ist der Sichtbarkeitsbalken selbst schmaler als 8 px, ist der Animationsbalken so breit wie er. Der Griff für die Dauer nimmt höchstens die halbe Breite ein. Genaue Werte stehen im Panel.
- **Eingang und Ausgang übereinander:** Überdecken sich die gezeichneten Balken einer Ebene, teilen sie sich die Spurhöhe: Eingang oben, Ausgang unten, je 9 px. So bleiben Verzögerung und Dauer von beiden greifbar. Sonst nutzen sie wie heute die volle Höhe.
- **Marken nah beieinander:** Zwischen Start- und Endmarke einer Ebene liegt immer der Balken, sie überdecken sich also nie. Über einer Marke liegt höchstens der 2 px breite Abspielkopf; der Rest der Marke bleibt klickbar.
- **360 px Breite:** Die Ränder und die Größe der Marken bleiben gleich, die Achse wird schmaler. Es gibt kein waagerechtes Scrollen, die Zeilen scrollen wie heute senkrecht.
- **Während der Wiedergabe:** Marken bleiben bedienbar. Die Wiedergabe läuft mit den neuen Zeiten weiter, wie bei jeder Änderung im Panel. Ein unveränderter Sound spielt an seiner Stelle weiter. Verschiebt sich der Start eines Videos, springt es an die Stelle, die zum Abspielkopf gehört, oder wartet still an seinem Startpunkt. Endet die Szene jetzt vor dem Abspielkopf, beginnt sie samt Sound neu bei 0. Im Stillstand rückt der Kopf dann ans neue Ende.

## Teststrategie

Die Rechnung wird als freie Funktion geprüft, die Wiedergabe mit steuerbarer Uhr und Medienattrappen, der ganze Ablauf in wenigen E2E-Fällen.

**Rechnung und Validierung**

- [x] Ein Dokument ohne neue Felder ergibt dieselbe Szene und Frist wie zuvor, mit und ohne Stimme.
- [x] Mit neuen Feldern, aber ohne Stimme, gleicht die Szene der eines Dokuments ohne sie.
- [x] Das Beispiel oben ergibt 21,5 s. Mit 2 s und 15 s Stimme verschiebt sich nur der Start des Videos.
- [x] Alle Dauer-Einstellungen, Bild und Video aus der Medienliste, Zuschnitt sowie Sound unter und über 4 s.
- [x] 5 s Stimme, genaue Dauer, „Bilder und GIFs zeigen“ 6 s: Ein wiederholter 2-s-Ausschnitt und ein Video ohne bekannte Länge ergeben je 11 s, ein spätes Bild neben einem späten 2-s-Video 7 s.
- [x] `A` in allen drei Dauer-Einstellungen: 5 s Stimme, späte Ebene und ein sofortiges 30-s-Video ergeben bei fester Dauer 8 s 13 s, ungenau mit 4 bis 15 s 15 s, genau 30 s.
- [x] Eine Szene mit `after_voice` hat nie `end_uncertain` oder `early_end`, in `render.trim` stehen beide auf `null`. Bestandsszenen mit unsicherem Ende behalten sie.
- [x] Ein Bestandsdatensatz in `render.trim` bleibt bytegleich, ein neuer ist für den bisherigen Parser gültig.
- [x] Alle Ebenen enden mit der Stimme; ein sofortiges Video ist länger als Stimme und Rest.
- [x] Zeitbudget: `V` = 9,5 s und 50 s feste Dauer ergeben 58 s sichtbar und 60 s Frist, mit Startreserve 56 s sichtbar. Das Beispiel oben hat 25,5 s Frist, eine kurze Stimme mit langer Ausblendung (S20) 9 s.
- [x] Ungültige Werte, beide Felder zusammen und Felder an der Sprechanzeige werden abgelehnt.
- [x] Server und Editor liefern für dasselbe Dokument und dieselbe Stimmlänge dieselben Zeiten. Verglichen wird die Fassung für Seiten mit `trim`, denn der Editor zeigt immer den Zuschnitt.

**Wiedergabe**

- [x] Vor dem Übergang ist das Video unsichtbar, stumm und angehalten, danach läuft es von vorn oder ab seinem Zuschnittsbeginn in voller Länge.
- [x] Die Fälle der folgenden Tabelle, jeweils mit Endzeit und `done.reason`.
- [x] Verzögerung und Effekte zählen ab dem Start der Ebene, Effekte enden am tatsächlichen Ausgang; der Ausgang mit der Stimme verdrängt einen noch wartenden Eingang.
- [x] Stopp vor dem Übergang; Replay mit und ohne vorhandene Sprachdatei, auch mit Zuschnitt.
- [x] Der Topfi-Ersatz-Alert hält die Reihenfolge ein.
- [x] Das Dashboard zeigt bei einer Overlay-Seite ohne `after_voice` den Hinweis.

Zeiten ab Empfang. Ohne andere Angabe gibt es keinen Sound, keine Animation und keine Startreserve, und das Video steht am Übergang bereit.

| Nr. | Fall | Übergang | Ende | `done.reason` |
|---|---|---|---|---|
| S1 | Beispiel oben, Stimme wie berechnet | 9,5 s | 21,5 s | `ok` |
| S2 | Beispiel, Stimme endet 1 s früher | 8,5 s | 20,5 s | `ok` |
| S3 | Beispiel, Stimme endet 1,5 s später | 11 s | 23 s | `ok` |
| S4 | Beispiel, Stimme hängt nach dem Beginn | 11,5 s | 23,5 s | `ok` |
| S5 | Beispiel, Stimme lädt nicht (Fehler bei 1,5 s) | 1,5 s | 13,5 s | `ok` |
| S6 | Beispiel, Stimme beginnt nie, kein Ereignis | 3,5 s | 15,5 s | `ok` |
| S7 | Beispiel, spätes Video lädt nie, kein Ereignis | 11,5 s | 23,5 s | `ok` |
| S8 | `V` = 9,5 s, 50 s feste Dauer | 9,5 s | 58 s | `ok` |
| S9 | S8, Stimme hängt nach dem Beginn | 11,5 s | 58 s | `ok` |
| S10 | Künstlich `V` = 57,5 s, spätes Video | entfällt | 57,5 s | `ok` |
| S11 | 5 s Stimme, alle Ebenen enden mit ihr, `N` = 6 s | 5 s | 5 s | `ok` |
| S12 | S11, Stimme hängt nach dem Beginn | 7 s | 7 s | `ok` |
| S13 | S11, Stimme beginnt nie | 2 s | 6 s | `ok` |
| S14 | 5 s Stimme, defektes spätes 10-s-Video neben spätem Text | 5 s | 15 s, Text bis zuletzt | `ok` |
| S15 | 5 s Stimme, spätes 1-s-Video mit 4 s Ausblendung | 5 s | 6 s, Ausblendung ab 5 s | `ok` |
| S16 | Seite nur mit `trim`, auch als Replay: 5 s Stimme, sofortiges 12-s-Video, später Ausschnitt geschätzt 10 s, wirklich 3 s | keiner | 15 s | `ok` |
| S17 | S10, das späte Video lädt nie, kein Ereignis | entfällt | 57,5 s | `ok` |
| S18 | Künstlich `V` = 56,5 s, spätes Video lädt nie, kein Ereignis | 57 s | 58 s | `ok` |
| S19 | Beispiel, spätes Video erst bei 12 s abspielbar | 11,5 s | 23,5 s, Video ab 12 s von vorn | `ok` |
| S20 | 0,5 s Stimme, beginnt nie; feste Dauer 1 s, zwei sofortige Ebenen: eine mit 5 s Ausblendung, eine endet mit der Stimme | 2 s | 7 s, Ausblendung ab 2 s | `ok` |
| S21 | Seite nur mit `trim`: ungenau (4 bis 15 s), 30 s Sound, 5 s Stimme, hängt; spätes 12-s-Video | keiner | 21 s | `ok` |
| S22 | Seite nur mit `trim`: Beispiel (genau), Stimme hängt | keiner | 25,5 s | `timeout` |
| S23 | Seite älter als `trim`: Szene wie S21 | keiner | 25 s | `timeout` |

**Editor**

- [x] Reiter: Tastatur, Rollen, Wechsel bei Ebenenwahl, neuer Alert, keine Ebene, Fehler beim Speichern.
- [x] Alert-Einstellungen stehen nur unter „Alert“. Der Standard wird nicht gespeichert und erzeugt keine Änderung.
- [x] Zeitleiste, Abspielen, Vorspulen und Schleife zeigen dieselbe Reihenfolge. Ein wiederholtes 3-s-Video ohne Zuschnitt steht 5 s nach seinem Start überall bei 2 s.
- [x] Das 1-s-Video mit 4 s Ausblendung beginnt sie auch in Zeitleiste und Vorschau erst am Übergang.
- [x] Zeitleiste: ein Sichtbarkeitsbalken je Ebene, Linie „Sprachende“, Symbol nur an verankerten Seiten, Name und Länge der Beispielstimme. Ohne Stimme und bei „Neutral“ keine Linie und keine Marken, die gespeicherten Felder bleiben.
- [x] Marken: Umschalten per Klick, Enter und Leertaste, Rückgängig und Wiederholen in je einem Schritt, Panel und Zeitleiste zeigen denselben Wert, `aria-label` in allen sechs Fällen.
- [x] Bei 360 px liegen Balken, Marken, Linie und Abspielkopf auf derselben Achse, und eine gemessene Zugstrecke ergibt die passende Zeit.
- [x] Eine Änderung während der Wiedergabe startet den Sound nicht neu, Videos stehen danach passend zum Abspielkopf.
- [x] Keine Beispielstimme, wenn beim Vorschauereignis nichts gesprochen würde.
- [x] Die widersprüchliche Kombination ist in Panel und Zeitleiste gesperrt.
- [x] Ziehen von Verzögerung und Dauer geht unverändert, auch direkt neben einer Marke und bei deckungsgleichen Balken; Ziehen an einer Marke ändert nichts, auch wenn es auf ihr endet. Umschalten während eines Zugs ist wirkungslos. Zeilenhöhe, Reiter und gewählte Ebene bleiben beim Umschalten gleich.
- [x] 1519 × 739 px und 360 px Breite: ein Scrollbereich im Panel, kein waagerechtes Scrollen.

## Risiken

| Risiko | Umgang |
|---|---|
| Der Übergang greift in die Wiedergabe aller Alerts ein | nur mit dem Block `after_voice` wirksam, Vergleichstest für Szenen ohne ihn |
| Nach dem Deploy wirkt die Einstellung in OBS nicht | Hinweis über `hello.caps` zum Neuladen der Quelle |
| Die Zeitleiste wirkt, als stünden die Zeiten fest | Spur heißt „Beispielstimme“, kein Versatz, die echte Länge prüft „Test senden“ |
| Eine kurze Lücke zwischen Stimme und Video, wenn das Video noch lädt | Laden während der Stimme, höchstens 2 s Wartezeit |
