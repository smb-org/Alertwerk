# Ablauf im Alert: erst die Stimme, dann das Video

Diese Spec ergänzt [alertwerk-spec.md](alertwerk-spec.md), vor allem die Abschnitte 7.1 (Alert-Dokument), 7.4 und 7.6 (Frist, Overlay), sowie [medienliste-und-geschenke.md](medienliste-und-geschenke.md) (genaue Dauer).

**(Vorschlag)** markiert eine Festlegung dieser Spec, die der Nutzer noch nicht freigegeben hat. Alles andere ist freigegeben oder beschreibt den heutigen Stand.

## Ziel und Nicht-Ziele

Ein Sub-Alert spricht zuerst den Ansagetext und die Sub-Nachricht. Erst danach startet das Video mit Ton. Wie lange die Stimme braucht, steht vorher nicht fest, feste Verzögerungen reichen deshalb nicht.

Nicht-Ziele:

- mehrere Texte je Ereignis im Alert (dafür gibt es den eigenen Text der Regel)
- frei verschiebbare Startzeiten
- Umbau der Regel-Oberfläche

## Entscheidungen

| Entscheidung | Verworfen | Grund |
|---|---|---|
| „Start“ und „Ende“ je Ebene | Ein Schalter je Alert nur für Videos | Auch der Text soll mit der Stimme enden können |
| Zwei feste Bezugspunkte | Freie Zeitleiste mit Zeiten | Passt nicht zu einer Stimme mit wechselnder Länge |
| Start beim tatsächlichen Ende der Stimme, mit Obergrenze **(Vorschlag)** | Start nach berechneter Zeit | Lädt die Stimme verzögert, spräche sie sonst ins Video |
| Eine Szene für alle Overlay-Seiten **(Vorschlag)** | Eigene Fassung für alte Seiten | Alte Seiten spielen sie ohne Hänger, nur ohne Reihenfolge |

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

**(Vorschlag)** Zwei optionale Felder an jeder Ebene außer der Sprechanzeige:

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

**(Vorschlag)** `sceneTiming` (`src/shared/compose.ts`) bleibt die einzige Rechenstelle für Server und Editor. Auch der Beginn der Stimme zieht dorthin um. Heute rechnet ihn der Server in `scene-media.ts`, die Vorschau lässt ihn weg, und die Zeitleiste hat eine eigene Formel.

Die neue Rechnung gilt nur, wenn die Szene eine Stimme und mindestens eine sichtbare Ebene mit einem der Felder hat. Sonst bleiben alle Werte wie heute.

| Größe | Bedeutung |
|---|---|
| `V` | berechnetes Ende der Stimme: Beginn plus Länge. Die Stimme beginnt wie heute nach dem festen Sound, spätestens nach 4 s |
| `N` | Länge, die derselbe Alert ohne Stimme hätte |
| `A` | Mindestlänge ab Beginn, siehe unten |
| `R` | Rest nach der Stimme, siehe unten |

**Sichtbare Länge = das Größere aus `A` und `V + R`, höchstens 54 s.**

`R` ist der erste zutreffende Fall:

1. Es gibt späte Ebenen: die Länge dieser Gruppe nach der gewählten Dauer-Einstellung.
2. Alle sichtbaren Ebenen enden mit der Stimme: ihre längste Ausgangsanimation. So bleibt danach keine leere Bühne.
3. Sonst: 2 s Nachlauf wie heute.

`A` hängt davon ab, ob es späte Ebenen gibt:

- Mit späten Ebenen zählt das längste Video, das sofort startet und bis zum Schluss bleibt. Hat der Alert gar kein Video und gilt die genaue Dauer, zählt der feste Sound. Sonst ist `A` null.
- Ohne späte Ebenen ist `A` gleich `N`, im Fall 2 null.

| Dauer-Einstellung | Länge der späten Gruppe |
|---|---|
| „Wie Medium“, genau | Video: Länge des Ausschnitts, höchstens 30 s. Bild, GIF oder nur Text und Formen: „Bilder und GIFs zeigen“ |
| „Wie Medium“, ungenau | wie heute zwischen Mindest- und Höchstdauer, gezählt ab dem späten Start |
| „Feste Dauer“ | die feste Dauer, gezählt ab dem späten Start **(Vorschlag)**. Ab Alert-Beginn gezählt bliebe bei langer Stimme nichts vom Video übrig |

Weitere Regeln, alle **(Vorschlag)**:

