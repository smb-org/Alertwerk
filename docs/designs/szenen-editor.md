# Szenen-Editor: in der Szene arbeiten

Entwurf. Baut auf [szenen.md](szenen.md) und [widgets-und-hot-words.md](widgets-und-hot-words.md) auf und löst die unter „Was abgelöst wird“ genannten Abschnitte ab. Weicht der Entwurf vom Code ab, gilt bis zur Umsetzung der Code.

Kennzeichen: **(E)** vom Nutzer entschieden. **(V)** Vorschlag, noch änderbar. **(U)** nicht am Code geprüft. Belege als `Datei:Zeile`.

**Verbindlich sind Ablauf und Aufbau (E):** Liste links, Szenenbild in der Mitte, Einstellungen rechts. Aussehen, Dichte und Wortlaut legt die abgenommene Vorlage fest, siehe „Gestaltung“. Ihr Code ist Wegwerfware; gebaut wird mit den Bausteinen aus [DESIGN.md](../../DESIGN.md).

## Ziel und Warum

Wer eine Szene baut, bleibt in der Szene: Dort holt man dazu, was es schon gibt, legt Neues an, schaltet es an oder aus, platziert es und nimmt es wieder heraus. Widgets und Alerts verhalten sich dabei gleich **(E)**.

Heute geht das nur halb. Ein Widget legt man unter „Widgets“ an, und es liegt von selbst in der ersten Szene (`src/channel/widgets/store.ts:89`). Jeder Alert steht in jeder Szene in der Liste und lässt sich nur an- und ausschalten: Der Server kennt für einen Alert kein „liegt nicht hier“ (`src/channel/overlays/save-content.ts:157-174`, nur `on` und Platz), und in der ersten Szene ist ein Alert an, solange keine Zeile ihn ausschaltet (`src/channel/overlays/alert-places.ts:132-141`). Mit 100 möglichen Alerts wird die Liste einer kleinen Szene lang, obwohl dort drei spielen.

## Nicht-Ziele

- Kein Alert-Editor in der Szene. Ebenen, Medien und Ton eines Alerts bleiben im Alert-Editor.
- Keine Kopien von Alerts je Szene. Ein Alert bleibt ein Datensatz mit Platz und Schalter je Szene **(E)**.
- „Widgets“ und „Alerts“ bleiben als Bibliotheken **(E)**; „Regeln“ bleibt unverändert.
- Keine Ebenen-Reihenfolge in der Szene, kein Gruppieren, keine Vorlagen-Verwaltung.
- Kein Übergang für andere Kanäle. Der Nutzer testet allein; nur seine Daten müssen heil bleiben.

## Betrachtete Wege

| Weg | Was | Urteil |
|---|---|---|
| A | Bühne groß, Liste und Einstellungen in einer Spalte rechts | Bühne am größten (im Prototyp rund 944 × 531 bei 1519 × 739), aber Liste und Einstellungen teilen sich eine Spalte: Wer etwas wählt, verliert die Liste oder scrollt. |
| **B** | Liste links, Bühne in der Mitte, Einstellungen rechts, Leiste unten | **Gewählt (E).** Liste und Einstellungen stehen gleichzeitig, das Gewählte ist an drei Stellen dasselbe. Die Bühne ist kleiner (im Prototyp rund 799 × 450); dagegen stehen die einklappbaren Spalten. Derselbe Aufbau wie im Alert-Editor. |
| Nachbessern | Heutige Seiten behalten, „Hinzufügen“ für Alerts ergänzen | Kleinster Umbau, löst aber den Kern nicht: Neues entsteht weiter woanders, Inhalt und Platz bleiben auf zwei Seiten. Als erster Lieferschritt trotzdem sinnvoll, siehe „Reihenfolge“. |

## Verhalten

### Aufbau

- **Links „In dieser Szene“:** nur, was hier liegt, in Gruppen Widgets, Alerts, Topfi. Je Zeile: Auge, Name, Zustand, „Entfernen“.
- **Mitte:** die Bühne. **Ausgeschaltetes fehlt dort, auch wenn seine Zeile gewählt ist (E).** Nur sein Umriss erscheint, und nur in drei Fällen: beim Überfahren der Zeile, bei Tastaturfokus auf der Zeile, und solange der Fokus in einem seiner Platz- oder Größenfelder steht. Heute erscheint es blass, sobald es markiert ist ([szenen.md](szenen.md), „Oberfläche“); das entfällt.
- **Rechts:** Einstellungen des Gewählten. Ohne Auswahl die der Szene: Name, Format und Größe, Adresse. Eine Szene öffnet ohne Auswahl.
- **Kopf:** „Gespeicherten Stand zeigen“ und „Testen“. „Speichern“ und „Verwerfen“ bleiben im Kopf der Seite.
- **„Testen“ (E):** öffnet das Fenster „Alert testen“, so breit wie die rechte Spalte und über ihr, sodass vom Szenenbild nichts verdeckt ist. Darin die Alerts, die mit dem Entwurf in dieser Szene liegen, der Haken „Auch in OBS abspielen“ (anfangs aus) und ein Satz, der sagt, was geschieht. Einzelheiten unter „Testen“.
- **Beide Seitenspalten lassen sich einklappen (E).** Der Zustand wird je Browser gemerkt und ändert keine Daten. Die Bühne wächst, bis die Höhe begrenzt.

### Gestaltung (E)

Abgenommen an Bildern für 1519 × 739 und 390 px:

- **„Hinzufügen“ sitzt am Kopf der Liste „In dieser Szene“**, dort, wo das Hinzugefügte landet. Ist die Liste eingeklappt, rückt der Knopf neben ihren Schalter über das Szenenbild. In einer leeren Szene ist er die Hauptaktion; einen zweiten Knopf gibt es nicht.
- **Das Fenster „Hinzufügen“ ist immer 660 × 480 px groß**, bis 899 px so breit wie der Bildschirm. In einem niedrigeren Fenster ist es so hoch wie die sichtbare Höhe. Titel, Suche und Spaltenköpfe stehen fest, die Einträge rollen je Spalte. Links „Vorhandenes dazuholen“ mit dem Filter Alle, Widgets, Alerts; rechts „Neu anlegen“. Schmal zeigt ein Umschalter eine der beiden Spalten.
- **Jede Zeile der Liste trägt ein ✕**, immer sichtbar. Entferntes bleibt durchgestrichen stehen; an der Stelle des ✕ steht „Zurückholen“.
- **Rechts stehen die Einstellungen jeder Widget-Art**, also alles, was ihre Seite unter „Widgets“ einstellt. Oft Gebrauchtes ist offen, der Rest eingeklappt und nennt in seiner Zeile den Stand. Bilder wählt man aus einer Liste mit Vorschau.
- Unter dem Szenenbild stehen der Hintergrund und „Nur Gewähltes“. Rechts ohne Auswahl: Name, Format und Größe, Adresse der Szene.
- **Vorschau der Einträge (V):** Das Szenenbild zeichnet von „Text und Bild“ den rechts gewählten Eintrag. Eine eigene Vorschau rechts steht nur, wenn das Szenenbild das Widget nicht zeigt (aus) oder nicht daneben steht (eine Spalte).
- **Name von „Text und Bild“ (V):** steht in der eingeklappten Gruppe „Name, Format, Zeitplan“; direkt nach dem Anlegen ist sie offen.
- Der Name der Szene im Kopf ist eine Überschrift, kein Menü zum Wechseln.