- **Medienliste:** Der gewählte Eintrag bestimmt allein die Länge seiner Gruppe. Die andere Gruppe rechnet wie ein Alert ohne Liste.
- **Fester Sound:** Er startet bei 0 und endet spätestens mit dem Bild. Ist er länger als 4 s, läuft er wie heute unter der Stimme weiter, bei kurzer Stimme auch ins Video.
- **Unsicheres Ende:** `early_end` gilt nur für späte Videos und zählt ab ihrem Start. Ein sofort startendes Video mit unsicherem Ende hält die geschätzte Länge.
- **Startreserve:** Vor Beginn wartet das Overlay nur auf Videos, die sofort starten. Ein spätes Video lädt während der Stimme.

### Grenze von 60 s

Die Grenze zählt wie heute ab Empfang und enthält Reserven: 2 s Startreserve, 2 s Reserve am Übergang und 2 s bis zur Frist. Für das Bild bleiben 54 s **(Vorschlag)**, bei der genauen Dauer sind es heute 56 s.

- Bei Überlänge wird das Ende gekürzt, nie der Anfang.
- Bliebe weniger als 1 s, entfallen die späten Ebenen, und der Alert endet mit der Stimme **(Vorschlag)**. Der gesprochene Text ist auf 200 Zeichen begrenzt, der Fall ist also nur eine Absicherung.
- Die Frist ist die sichtbare Länge plus 4 s, mit Startreserve plus 6 s, höchstens 60 s.
- Die Warteschlange bleibt unverändert: Der nächste Alert folgt auf `done` oder nach der Frist des Servers.

## Wiedergabe im Overlay

**(Vorschlag)** Der Übergang richtet sich nach dem tatsächlichen Ende der Stimme. Die berechnete Zeit ist nur die Sicherung.

1. Das Overlay lädt die Stimme schon beim Empfang, damit sie pünktlich beginnt.
2. Endet die Stimme, beginnt der Ausgang der Ebenen mit „Mit der Sprachausgabe“.
3. Die späten Ebenen starten, sobald die Stimme beendet ist und ihre Videos am Startpunkt bereitstehen. Ein Ladefehler zählt als bereit.
4. Auf ein ladendes Video wartet das Overlay höchstens 2 s. Der Übergang kommt spätestens 2 s nach `V`, auch wenn kein Ereignis der Wiedergabe eintrifft.
5. Erst am Übergang steht das Ende fest: Übergang plus `R`, aber nicht vor `A`. Das Video behält so seine volle Länge, wenn die Stimme kürzer oder länger läuft als berechnet.

| Fall | Verhalten |
|---|---|
| Stimme lädt nicht oder Autoplay ist blockiert | wie ohne Stimme: späte Ebenen starten sofort, die übrigen bleiben. Ende ist das Größere aus `N` und Start plus `R` der späten Gruppe |
| Stimme bricht mittendrin mit einem Fehler ab | zählt als Ende der Stimme |
| Stimme hängt oder läuft mehr als 2 s zu lang | mit späten Ebenen wird sie am spätesten Übergang gestoppt, sonst spricht sie wie heute aus |
| Spätes Video lädt nicht | Übergang wie beschrieben, der Rest des Alerts läuft für die geplante Länge |
| Stopp oder Frist | beendet alles wie heute, auch vor dem Übergang |

Als „nicht geladen“ gilt eine Stimme, die nie zu hören war. Das Overlay muss dafür Fehler, abgelehntes Abspielen und Ende unterscheiden. Heute behandelt es alle drei gleich.

### Animationen und Effekte

- **Eingang:** Die Verzögerung zählt ab dem Start der Ebene, bei späten Ebenen also ab dem Übergang. Ein Video läuft wie heute schon während der Verzögerung.
- **Ausgang mit der Stimme:** Verzögerung und Dauer beginnen, wenn die Stimme endet. Danach ist die Ebene weg, ein Video angehalten. Ausgang und Eingang der nächsten Ebenen überlappen sich also, das wirkt wie ein Überblenden.
- **Ausgang am Schluss:** Das gemeinsame Ausblendfenster bleibt. Ebenen, die mit der Stimme enden, zählen darin nicht mit.
- **Ebeneneffekte** spät startender Ebenen zählen ab deren Start.

### Szene, Replay und offene Overlay-Seiten

**(Vorschlag)** Die Szene bekommt die beiden Felder an ihren Ebenen und einen Block mit den Zeiten:

```ts
after_voice?: {
  voice_end_ms: number;   // V
  wait_ms: number;        // 2000
  min_visible_ms: number; // A
  rest_ms: number;        // R
};
```