### Begriffe (V)

| Wort | Bedeutung |
|---|---|
| Hinzufügen | in diese Szene legen |
| Entfernen | aus dieser Szene nehmen; das Element bleibt in der Bibliothek |
| Löschen | endgültig, nur in den Bibliotheken |
| an, aus | das Auge. Widget: hier eingeblendet. Alert: „spielt hier“, wenn er ausgelöst wird |
| spielt nirgends | ein Alert, der in keiner Szene **an** ist, gleich ob er irgendwo liegt |

„Herausnehmen“, „eingeblendet“ und „läuft hier“ entfallen in der Szene.

### Hinzufügen

Ein Knopf öffnet ein Fenster mit Suchfeld und zwei deutlich getrennten Teilen (Größe und Lage unter „Gestaltung“):

- **Vorhandenes dazuholen:** alles, was nicht in dieser Szene liegt, mit dem Hinweis, wo es sonst liegt. Es kommt als Referenz dazu **(E)**: Inhalt gilt überall, Platz und Auge je Szene. Das ist eine Änderung im Entwurf.
- **Neu anlegen** ist eine eigene, sofort abgeschlossene Aktion: Das Neue wird gleich gespeichert, steht in der Bibliothek, liegt in keiner Szene und kommt in den Entwurf der offenen Szene. **In der Szene gilt es erst mit „Speichern“.** Nach „Verwerfen“ bleibt es in der Bibliothek; die Oberfläche sagt das beim Anlegen und beim Verwerfen und nennt den Weg dorthin.
- Zur Wahl stehen die Widget-Arten und „Alert“. Eine Art, die es nur einmal gibt (Hot Words, `max: 1` in `src/shared/widgets.ts:92`), holt das vorhandene Widget dazu, statt ein zweites anzubieten.
- **Topfi** liegt immer in genau einer Szene. Liegt er woanders, steht er unter „Vorhandenes“; hinzufügen heißt verlegen, im Entwurf. Topfi hat kein „Entfernen“.
- **Neuer Alert:** Name, Vorlage und „Ausgelöst durch“. „Noch nichts“ ist vorausgewählt. Angeboten werden die Auslöser aus `SCENE_RULE_TYPES`; Chat-Befehle bleiben bei „Regeln“, weil sie einen Chat-Platz brauchen. „Banner“ und „Karte“ sind vollständige Vorlagen ohne Medien, Stimme oder KI. Beide haben einen eigenen `frame`, damit sie in der Szene mit ihrer vorgesehenen Größe und ihrem Platz liegen. Mit Auslöser zeigt die Hilfe, dass die Regel erst mit „Speichern“ entsteht und bis dahin der bisherige Alert spielt. „Verschenkte Subs“ werden nach derselben Reihenfolge wie bei der Regelauswertung vor Sub-Regeln geprüft, die Geschenke einschließen; wenn es solche Regeln gibt, nennt die Hilfe das. Alles Weitere gestaltest du über „Im Alert-Editor bearbeiten“.
- **„Hier als Kopie“ (V)** macht aus einem Widget, das auch woanders liegt, ein eigenes für diese Szene: Die Kopie wird sofort unter „Widgets“ angelegt. Im Entwurf ersetzt sie das Original in dieser Szene und übernimmt dessen Platz, Auge und geänderten Inhalt. Erst mit „Speichern“ gilt der Wechsel in der Szene. Nach „Verwerfen“ bleibt das Original hier; die Kopie bleibt unter „Widgets“. Nur Widgets, nicht Hot Words oder Alerts. „Als Kopie“ legt eine eigene Kopie an, ohne das Original aus der Szene zu nehmen.
- Hinzugefügtes liegt am Standardplatz (`DEFAULT_WIDGET_PLACE`, `src/shared/widgets.ts:18`; ein Alert an seinem Platz aus `frame`) und ist an. Ein Widget, das nichts zu zeigen hat oder keinen Chat-Platz hat, bleibt wie heute aus und nennt den Grund.
- **Selbst einschalten (V):** Solange niemand das Auge eines eben hinzugefügten Widgets angefasst hat, ist es „an, sobald es geht“: Fällt der Grund weg (der erste Eintrag, die Adresse), zeigt die Zeile es als an. Entschieden wird beim Speichern auf dem Server; geht es dann doch nicht, bleibt es aus, alles andere wird gespeichert, und die Oberfläche meldet den Grund. Ein gespeichert ausgeschaltetes Widget schaltet sich nie von selbst ein.

### Testen (E)

- **Ohne Haken** spielt der gewählte Alert nur im Szenenbild, an seinem Platz und in seiner Größe aus dem Entwurf, also auch ungespeichert, einmal und mit Ton und Stimme wie im Alert-Editor. OBS bekommt nichts, und es gibt keine Live-Rückfrage. Gespielt wird der gespeicherte Alert; ungespeichert sein kann nur, was die Szene hält (Platz, Auge, hinzugefügt).
- **Mit Haken** spielt er zusätzlich in OBS, über den vorhandenen Testweg und mit der Live-Rückfrage wie im Alert-Editor. Dort gilt der gespeicherte Stand, und er spielt in **allen** Szenen, in denen er beim Senden an ist; der Satz nennt die, in denen er zurzeit an ist, und sagt, wenn die Szene Ungespeichertes hat. An die genannten Szenen gebunden ist der Test nicht, wie im Alert-Editor. Ist er gespeichert nirgends an, sagt der Satz das, und er spielt nur im Szenenbild.
- Das Abspielen ist dasselbe wie im Alert-Editor (`src/dashboard/editor/playback.ts`, `preview-voice.ts`, `ScenePreview.tsx`, die Uhr aus `Timeline.tsx`), nicht nachgebaut.
- **Während des Abspielens** heißt der Knopf „Anhalten“ und zeigt den Fortschritt. Im Bild sind die anderen Alerts und Topfi ausgeblendet, Widgets bleiben. Ein ausgeschalteter Alert spielt im Bild, wo er spielen würde. Die Bühne nimmt währenddessen kein Ziehen an; wer den spielenden Alert über die Zahlenfelder verschiebt, entfernt oder die Größe der Szene ändert, hält an.
- **„Anhalten“ hält nur das Szenenbild an.** Einen Test in OBS kann das Dashboard nicht stoppen (das `stop` in `src/channel/stage.ts:227` geht vom Server an eine verspätete Seite, eine Route dafür gibt es nicht); der Satz sagt das.
- Szenenwechsel, Verlassen, „Gespeicherten Stand zeigen“ und das Schließen des Fensters halten an, ohne Frage.
- **Ton:** Der Start geschieht im Klick, damit der Browser den Ton zulässt. Lehnt er trotzdem ab, für Video, Sound oder Stimme, läuft das Bild, und ein Hinweis bietet „Noch einmal“; das spielt nur im Szenenbild, nie ein zweites Mal in OBS.
- **Stimme:** geholt nur im Klick, nie von selbst, je Abspielen höchstens Ansage und Nachricht. Schon erzeugte Texte kosten nichts; neue zählen gegen die vorhandene Grenze je Kanal und Minute (`src/channel/voice-preview.ts:7-12`), die sich Szene und Alert-Editor teilen. Ist sie erreicht, spielt der Alert ohne Stimme und sagt es.

### Entwurf

Alles, was die Szene betrifft, gilt erst mit „Speichern“, und zwar mit einer Anfrage: Hinzufügen, Entfernen, Auge, Platz, Größe der Szene, Topfi verlegen und **geänderter Inhalt vorhandener Widgets**. Sofort gelten: Neuanlage (siehe oben), Szene anlegen, umbenennen, neue Adresse, löschen, Hintergrund.

- Jede Zeile sagt, was sich mit dem Speichern ändert (kommt dazu, wird entfernt, wird ein- oder ausgeschaltet, neuer Platz, Inhalt geändert, Topfi zieht hierher).
- Entferntes bleibt bis zum Speichern sichtbar stehen und lässt sich an Ort und Stelle zurückholen. Nichts springt.
- **Hier als Kopie (Ausnahme zu „Entfernen behält“):** Beim Ersetzen des Originals ruhen dessen geänderter Platz und Auge wie beim normalen Entfernen und kommen beim Zurückholen wieder. Der geänderte Inhalt ist in die Kopie übernommen und bleibt beim Original auch nach dem Zurückholen nicht stehen.
- **Entfernen behält:** Was an einem Element ungespeichert geändert war, ist nach dem Zurückholen oder erneuten Hinzufügen wieder da, bis gespeichert, verworfen oder die Szene verlassen wird. Das gilt auch, wenn ein anderer Tab das Element inzwischen entfernt hat; nur ein gelöschter Datensatz nimmt seine Eingaben mit. Für Alerts und Widgets gleich. Gespeichert wird von einem entfernten Element nur das Entfernen.
- **Neuer Alert mit Auslöser:** Die Regel, der Platz und das Auge werden beim Speichern der Szene in derselben Transaktion geschrieben. Ein Auftrag nimmt höchstens 10 neue Regeln an; auch ruhende Regeln zählen. Sind im Entwurf 10 ausstehend, ist die Auslöserwahl für weitere Alerts gesperrt. Alerts ohne Auslöser lassen sich weiter anlegen; nach dem Speichern kann der nächste Auslöser gewählt werden. Die Regel entsteht nur, wenn der Alert danach in dieser Szene liegt und an ist. Ist sie aus oder entfernt, ruht die Regel: Sie wird nicht gesendet und zählt nicht als ungespeichert. „Zurückholen“ bekommt keine eigene Sperre; nimmt ein zurückgeholter Stand dem Alert den letzten eingeschalteten Platz, bleibt die Regel bestehen und die dauerhafte Warnung sagt, dass der Alert nirgends spielt.
- **Inhalt** eines Widgets heißt: Name, Einstellungen und bei einer fremden Seite eine neue Adresse. Er steht rechts getrennt von dem, was nur hier gilt (Auge, Platz), und sagt, wo er noch gilt; daneben steht „Hier als Kopie“. **(E)** Geänderter Inhalt eines Widgets, das im selben Entwurf entfernt ist, wird nicht gespeichert; die Oberfläche sagt das. Beim Ersetzen mit „Hier als Kopie“ wandert er in die Kopie.
- **Adresse einer fremden Seite:** Das Feld ist immer leer und nennt nur den Host der gespeicherten. Eine getippte Adresse steht bis zum Speichern nur in diesem Feld: in keiner Zeile, keiner Meldung, keinem Namen für Vorleser, keinem Speicher des Browsers und nicht im Verlauf.
- Szenenwechsel oder Verlassen mit Ungespeichertem fragt: Abbrechen, Verwerfen, Speichern. Danach geschieht genau das, was angeklickt war, etwa öffnet sich der gewählte Alert.

### Spielt nirgends

Gezählt werden **eingeschaltete** Plätze, nicht liegende.

- **Beim Ändern:** Wer den letzten eingeschalteten Platz eines Alerts ausschaltet oder entfernt, liest es an der Zeile. Wer eine Szene löscht, liest in der Rückfrage, welche Alerts danach nirgends spielen.
- **Dauerhaft:** unter „Alerts“ in Galerie und Editor mit direktem Weg in eine Szene, an jeder Regel, die einen solchen Alert auslöst, und im Pult. Die Regel warnt schon heute und zählt dabei eingeschaltete Szenen (`src/dashboard/rules/OutcomesSection.tsx:180`, `:236`), ebenso die Rückfrage beim Löschen einer Szene (`src/dashboard/scenes/use-delete-scene.ts:32-38`); neu sind Galerie, Alert-Editor und Pult. Der Text unterscheidet „liegt in keiner Szene“ und „überall aus“.
- **Keine Bestätigung durch den Server.** Zwei Tabs können je einen von zwei Plätzen ausschalten, ohne dass einer die Warnung sah. Eine Bestätigung im Auftrag wäre beim Schreiben schon wieder veraltet und müsste jede Route treffen, die einen Platz ändert (Szene speichern, Szene löschen, Zurückholen, Import). Der Zustand ist ungefährlich und umkehrbar: Nichts Falsches geht auf Sendung, das Ereignis steht mit `no_scene` unter „Ereignisse“. Die dauerhafte Warnung zeigt ihn an drei Orten.
- Der Test eines solchen Alerts in OBS ist schon heute abgelehnt (`alert_not_in_scene`, `src/channel/alert-test.ts:44`); die Meldung bekommt den Weg in eine Szene. Im Szenenbild spielt er trotzdem, siehe „Testen“.