- `visible_ms` ist die berechnete Länge, `visual_ms` ist hier `N`. Ohne Stimme fehlen Block und Ebenenfelder, die Szene gleicht dann der heutigen.
- `render.trim` überschreibt Zeitwerte der gespeicherten Szene. Es bekommt deshalb denselben Block mit den Werten für die zugeschnittene Fassung. Fehlt er in einem alten Datensatz, gilt der Alert als ohne Reihenfolge.
- Ein Replay spielt Reihenfolge und Zeiten der gespeicherten Szene. Fehlt die Sprachdatei inzwischen, gilt der Fall „Stimme lädt nicht“.
- Eine alte offene Overlay-Seite ignoriert die Felder. Das Video startet dann mit der Stimme, und die Bühne bleibt bis zum berechneten Ende stehen. Es hängt nichts.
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
- „Die Stimme spricht über den Ton des Videos.“ erscheint nur noch, wenn das hörbare Video sofort startet.

Verhalten der Reiter, alle Punkte **(Vorschlag)**:

- Ein vorhandener Alert öffnet mit „Ebene“, ein neuer mit „Alert“, wie heute der Aufklappblock.
- Wer eine Ebene in Liste, Leinwand oder Zeitleiste anwählt, landet auf „Ebene“, auch wenn sie schon gewählt war. Der Tastaturfokus bleibt, wo er ist. Rückgängig und Wiederholen wechseln den Reiter nicht.
- Ohne gewählte Ebene steht unter „Ebene“: „Keine Ebene gewählt. Links eine Ebene auswählen oder hinzufügen.“
- Betrifft ein Fehler beim Speichern eine Ebene, öffnet „Ebene“ mit ihr, sonst „Alert“.
- Der gewählte Reiter ist reiner Editor-Zustand und macht den Alert nicht „geändert“.

Tastatur, Screenreader und Platz:

- Umgesetzt als `tablist`, `tab` und `tabpanel` mit `useTabStrip`. Pfeiltasten, Pos1 und Ende wechseln, Tab führt in den Inhalt. Der Bereich „Ebene“ trägt den Namen der Ebene als Beschriftung.
- Die Reiter nehmen den Platz der heutigen Überschrift ein und stehen außerhalb des Scrollbereichs. Es bleibt bei genau einem Scrollbereich im Panel, nichts klebt. Jeder Reiter behält seine Scrollposition.
- Bei 1519 × 739 px sollen Reiter und „Ablauf“ ohne Scrollen zu sehen sein, das ist am gebauten Stand zu prüfen. Die Breiten 300 px (Panel) und 360 px (Handy) funktionieren ohne waagerechtes Scrollen.

### Einstellungen „Start“ und „Ende“

**(Vorschlag)**

- Zwei Auswahlfelder nebeneinander in der Gruppe „Ablauf“ direkt über „Animation“. Die Sprechanzeige hat die Gruppe nicht.
- Ist ein Feld auf die Stimme eingestellt, ist die passende Option im anderen gesperrt. So entsteht die unsinnige Kombination nicht, und nichts stellt sich von selbst um.
- Beide Felder bleiben bei ausgeschalteter Sprachausgabe bedienbar. In einer reservierten Zeile steht dann: „Die Sprachausgabe ist aus, die Einstellung wirkt erst mit ihr.“ Die Zeile ist den Feldern als Beschreibung zugeordnet.
- Bei „Feste Dauer“ und späten Ebenen steht an der Dauer: „Zählt ab dem Ende der Sprachausgabe.“

### Zeitleiste und Vorschau

- Im Editor hat die Stimme eine Beispiellänge von 5 s **(Vorschlag)**. Eine Schätzung aus dem Text wäre bei der Sub-Nachricht genauso geraten. Der Rückfallwert 1,2 s entfällt.
- Die Spur heißt „Sprachausgabe (Beispiel)“ und endet mit der Stimme, statt wie heute bis zum Schluss zu reichen. Die Balken der Ebenen liegen dort, wo sie wirklich laufen. Ziehen ändert weiter nur Verzögerung und Dauer der Animation.
- Damit zeigt die Zeitleiste auch bei bestehenden Alerts mit Stimme eine andere, richtigere Länge. Im Stream ändert sich dort nichts.
- **Abspielen:** Die Vorschau folgt den berechneten Zeiten. Die Stimme selbst ist wie heute nicht zu hören. Späte Videos stehen bis zum Übergang still und unsichtbar, die Sprechanzeige erscheint nur während der Stimme.
- **Vorspulen:** Der Abspielkopf zeigt den Zustand an dieser Stelle. Ein spätes Video steht auf der Zeit seit seinem Start.
- **Schleife:** Jeder Durchlauf beginnt mit dem Anfangszustand, späte Videos wieder am Startpunkt.
- **Bearbeiten (Vorschlag):** Steht der Kopf bei 0 und läuft nichts, zeigt die Leinwand alle Ebenen. An anderen Stellen behält eine gewählte, gerade unsichtbare Ebene ihren Umriss.
- Kacheln, Szenen- und Regel-Vorschau bleiben Standbilder ohne Beispielstimme und zeigen alle Ebenen.
- Die echte Länge prüft „Test senden“.