### Bibliotheken und Pult

- **„Widgets“:** Liste, Inhalt, Löschen. Ein neues Widget liegt in keiner Szene **(E)** und sagt das. Je Widget, wo es liegt und ob es dort an ist, und „Zu Szene hinzufügen“; das führt in die Szene und legt es dort in den Entwurf.
- **„Alerts“:** Ein dort angelegter Alert liegt in keiner Szene **(V)**, mit der Warnung oben.
- **Pult (V):** schaltet Widgets je Szene sofort, Alerts nicht. Neu nur die Warnung.

### Grenzfälle

- **Alert spielt nirgends, Regel greift:** Das Ereignis verfällt sofort mit `no_scene` (`src/channel/delivery.ts:65`). Kein neuer Code.
- **Alert wird entfernt, während Ereignisse warten:** Entschieden wird, wenn das Ereignis an der Reihe ist (`src/channel/stage.ts:96`); es spielt in den übrigen Szenen oder verfällt. Ein Alert, der schon spielt, spielt zu Ende.
- **Widget wird entfernt, während es eingeblendet ist:** Es wird dort ausgeblendet, wie heute.
- **Topfi verlegen, während er spricht:** Das ganze Speichern wird abgelehnt (`topfi_busy`), der Entwurf bleibt.
- **Grenzen** (100 Alerts, 20 Widgets, 20 Plätze je Widget, Art schon vergeben, Name vergeben): Das Fenster prüft gegen den geladenen Stand und sperrt den Eintrag mit Grund; der Server prüft erneut.
- **Leere Szene:** Die Liste zeigt einen Satz und „Hinzufügen“.

## Verträge

### Datenmodell

**Eine Zeile in `overlay_alert` heißt: Der Alert liegt in dieser Szene. Das gilt für jede Szene, auch für `main`.** `on` ist das Auge. Ohne Zeile liegt er nicht dort und spielt dort nicht.

- Heute gilt für `main` das Gegenteil: ohne Zeile an, eine Zeile nur zum Ausschalten (`src/channel/overlays/place-alerts.ts:8-12`, `alert-places.ts:132-141`, `:144-157`). Diese Sonderregel entfällt an allen Lesestellen.
- Der Platz in `main` bleibt `frame` im Alert-Dokument; `x`, `y`, `sw` der `main`-Zeile bleiben leer. Die Tabelle ändert sich nicht (`src/channel/schema.ts:412-420`).
- In einer weiteren Szene schreibt neuer Code immer einen eigenen Platz in die Zeile (beim Hinzufügen den aus `frame`). Zeilen ohne Platz gibt es dort nur noch als Altbestand.
- Ein Ereignis, dessen Alert sich nicht mehr bestimmen lässt, spielt weiter nur in `main` (`alert-places.ts:175-183`).
- `widget_place`, `widget_live`, `widget_live_overlay` bleiben. `createWidget` legt keinen Platz mehr an.
- Ein neuer Alert bekommt keine Zeile. Ein Duplikat (`copy_of`) übernimmt die Zeilen des Originals wie heute (`src/channel/admin.ts:958-965`).
- **Seed:** Ein frischer Kanal legt die `main`-Zeilen (`on = 1`) seiner drei Starter-Alerts in der Transaktion an, die sie anlegt (`src/channel.ts:497-503`). Sonst spielte in einem neuen Kanal nichts.

### Migration 22, verlustfrei

Ein Schritt, reines SQL, einmal je Kanal: **Jeder vorhandene Alert ohne `main`-Zeile bekommt eine mit `on = 1`.** Keine Zeile wird gelöscht oder geändert, auch keine mit `on = 0` und keine ruhende einer gelöschten Szene oder eines gelöschten Alerts.

Danach gilt: Wo ein Alert an war, liegt er und ist an. Wo er eine Zeile mit `on = 0` hatte (ausgeschaltet in `main`, oder in einer weiteren Szene einmal platziert oder geschaltet), liegt er als „aus“ in der Liste, behält seinen Platz und lässt sich entfernen. In weiteren Szenen, in denen er nie eine Zeile hatte, liegt er nicht. Widgets und Topfi bleiben unberührt.

**Dieselbe Regel gilt überall, wo ein Stand von vor 22 gelesen wird** (Verlauf, Export Version 1): Fehlt die `main`-Zeile, heißt das „liegt in `main`, an“; alles andere bleibt, wie es dasteht.

**Kein Rückfall.** Älterer Code startet auf Schema 22 nicht (`SCHEMA_TOLERATED_VERSION = 21`, `src/channel/schema.ts:4`, `src/channel.ts:532`). Ein Stand, der 22 bloß duldet, wird bewusst nicht angeboten: Er läse „keine `main`-Zeile“ wieder als „an“ und spielte entfernte Alerts in der ersten Szene. Bei einem Fehler hilft nur eine Korrektur in einer neuen Version. Der Export vor dem Release sichert die Konfiguration, er macht einen migrierten Kanal nicht wieder für älteren Code lesbar.

### API

- **`GET /alerts`:** `places` nennt je Alert nur Szenen, in denen er liegt, auch `main`, je mit `on`. Leer heißt: liegt nirgends (heute steht `main` immer darin, `alert-places.ts:89-103`).
- **`POST /alerts`:** legt in keine Szene. `copy_of` wie heute.
- **`POST /widgets`:** legt in keine Szene. Für eine Kopie nimmt es `copy_of` als `record_id` des Originals sowie `expected_content_print` und `expected_address_revision` als die erwarteten Stände von Inhalt und Adresse. Die Kopie übernimmt Art, Einstellungen und bei einer fremden Seite die Adresse; die Oberfläche kennt davon nur den Host (`address_host`, `src/shared/widgets.ts:82`). Ist der erwartete Stand veraltet, antwortet der Server mit `409 revision_conflict`; ist das Original weg, mit `400 validation_failed` (`copy_of`, `not_found`).
- **`POST /rules`:** bleibt unverändert. Eine Regel aus „Neuer Alert“ wird nicht über diese Route angelegt.
- **`PUT /overlays/:key/content`** bleibt eine Transaktion, alles oder nichts: ein Eintrag für die Szene und je ein eigener für jede neue Regel.
  - Alerts bekommen `placed` wie Widgets: `true` legt den Alert hinein (an, soweit `on` nichts anderes sagt), `false` nimmt ihn heraus. `placed` nennt das Ziel und hat nie einen Konflikt.
  - `on` oder ein Platz für einen Alert, der nicht in der Szene liegt und nicht im selben Auftrag hineinkommt: `409 alert_not_placed`. In `main` schreibt der Platz weiter `frame`.
  - **`rules`** nimmt die ausstehenden Regeln als `[{record_id, event_type, name, alert: {id, record_id}}]`. Regel, Platz und Auge entstehen in derselben Transaktion; eine Regel wird nur angelegt, wenn der genannte Alert danach in der Szene liegt und an ist. Eine Regel mit derselben `record_id` und demselben Alert gilt bereits als erledigt, auch wenn sie umbenannt oder ausgeschaltet wurde. Ablehnungen nennen `kind: "rule"` und `record_id`; möglich sind `409 rule_alert_off`, `409 record_identity_conflict`, `409 rule_limit` und `400 validation_failed`.
  - **Widgets bekommen `content`** mit dem neuen `name` und den neuen `settings` (als Ganzes) und dem Fingerabdruck des Stands, den der Sender sah (`from`). Die API nennt ihn je Widget als `content_print`: Name und Einstellungen, ohne Platz, Auge und Adresse. Geprüft und geschrieben wird über denselben Weg wie bei `PUT /widgets/:id` (`src/channel/widgets/store.ts:95-126`). Konflikt ist, wenn der gespeicherte Fingerabdruck ein anderer ist und das Gewünschte nicht schon dasteht; dann `409 revision_conflict` für das Ganze, und nichts geht auf Sendung. Die Revision taugt hier nicht, weil sie auch steigt, wenn nebenan nur der Platz geändert wurde (`store.ts:230`); mitgesendete Altwerte taugen nicht, weil sie die Anfrage verdoppeln. Der Server führt nie zusammen.
  - Bei einer fremden Seite `address` als `{to, from_revision}`: Die gespeicherte Adresse kennt die Oberfläche nicht, sie nennt die Revision, mit der sie die Adresse zuletzt sah. Konflikt ist, wenn inzwischen eine andere Revision gilt und die gespeicherte Adresse nicht schon die gewünschte ist. `address_revision` gilt für die gespeicherte Adresse, auch wenn sie gerade gesperrt ist (Ursprung von Topfi) und `address_host` deshalb fehlt; sonst ließe sich eine gesperrte Adresse nicht gezielt ersetzen.
  - **Größe der Anfrage:** Je Widget gilt für Inhalt und Adresse dieselbe Grenze wie bei `PUT /widgets/:id`; die Grenze der ganzen Anfrage wird aus den Grenzen für Alerts und Widgets gerechnet, sodass jeder gültige Entwurf hineinpasst.
  - **`shown: "auto"`**, nur zusammen mit `placed: true`: Das Widget wird eingeblendet, wenn es am Ende der Transaktion geht. Fehlt der Chat-Platz oder hat es nichts zu zeigen, bleibt es aus, alles andere wird gespeichert, und die Antwort nennt es mit Grund (`not_shown`, `200`; ohne `"auto"` im Auftrag bleibt es bei `204`). Ein ausdrückliches `shown: true` lehnt wie heute das Ganze ab.
  - Inhalt für ein Widget, das nicht in der Szene liegt und nicht im selben Auftrag hineinkommt: `409 widget_not_placed`. Inhalt neben `placed: false`: `400 validation_failed`.
  - Der gemeinsame Eintrag im Verlauf (`changeElements`, `src/channel/changes/element.ts:50-60`) führt je Element ein Geheimnis wie der einzelne (`element.ts:122-127`): Von einer neuen Adresse stehen dort nur der Host vorher und nachher.
  - Geänderter Inhalt geht nach der Transaktion an die Seiten aller Szenen.
  - `topfi` bekommt `placed: true` mit der erwarteten Quellszene (`from`). Liegt er schon hier: Erfolg, nichts zu tun. Liegt er weder hier noch in der erwarteten Szene: Konflikt. Zieht er um und kommen Platzfelder mit, werden sie je Feld gegen den gespeicherten Platz geprüft wie sonst auch; ein inzwischen anderer Platz ist ein Konflikt. Läuft oder wartet ein Auftrag: `409 topfi_busy` für das Ganze. `PUT /topfi/overlay` nimmt dieselbe Erwartung (optional) und geht über denselben Schreibweg (`overlays/move-topfi.ts:19-35`); heute lehnt `…/content` einen Topfi-Platz ab, wenn er nicht hier liegt (`save-content.ts:203-218`).
  - Reihenfolge: Größe, Inhalt und Adresse, Plätze und Hinzugefügtes, einblenden, ausblenden, herausnehmen.
- **`POST /overlays` mit `copy_of`:** kopiert alles, was in der Quelle liegt, samt Auge; heute nur eingeschaltete Alerts (`src/channel/overlays/store.ts:54`, `:63-64`). Eingeblendet ist in der Kopie wie heute kein Widget.
- **`GET /overlays`:** `alerts` zählt weiter die eingeschalteten; **(V)** dazu die Zahl der liegenden.

### Neuanlage und verlorene Antworten

Alerts und Widgets entstehen sofort in ihrer Bibliothek. Ihr Platz in der Szene und ein möglicher Auslöser gehören dagegen zum Entwurf. Eine Regel für einen neuen Alert wird erst mit dem Szenenauftrag in `PUT /overlays/:key/content` angelegt; bis dahin spielt bei diesem Ereignis weiter der bisherige Alert. Die neue Regel steht über „Sonst“. Ist die Seite der Szene nicht in OBS geöffnet, verdrängt sie trotzdem „Sonst“ und das Ereignis verfällt mit `scene_closed`.

- **Widget oder Kopie, Antwort verloren:** Die Oberfläche lädt die Widgets neu und meldet, dass der Ausgang unklar ist. Sie übernimmt nichts von selbst. Steht das gewünschte Widget unter „Vorhandenes“, holst du es von dort dazu.
- **Alert, Antwort verloren:** Die Oberfläche lädt die Alerts neu und meldet „Ob der Alert angelegt wurde, ist unklar.“ Sie übernimmt ihn nicht von selbst und sendet keinen zweiten Versuch. Steht er unter „Vorhandenes“, holst du ihn von dort dazu; dort hat er noch keinen Auslöser.
- **Szenenauftrag, Antwort verloren:** Die Oberfläche lädt Alerts, Regeln, Widgets und Szenen neu. Findet sie eine gesendete `record_id` der Regeln, gilt der ganze gesendete Auftrag als gespeichert; der aktuelle Stand aus dem Abruf gilt. Nach dem Senden geänderte Felder und ruhende Regeln bleiben erhalten. Findet sie keine gesendete Regel, bleibt der Entwurf ungespeichert; der nächste Versuch sendet dieselbe `record_id`. Die Transaktion und diese Kennung verhindern eine doppelte Regel.
- Es gibt keine eigene Kennung für den ganzen Auftrag. Ist keine Regel enthalten, kann die Oberfläche einen verlorenen Szenenauftrag nicht an einer `record_id` erkennen.