## Teststrategie

Die Rechnung wird als freie Funktion geprüft, die Wiedergabe mit steuerbarer Uhr und Medienattrappen, der ganze Ablauf in wenigen E2E-Fällen.

**Rechnung und Validierung**

- [ ] Ein Dokument ohne neue Felder ergibt dieselbe Szene und Frist wie zuvor, mit und ohne Stimme.
- [ ] Mit neuen Feldern, aber ohne Stimme, gleicht die Szene der eines Dokuments ohne sie.
- [ ] Das Beispiel oben ergibt 21,5 s. Mit 2 s und 15 s Stimme verschiebt sich nur der Start des Videos.
- [ ] Alle Dauer-Einstellungen, Bild und Video aus der Medienliste, Zuschnitt, Wiederholung, unsicheres Ende sowie Sound unter und über 4 s.
- [ ] Alle Ebenen enden mit der Stimme; ein sofortiges Video ist länger als Stimme und Rest.
- [ ] Die Grenze von 54 s, weniger als 1 s Rest und eine Frist von höchstens 60 s mit und ohne Startreserve.
- [ ] Ungültige Werte, beide Felder zusammen und Felder an der Sprechanzeige werden abgelehnt.
- [ ] Server und Editor liefern für dasselbe Dokument und dieselbe Stimmlänge dieselben Zeiten.

**Wiedergabe**

- [ ] Vor dem Übergang ist das Video unsichtbar, stumm und angehalten, danach läuft es von vorn oder ab seinem Zuschnittsbeginn in voller Länge.
- [ ] Stimme kürzer, bis 2 s länger und mehr als 2 s länger als berechnet.
- [ ] Ladefehler, blockiertes Abspielen, Abbruch mittendrin und ausbleibende Ereignisse der Stimme: Der Alert endet immer mit `done`.
- [ ] Spätes Video lädt verzögert oder gar nicht.
- [ ] Verzögerung und Effekte zählen ab dem Start der Ebene; der Ausgang mit der Stimme verdrängt einen noch wartenden Eingang.
- [ ] Stopp vor dem Übergang; Replay mit und ohne vorhandene Sprachdatei, auch mit Zuschnitt.
- [ ] Der Topfi-Ersatz-Alert hält die Reihenfolge ein.
- [ ] Eine Overlay-Seite ohne `after_voice` spielt den Alert zu Ende, das Dashboard zeigt den Hinweis.

**Editor**

- [ ] Reiter: Tastatur, Rollen, Wechsel bei Ebenenwahl, neuer Alert, keine Ebene, Fehler beim Speichern.
- [ ] Alert-Einstellungen stehen nur unter „Alert“. Der Standard wird nicht gespeichert und erzeugt keine Änderung.
- [ ] Zeitleiste, Abspielen, Vorspulen und Schleife zeigen dieselbe Reihenfolge.
- [ ] 1519 × 739 px und 360 px Breite: ein Scrollbereich im Panel, kein waagerechtes Scrollen.

## Risiken

| Risiko | Umgang |
|---|---|
| Der Übergang greift in die Wiedergabe aller Alerts ein | nur mit dem Block `after_voice` wirksam, Vergleichstest für Szenen ohne ihn |
| Nach dem Deploy wirkt die Einstellung in OBS nicht | Hinweis über `hello.caps` zum Neuladen der Quelle |
| Eine kurze Lücke zwischen Stimme und Video, wenn das Video noch lädt | Laden während der Stimme, höchstens 2 s Wartezeit |

## Offene Fragen

- **Reichen 200 Zeichen für die Stimme?** Ansagetext und Sub-Nachricht teilen sich heute diese Grenze (`src/voice.ts`). Eine lange Nachricht wird am Ende abgeschnitten. Vorschlag: vorerst so lassen und bei Bedarf getrennt anheben. Die Reihenfolge funktioniert mit jeder Länge.