## Änderungsverlauf und Zurückholen

- Hinzufügen, Entfernen, Auge und Platz eines Alerts sind wie heute eine Änderung am Alert und erhöhen seine Revision (`place-alerts.ts:63-72`); je Speichern der Szene ein Eintrag, der auch geänderte Widget-Einstellungen enthält. Ein- und Ausblenden von Widgets bleibt ohne Eintrag (`save-content.ts:131`).
- **Vergleichsregel.** Der Fingerabdruck eines Alerts nimmt seine Plätze in einer Kurzform auf (`changes/state.ts:261-265`, `alert-places.ts:64-70`). Sie bleibt für alles, was es vor 22 geben konnte, Zeichen für Zeichen gleich: „`main`, an“ steht **nicht** darin, „`main`, aus“ steht darin, eine weitere Szene steht darin, wenn sie an ist oder einen Platz hat. Neu ist nur eine ausdrückliche Angabe für „liegt nicht in `main`“, die es nur gibt, wenn der Stand seine Plätze überhaupt nennt. So ändert die Migration keinen Fingerabdruck, und kein gespeichertes `after_print` gilt ihretwegen als „seitdem geändert“, auch nicht das von Importen ohne `state_version` (`changes/history.ts:103`), für die es keinen Stand zum Umrechnen gibt.
  - Folge: Eine Altzeile „weitere Szene, aus, ohne eigenen Platz“ zählt im Vergleich weiter als nichts; sie zu entfernen sieht dort nicht wie eine Änderung aus. Neue Zeilen haben immer einen Platz (siehe Datenmodell) und zählen.
- **Stände von vor 22** (`state_version` kleiner 22) werden beim Zurückholen nach der Regel der Migration gelesen, in `changes/upgrade.ts`, das Stände nach ihrer Fassung umwandelt (`upgrade.ts:52`): keine `main`-Zeile heißt „in `main`, an“. Das gilt auch für eine dort ausdrücklich leere Liste, denn seit es Szenen gibt, hält jeder Stand seine Plätze fest (`state.ts:138`), und leer hieß damals „nur in `main`, an“. **Ab 22 bleibt eine leere Liste leer.**
- **Stände ganz ohne Angabe** (von vor den Szenen): Gibt es den Alert noch, bleiben seine heutigen Plätze (`state.ts:147-150`, `target.ts:332`). Wird er wieder angelegt, schreibt das Zurückholen heute keine Zeile (`target.ts:417`, `changes/steps.ts:65`, `apply.ts:430`); künftig legt es dann „in `main`, an“ an, sonst käme er zurück und spielte nirgends.
- Ruhende Zeilen gelöschter Szenen und Alerts räumt weiter nur die Frist ab (`changes/cleanup.ts:84-95`).
- Papierkorb und Schutz vor endgültigem Löschen ändern sich nicht.

## Export und Import

- **Export schreibt Version 2:** je Alert alle Szenen, in denen er liegt, mit Auge und Platz, `main` eingeschlossen; ein Alert ohne Eintrag liegt nirgends. Die Kurzform ohne Szenen (`overlays/transfer.ts:27-38`) entfällt in Version 2 für Alerts.
- **Import liest 1 und 2.** Version 1 nach der Regel der Migration: ohne Angabe in `main` an, eine genannte `main`-Angabe schaltet dort aus, weitere Szenen wie genannt (`transfer.ts:142-158`).
- **Ein alter Stand lehnt eine Datei der Version 2 ab, bevor er etwas ändert:** Die Versionsprüfung steht vor jedem Schreiben (`src/channel/config-import.ts:161`, `unsupported_version`). Geprüft am Code, als Test festzuhalten.

## Offene Overlay-Seiten

- Widgets: je betroffener Seite wie heute eine `widgets`-Nachricht mit dem Endstand, nach der Transaktion. Geänderter Inhalt erreicht alle Szenen, in denen das Widget eingeblendet ist, im selben Zug.
- Alerts: Hinzufügen und Entfernen brauchen keine Nachricht, die Zustellung liest die Zeilen je Ereignis. Das Vorladen richtet sich nach dem vordersten wartenden Ereignis und ist für jede Szene gleich (`src/channel/prefetch.ts:30-41`); eine Seite kann so die Medien eines Alerts laden, der bei ihr nicht mehr liegt. Das ist ein unnötiger Abruf, kein Fehler.
- Topfi: Die Seiten der alten Szene verlieren ihn, die der neuen bekommen ihn, wie bei `PUT /topfi/overlay`.

## Live-Rückfrage

Eine Rückfrage je „Speichern“, wie heute. Sie nennt, wenn es zutrifft, dass geänderter Inhalt auch in anderen Szenen gilt. Für jede aktive ausstehende Regel sagt sie, dass danach der Alert bei diesem Auslöser spielt, wenn keine Regel darüber fängt. Ist die Szene in OBS nicht geöffnet, nennt sie zusätzlich, dass der Alert nicht zu sehen ist, solange das so ist. Das ist ein Hinweis, keine Sperre. Entwurfsänderungen und Neuanlage fragen nicht: Neues liegt noch in keiner Szene. Das Pult fragt wie heute; „Testen“ fragt nur mit dem Haken für OBS.

## Zwei Tabs

- Der Vergleich über Werte je Feld bleibt für Plätze und Größe (`save-content.ts:240-246`): Konflikt ist nur, was weder den alten noch den neuen Wert hat.
- `placed` und `on` sind Ziele. Legen beide Tabs denselben Alert hinein, ist es beim zweiten schon geschehen.
- Entfernt Tab 1 einen Alert und verschiebt Tab 2 ihn: `alert_not_placed`, der Entwurf in Tab 2 bleibt und nennt die Zeile.
- **Grundsatz:** Nie fremde Eingaben still überschreiben, nie eigene still verlieren. Ein Konflikt setzt nie von selbst eine neue Grundlage.
- **Platz und Größe (Alert, Widget, Szene, Topfi):** Nach einem Konflikt behält der Entwurf seinen Vergleichswert. Ein Hinweis nennt je Element den fremden Wert, und gespeichert wird erst nach „Meine Werte behalten“ oder „Stand von nebenan übernehmen“. Heute gilt nach der Meldung der fremde Wert als Grundlage, und der nächste Klick überschreibt ihn (`src/dashboard/scenes/scene-draft.ts:100-113`).
- Widget-Inhalt: Bei Konflikt ist nichts geschrieben. Ein nebenan nur verschobenes Widget ist kein Konflikt. Danach führt die Oberfläche Feld für Feld zusammen (Name und jede Einstellung für sich, eine Liste als ein Feld): Was nur nebenan geändert ist, wird übernommen, was nur hier geändert ist, bleibt. Haben beide dasselbe Feld geändert, zeigt sie den fremden Wert (bei der Adresse nur den Host) und speichert erst nach der Wahl „Meine Eingaben behalten“ oder „Stand von nebenan übernehmen“. Sperren kann nur Inhalt, der mitgesendet wird: Der eines entfernten Widgets ruht.
- **„Widgets“ und Szene im selben Tab:** Die Ansicht „Widgets“ speichert weiter gegen die Revision. Hält eine der beiden Ansichten für ein Widget Eingaben (geändert, getippt und noch nicht hinzugefügt, oder gerade am Speichern), sperrt die andere den Inhalt dieses Widgets und führt hinüber.
- Topfi: über die erwartete Quellszene und seinen Platz dort. Nach einem Konflikt gilt die Regel für Platz und Größe.
- Wird ein Element nebenan aus der Szene genommen, während es hier geändert ist, bleibt seine Zeile mit „Wieder hinzufügen“ und „Änderung verwerfen“, für Widgets wie für Alerts.
- Wird ein Element nebenan gelöscht, fällt es wie heute aus dem Entwurf, mit Meldung.
- „Spielt nirgends“ durch zwei Tabs: siehe dort, nur die dauerhafte Warnung.

## Was mit dem im Prototyp Weggelassenen geschieht

| Funktion | Bleibt | Wo |
|---|---|---|
| Format und Größe (`SceneSize.tsx`) | ja | rechte Spalte, wenn nichts gewählt ist |
| Mehrfachauswahl und Gruppenzug (`SceneGroup.tsx`, `scene-selection.ts`) | ja, wie heute nur Alerts | rechte Spalte zeigt die Gruppe |
| Suche in der Liste | ja | über der Liste; das Fenster „Hinzufügen“ hat seine eigene |
| Stift an der Zeile | nein | Widgets stellt man rechts ein; zum Alert-Editor und zu Topfis Einstellung führt ein Weg rechts |
| „Gespeicherten Stand zeigen“ | ja | Kopf; neu Hinzugefügtes fehlt währenddessen |
| „Im Editor nur diesen zeigen“ | ja, als „Nur Gewähltes“ | unter dem Szenenbild |
| Hilfe zum Platzieren, Einrasten, Alt-Klick | ja | unverändert |
| „Nicht in dieser Szene“ in der Liste | nein | ersetzt durch „Hinzufügen“ |

## Schmale Bildschirme

Bis 899 px eine Spalte in der Reihenfolge Bühne, Liste, Einstellungen; nichts klebt, die Seite rollt, keine Spalte rollt in sich. Einklappen gibt es dort nicht. „Hinzufügen“ und „Alert testen“ öffnen sich über die volle Breite. Ziele mindestens 44 px. Der Umriss von Ausgeschaltetem erscheint dort bei Fokus auf Zeile oder Feld; Überfahren gibt es nicht. **Weg zu den Einstellungen:** Die gewählte Zeile trägt einen Knopf „Einstellungen“, der zu ihnen führt und den Fokus dorthin setzt; dort führt „Zurück zur Liste“ zur Zeile zurück. Ein hohes Format ist höchstens 70 % der Fensterhöhe hoch.

Zielgröße bleibt 1519 × 739: Dort rollt die Seite nie, weder waagerecht noch senkrecht, auch nicht bei einer Szene im Hochformat; lange Listen und lange Einstellungen rollen in ihrer Spalte, und nichts liegt über etwas anderem. Das Szenenbild wird in die Fläche der mittleren Spalte eingepasst, in Breite und Höhe; ein hohes Format ist also schmaler als die Spalte. **Dazwischen (V):** Von 900 bis 1099 px ist höchstens eine Seitenspalte offen; wer die eine öffnet, klappt die andere ein. Die mittlere Spalte ist neben Seitenspalten nie schmaler als 420 px, und die Zeile unter dem Bild nie breiter als sie.

## Tastatur und Vorlesen

- Reihenfolge: Kopf, Liste, Bühne, Einstellungen. Eingeklappte Spalten sind aus der Reihenfolge, ihr Knopf nennt den Zustand.
- Liste: Pfeiltasten wählen, Leertaste schaltet das Auge, Entf entfernt, danach liegt der Fokus auf dem Zurückholen derselben Zeile.
- Bühne: Pfeiltasten verschieben wie heute; alles geht auch über die Zahlenfelder.
- „Hinzufügen“: Fokus ins Suchfeld, Pfeiltasten durch die Treffer, Eingabe fügt hinzu, Escape schließt und gibt den Fokus zurück.
- Das Auge ist ein Schalter mit Namen, nicht nur ein Symbol. Was sich mit dem Speichern ändert, steht als Text an der Zeile; eine Statuszeile meldet Hinzufügen, Entfernen, Neuanlage und das Ergebnis des Speicherns. Warnungen stehen als Text da, nie nur als Farbe.
- Nach einem Umbau der Liste bleibt der Fokus auf dem Element, das ihn hatte.

## Tests

- **Migration und Seed:** Stand mit allen Fällen (ohne Zeile, `main` aus, weitere an, weitere aus mit und ohne Platz, ruhende Zeile einer gelöschten Szene): danach keine Zeile weniger, keine geändert, je vorhandenem Alert eine `main`-Zeile. Frischer Kanal: Starter-Alerts liegen in `main`, sind an und spielen.
- **Verlauf:** Import vor 22, Migration, danach den Import vollständig zurücknehmen: geht, und ein nach dem Import bearbeitetes Element bleibt geschützt. Kein Alert gilt nach der Migration als geändert. Zurückholen eines Stands von vor 22 mit und ohne `main`-Zeile und mit leerer Liste; eines Stands ab 22 mit leerer Liste; eines vor den Szenen gelöschten Alerts.
- **Export und Import:** Version 1 einspielen (mit und ohne Szenen), Version 2 hin und zurück; ein Test hält fest, dass eine unbekannte Version vor jeder Änderung abgelehnt wird.
- **`…/content`:** `placed` für Alerts, `alert_not_placed`, Widget-Inhalt mit Konflikt (nichts geschrieben, keine Nachricht an Seiten) und ohne Konflikt trotz nebenan geändertem Platz, der größte gültige Entwurf über den echten Einstieg, `shown: "auto"` ohne Chat-Platz, Topfi verlegen (am Ziel, andere Quelle, anderer Platz, beschäftigt), alles oder nichts. Dazu Kopie einer Szene mit Ausgeschaltetem, neues Widget ohne Platz, `copy_of` samt Adresse, Regeln mit falscher `alert.record_id`, Zustellung für „liegt nicht in `main`“ und „spielt nirgends“.
- Betroffen vor allem `tests/worker/overlays-*.test.ts`, `changes-overlays.test.ts`, `overlay-delivery.test.ts`, `widgets-scenes.test.ts`. Neue Routen oder Methoden in die Inventur (`tests/worker/changes-coverage.test.ts`).
- **Dashboard:** reine Module des Entwurfs (`scene-draft.ts`): Alerts hinzufügen und entfernen, Entfernen und Zurückholen mit behaltenen Änderungen, Widget-Inhalt, Änderungsanzeige, Zusammenführen nach Konflikt, Abruf aus einem zweiten Tab mit anschließendem Wiederhinzufügen; „spielt nirgends“ aus `places`; Neuanlage nach verlorener Antwort; die getippte Adresse einer fremden Seite steht in keinem erzeugten Text.
- **E2E:** hinzufügen (vorhanden und neu), Auge, Umriss von Ausgeschaltetem nur in den drei Fällen, entfernen und zurückholen, letzter eingeschalteter Platz, verwerfen nach Neuanlage, speichern, Wechsel mit Ungespeichertem samt abgebrochener Live-Rückfrage, „Testen“ ohne und mit Haken, Spalten einklappen, Warnung in „Alerts“, an der Regel und im Pult; mit Tasten „Hier als Kopie“ und Verwerfen, mit Tasten einen Alert samt Auslöser anlegen, bei ausgeschaltetem Auge ohne und danach bei eingeschaltetem Auge mit genau einer Regel speichern. Bei 1519 × 739 (auch Hochformat) und 390 px ohne waagerechtes Scrollen, bei 390 px der Weg von der Zeile zu den Einstellungen und zurück. Neue Specs in `scripts/e2e-groups.json`; `scene.spec.ts` und `szenen-ansicht.spec.ts` ändern sich stark.
- **Von Hand in OBS:** Ein aus der ersten Szene entfernter Alert spielt dort nicht mehr; geänderter Widget-Inhalt erscheint erst nach „Speichern“.

## Reihenfolge

Vor dem ersten Release mit Schema 22 einmal exportieren, als Sicherung der Konfiguration.

1. **Modell (klein, kann sofort beginnen, für sich nutzbar).** Migration 22, Seed, die Lesestellen, `placed` für Alerts in `…/content`, Kopie einer Szene, Vergleichsregel und alte Stände im Verlauf, Export Version 2, neue Widgets und Alerts ohne Szene. Die heutige Oberfläche zieht nur so weit nach, dass sie stimmt: Alerts bekommen in der heutigen Liste „Hinzufügen“ und „Entfernen“ wie Widgets, dazu die Warnung „spielt nirgends“ unter „Alerts“, an der Regel und im Pult. Kein neues Aussehen. Danach kann der Nutzer Alerts schon aus Szenen nehmen.
2. **Gestaltung (vor 3).** Ein ausgearbeitetes Bild des Editors bei 1519 × 739 nach [DESIGN.md](../../DESIGN.md) mit den wichtigsten Zuständen und der schmalen Fassung, das der Nutzer abnimmt. Das Ergebnis steht unter „Gestaltung“.
3. **Editor, in drei Lieferungen, je für sich nutzbar.** Ein Release folgt erst, wenn alle da sind.
   - **Server:** Widget-Inhalt, `shown: "auto"` und Topfi in `…/content`. Additiv, nichts zu sehen.
   - **Editor:** Aufbau in drei Spalten, einklappbar, Fenster „Hinzufügen“ für Vorhandenes, Liste, Bühne, rechte Spalte, Topfi verlegen im Entwurf, „Entfernen behält“, Frage beim Verlassen, „Testen“, schmale Bildschirme, Tastatur. Den Inhalt eines Widgets stellt man solange unter „Widgets“ ein, rechts führt ein Weg dorthin; „Neu anlegen“ nennt die Wege zu „Widgets“ und „Alerts“.
   - **Widget-Inhalt:** Einstellungen jeder Art in der rechten Spalte mit denselben Feldern wie unter „Widgets“, Bildauswahl mit Vorschau, neue Widgets im Fenster. Für Alerts nennt „Neu anlegen“ weiter den Weg zu „Alerts“.
4. **Neuer Alert und Kopie in der Szene.** „Neu anlegen“ für Alerts samt ausstehender Regel in `PUT /overlays/:key/content`, „Hier als Kopie“ (`copy_of` in `POST /widgets`).

## Was abgelöst wird

- **[szenen.md](szenen.md):** in „Gesammelt speichern“ die Aufzählung „Im Entwurf“ und „Sofort“ („Hierher legen“ und Widget-Inhalt wandern in den Entwurf); „Platz je Szene“ und „Widgets je Szene ein- und ausblenden“, soweit sie Alerts in jeder Szene voraussetzen; in „Datenmodell“ der Satz „Ohne Zeile gilt: in `main` eingeschaltet, sonst aus“ samt der `main`-Zeile nur zum Ausschalten, und der Absatz zum Rückfall; in „API, Rollen, Verlauf, Export“ die Zeilen zu `…/content`, `POST /alerts`, `GET /alerts`, `PUT /topfi/overlay` und die Absätze Export und Import; „Oberfläche“ ab „Das Auge“ samt beiden Skizzen, insbesondere „erscheint blass auf der Bühne, sobald es markiert ist“.
- **[alertwerk-spec.md](alertwerk-spec.md):** der Absatz „Entwurf und Speichern“ in 8.2; in 9 die Verträge von `PUT /overlays/:key/content`, `POST /overlays`, `POST /widgets`, `POST /alerts`, `GET /alerts`, `POST /rules`, `PUT /topfi/overlay` und die Exportversion.
- **[widgets-und-hot-words.md](widgets-und-hot-words.md):** in 5.1 und 5.8, dass ein neues Widget in der ersten Szene liegt und dass Einstellungen nur unter „Widgets“ stehen **(U: genauer Wortlaut dort)**.

## Offene Fragen an den Nutzer

Keine. Die mit **(V)** markierten Punkte sind Vorschläge und bis zur Umsetzung änderbar.
