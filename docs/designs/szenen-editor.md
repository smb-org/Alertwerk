# Szenen-Editor: in der Szene arbeiten

Entwurf. Baut auf [szenen.md](szenen.md) und [widgets-und-hot-words.md](widgets-und-hot-words.md) auf und löst die unter „Was abgelöst wird“ genannten Abschnitte ab. Weicht der Entwurf vom Code ab, gilt bis zur Umsetzung der Code.

Kennzeichen: **(E)** vom Nutzer entschieden. **(V)** Vorschlag, noch änderbar. **(U)** nicht am Code geprüft. Belege als `Datei:Zeile`.

**Verbindlich sind Ablauf und grundsätzlicher Aufbau (E):** Liste links, Szenenbild in der Mitte, Einstellungen rechts, Leiste mit „Hinzufügen“ und „Testen“. **Aussehen, Abstände, Dichte, Wortlaut und Details sind offen.** Die Prototypen waren Wegwerfware zum Ausprobieren des Ablaufs, kein Bild des fertigen Editors; alle Texte in Anführungszeichen hier sind Arbeitswortlaut. Vor dem Bau der Oberfläche steht ein eigener Gestaltungsschritt, siehe „Reihenfolge“.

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
- **Rechts:** Einstellungen des Gewählten. Ohne Auswahl die der Szene: Format und Größe, Hintergrund, Adresse.
- **Leiste:** „Hinzufügen“, „Testen“, „Gespeicherten Stand zeigen“. „Speichern“ und „Verwerfen“ bleiben, wo sie heute sind.
- **Beide Seitenspalten lassen sich einklappen (V).** Der Zustand wird je Browser gemerkt und ändert keine Daten. Die Bühne wächst, bis die Höhe begrenzt (aus `src/dashboard/styles/scene.css:2-3` gerechnet etwa 940 × 528 bei 1519 × 739, nicht gemessen).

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

Ein Knopf öffnet ein Fenster mit Suchfeld und zwei deutlich getrennten Teilen:

- **Vorhandenes dazuholen:** alles, was nicht in dieser Szene liegt, mit dem Hinweis, wo es sonst liegt. Es kommt als Referenz dazu **(E)**: Inhalt gilt überall, Platz und Auge je Szene. Das ist eine Änderung im Entwurf.
- **Neu anlegen** ist eine eigene, sofort abgeschlossene Aktion: Das Neue wird gleich gespeichert, steht in der Bibliothek, liegt in keiner Szene und kommt in den Entwurf der offenen Szene. **In der Szene gilt es erst mit „Speichern“.** Nach „Verwerfen“ bleibt es in der Bibliothek; die Oberfläche sagt das beim Anlegen und beim Verwerfen und nennt den Weg dorthin.
- Zur Wahl stehen die Widget-Arten und „Alert“. Eine Art, die es nur einmal gibt (Hot Words, `max: 1` in `src/shared/widgets.ts:92`), holt das vorhandene Widget dazu, statt ein zweites anzubieten.
- **Topfi** liegt immer in genau einer Szene. Liegt er woanders, steht er unter „Vorhandenes“; hinzufügen heißt verlegen, im Entwurf. Topfi hat kein „Entfernen“.
- **Neuer Alert:** Name, Vorlage, „Ausgelöst durch“. Mit Auslöser entsteht die Regel dazu, am Ende ihrer Liste. Angeboten werden nur einfache Auslöser, die ohne weitere Angaben eine gültige Regel ergeben **(U: welche das genau sind)**; Chat-Befehle bleiben bei „Regeln“, weil sie einen Chat-Platz brauchen (`src/index.ts:1334-1350`). Alles Weitere über „Im Alert-Editor bearbeiten“.
- **„Hier als Kopie“ (V)** macht aus einem Widget, das auch woanders liegt, ein eigenes für diese Szene: Neuanlage wie oben, und im Entwurf ersetzt die Kopie das Original in dieser Szene. Nur Widgets, nicht Hot Words, nicht Alerts.
- Hinzugefügtes liegt am Standardplatz (`DEFAULT_WIDGET_PLACE`, `src/shared/widgets.ts:18`; ein Alert an seinem Platz aus `frame`) und ist an. Ein Widget, das nichts zu zeigen hat oder keinen Chat-Platz hat, bleibt wie heute aus und nennt den Grund.

### Entwurf

Alles, was die Szene betrifft, gilt erst mit „Speichern“, und zwar mit einer Anfrage: Hinzufügen, Entfernen, Auge, Platz, Größe der Szene, Topfi verlegen und **geänderter Inhalt vorhandener Widgets**. Sofort gelten: Neuanlage (siehe oben), Szene anlegen, umbenennen, neue Adresse, löschen, Hintergrund.

- Jede Zeile sagt, was sich mit dem Speichern ändert (kommt dazu, wird entfernt, wird ein- oder ausgeschaltet, neuer Platz, Inhalt geändert, Topfi zieht hierher).
- Entferntes bleibt bis zum Speichern sichtbar stehen und lässt sich an Ort und Stelle zurückholen. Nichts springt.
- Geänderter Inhalt eines Widgets, das auch woanders liegt, sagt, wo er noch gilt, und bietet daneben „Hier als Kopie“.
- Szenenwechsel oder Verlassen mit Ungespeichertem fragt: Abbrechen, Verwerfen, Speichern.

### Spielt nirgends

Gezählt werden **eingeschaltete** Plätze, nicht liegende.

- **Beim Ändern:** Wer den letzten eingeschalteten Platz eines Alerts ausschaltet oder entfernt, liest es an der Zeile. Wer eine Szene löscht, liest in der Rückfrage, welche Alerts danach nirgends spielen.
- **Dauerhaft:** unter „Alerts“ in Galerie und Editor mit direktem Weg in eine Szene, an jeder Regel, die einen solchen Alert auslöst, und im Pult. Die Regel warnt schon heute und zählt dabei eingeschaltete Szenen (`src/dashboard/rules/OutcomesSection.tsx:180`, `:236`), ebenso die Rückfrage beim Löschen einer Szene (`src/dashboard/scenes/use-delete-scene.ts:32-38`); neu sind Galerie, Alert-Editor und Pult. Der Text unterscheidet „liegt in keiner Szene“ und „überall aus“.
- **Keine Bestätigung durch den Server.** Zwei Tabs können je einen von zwei Plätzen ausschalten, ohne dass einer die Warnung sah. Eine Bestätigung im Auftrag wäre beim Schreiben schon wieder veraltet und müsste jede Route treffen, die einen Platz ändert (Szene speichern, Szene löschen, Zurückholen, Import). Der Zustand ist ungefährlich und umkehrbar: Nichts Falsches geht auf Sendung, das Ereignis steht mit `no_scene` unter „Ereignisse“. Die dauerhafte Warnung zeigt ihn an drei Orten.
- Der Test eines solchen Alerts ist schon heute abgelehnt (`alert_not_in_scene`, `src/channel/alert-test.ts:44`); die Meldung bekommt den Weg in eine Szene.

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
- **`POST /widgets`:** legt in keine Szene. Neu `copy_of` (`record_id`) für „Hier als Kopie“: übernimmt Art und Einstellungen, bei einer fremden Seite auch die Adresse. Die Oberfläche kann das nicht selbst, sie kennt nur den Host (`address_host`, `src/shared/widgets.ts:82`).
- **`POST /rules`:** neu optional, zu jedem genannten Alert die erwartete `record_id`. Regeln nennen Alerts über `alert_id` (`src/rules.ts:671`, `changes/lookup.ts:64`), und Nummern werden nach dem Löschen neu vergeben (`src/channel/alert-test.ts:25`). Stimmt eine nicht: `409 record_identity_conflict`, nichts geschrieben.
- **`PUT /overlays/:key/content`** bleibt eine Transaktion, alles oder nichts, ein Eintrag im Verlauf:
  - Alerts bekommen `placed` wie Widgets: `true` legt den Alert hinein (an, soweit `on` nichts anderes sagt), `false` nimmt ihn heraus. `placed` nennt das Ziel und hat nie einen Konflikt.
  - `on` oder ein Platz für einen Alert, der nicht in der Szene liegt und nicht im selben Auftrag hineinkommt: `409 alert_not_placed`. In `main` schreibt der Platz weiter `frame`.
  - **Widgets bekommen `settings`** als `{from, to}`, je als Ganzes, bei einer fremden Seite auch `address`. Geprüft wird der Inhalt wie bei `PUT /widgets/:id` (`src/channel/widgets/store.ts:96-125`), verglichen wird wie bei Plätzen über Werte, nicht über die Revision: Konflikt ist, wenn die gespeicherten Einstellungen weder `from` noch `to` sind; dann `409 revision_conflict` für das Ganze, und nichts geht auf Sendung. Die Revision taugt hier nicht, weil sie auch steigt, wenn nebenan nur der Platz geändert wurde (`store.ts:231`). **(U)** Ob der gemeinsame Eintrag (`changeElements`) das Geheimnis einer Adresse so führen kann wie der einzelne (`store.ts:119-120`).
  - `topfi` bekommt `placed: true` mit der erwarteten Quellszene. Liegt er schon hier: Erfolg, nichts zu tun. Liegt er weder hier noch in der erwarteten Szene: Konflikt. Läuft oder wartet ein Auftrag: `409 topfi_busy` für das Ganze. `PUT /topfi/overlay` nimmt dieselbe Erwartung (optional) und geht über denselben Schreibweg (`overlays/move-topfi.ts:19-35`); heute lehnt `…/content` einen Topfi-Platz ab, wenn er nicht hier liegt (`save-content.ts:203-218`).
  - Reihenfolge: Größe, Einstellungen, Plätze und Hinzugefügtes, einblenden, ausblenden, herausnehmen.
- **`POST /overlays` mit `copy_of`:** kopiert alles, was in der Quelle liegt, samt Auge; heute nur eingeschaltete Alerts (`src/channel/overlays/store.ts:54`, `:63-64`). Eingeblendet ist in der Kopie wie heute kein Widget.
- **`GET /overlays`:** `alerts` zählt weiter die eingeschalteten; **(V)** dazu die Zahl der liegenden.

### Neuanlage und verlorene Antworten

Neuanlage nutzt die vorhandenen Routen, eine nach der anderen; `…/content` legt nichts an (es kennt nur `id` und `record_id`, `save-content.ts:249-286`).

- **Widget oder Alert, Antwort verloren:** Namen sind eindeutig. Ein zweiter Versuch scheitert am Namen (`alert_name_exists`, `admin.ts:957`); die Oberfläche lädt dann die Liste neu und nimmt das Element mit diesem Namen als das angelegte.
- **Regel zum neuen Alert:** nach dem Alert, mit dessen `record_id` als Erwartung. Ist der Ausgang unbekannt, lädt die Oberfläche die Regeln neu und legt nur an, wenn noch keine Regel diesen Alert nennt; ein eben angelegter Alert kann keine andere haben.
- **Regel scheitert endgültig:** Der Alert bleibt, die Meldung sagt „ohne Regel“ und führt zu „Regeln“.
- Bis zum „Speichern“ der Szene spielt der neue Alert nirgends, auch wenn seine Regel schon greift; das zeigt die Warnung.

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

Eine Rückfrage je „Speichern“, wie heute. Sie nennt, wenn es zutrifft, dass geänderter Inhalt auch in anderen Szenen gilt. Entwurfsänderungen und Neuanlage fragen nicht: Neues liegt in keiner Szene. Pult und „Testen“ fragen wie heute.

## Zwei Tabs

- Der Vergleich über Werte je Feld bleibt für Plätze und Größe (`save-content.ts:240-246`): Konflikt ist nur, was weder den alten noch den neuen Wert hat.
- `placed` und `on` sind Ziele. Legen beide Tabs denselben Alert hinein, ist es beim zweiten schon geschehen.
- Entfernt Tab 1 einen Alert und verschiebt Tab 2 ihn: `alert_not_placed`, der Entwurf in Tab 2 bleibt und nennt die Zeile.
- Widget-Einstellungen: über Werte wie Plätze; bei Konflikt ist nichts geschrieben. Ein nebenan nur verschobenes Widget ist kein Konflikt.
- Topfi: über die erwartete Quellszene.
- Wird ein Element nebenan gelöscht, fällt es wie heute aus dem Entwurf, mit Meldung.
- „Spielt nirgends“ durch zwei Tabs: siehe dort, nur die dauerhafte Warnung.

## Was mit dem im Prototyp Weggelassenen geschieht

| Funktion | Bleibt | Wo |
|---|---|---|
| Format und Größe (`SceneSize.tsx`) | ja | rechte Spalte, wenn nichts gewählt ist |
| Mehrfachauswahl und Gruppenzug (`SceneGroup.tsx`, `scene-selection.ts`) | ja, wie heute nur Alerts | rechte Spalte zeigt die Gruppe |
| Suche in der Liste (`SceneList.tsx:63`) | ja | über der Liste; das Fenster „Hinzufügen“ hat seine eigene |
| „Gespeicherten Stand zeigen“ (`use-scene-draft.ts:37`) | ja | Leiste; neu Hinzugefügtes fehlt währenddessen |
| „Im Editor nur diesen zeigen“ | ja | an der Zeile |
| Hilfe zum Platzieren, Einrasten, Alt-Klick | ja | unverändert |
| „Nicht in dieser Szene“ in der Liste | nein | ersetzt durch „Hinzufügen“ |

Wo genau diese Dinge stehen, klärt der Gestaltungsschritt; fest ist nur, dass sie bleiben.

## Schmale Bildschirme

Bis 899 px eine Spalte in der Reihenfolge Bühne, Liste, Einstellungen; nichts klebt. Einklappen gibt es dort nicht. „Hinzufügen“ öffnet sich über die volle Breite. Ziele mindestens 44 px. Der Umriss von Ausgeschaltetem erscheint dort bei Fokus auf Zeile oder Feld; Überfahren gibt es nicht. Zielgröße bleibt 1519 × 739: kein waagerechtes Scrollen, kein Scrollen im Scrollen; die Liste wächst mit der Seite.

## Tastatur und Vorlesen

- Reihenfolge: Liste, Bühne, Einstellungen, Leiste. Eingeklappte Spalten sind aus der Reihenfolge, ihr Knopf nennt den Zustand.
- Liste: Pfeiltasten wählen, Leertaste schaltet das Auge, Entf entfernt, danach liegt der Fokus auf dem Zurückholen derselben Zeile.
- Bühne: Pfeiltasten verschieben wie heute; alles geht auch über die Zahlenfelder.
- „Hinzufügen“: Fokus ins Suchfeld, Pfeiltasten durch die Treffer, Eingabe fügt hinzu, Escape schließt und gibt den Fokus zurück.
- Das Auge ist ein Schalter mit Namen, nicht nur ein Symbol. Was sich mit dem Speichern ändert, steht als Text an der Zeile; eine Statuszeile meldet Hinzufügen, Entfernen, Neuanlage und das Ergebnis des Speicherns. Warnungen stehen als Text da, nie nur als Farbe.
- Nach einem Umbau der Liste bleibt der Fokus auf dem Element, das ihn hatte.

## Tests

- **Migration und Seed:** Stand mit allen Fällen (ohne Zeile, `main` aus, weitere an, weitere aus mit und ohne Platz, ruhende Zeile einer gelöschten Szene): danach keine Zeile weniger, keine geändert, je vorhandenem Alert eine `main`-Zeile. Frischer Kanal: Starter-Alerts liegen in `main`, sind an und spielen.
- **Verlauf:** Import vor 22, Migration, danach den Import vollständig zurücknehmen: geht, und ein nach dem Import bearbeitetes Element bleibt geschützt. Kein Alert gilt nach der Migration als geändert. Zurückholen eines Stands von vor 22 mit und ohne `main`-Zeile und mit leerer Liste; eines Stands ab 22 mit leerer Liste; eines vor den Szenen gelöschten Alerts.
- **Export und Import:** Version 1 einspielen (mit und ohne Szenen), Version 2 hin und zurück; ein Test hält fest, dass eine unbekannte Version vor jeder Änderung abgelehnt wird.
- **`…/content`:** `placed` für Alerts, `alert_not_placed`, Widget-Einstellungen mit Konflikt (nichts geschrieben, keine Nachricht an Seiten) und ohne Konflikt trotz nebenan geändertem Platz, Topfi verlegen (am Ziel, andere Quelle, beschäftigt), alles oder nichts. Dazu Kopie einer Szene mit Ausgeschaltetem, neues Widget ohne Platz, `copy_of` samt Adresse, `POST /rules` mit falscher `record_id`, Zustellung für „liegt nicht in `main`“ und „spielt nirgends“.
- Betroffen vor allem `tests/worker/overlays-*.test.ts`, `changes-overlays.test.ts`, `overlay-delivery.test.ts`, `widgets-scenes.test.ts`. Neue Routen oder Methoden in die Inventur (`tests/worker/changes-coverage.test.ts`).
- **Dashboard:** reine Module des Entwurfs (`scene-draft.ts`): Alerts hinzufügen und entfernen, Widget-Inhalt, Änderungsanzeige, Abgleich nach Konflikt; „spielt nirgends“ aus `places`; Neuanlage nach verlorener Antwort.
- **E2E:** hinzufügen (vorhanden und neu), Auge, Umriss von Ausgeschaltetem nur in den drei Fällen, entfernen und zurückholen, letzter eingeschalteter Platz, verwerfen nach Neuanlage, speichern, Wechsel mit Ungespeichertem, Spalten einklappen, Warnung in „Alerts“, an der Regel und im Pult; bei 1519 × 739 und 390 px ohne waagerechtes Scrollen. Neue Specs in `scripts/e2e-groups.json`; `scene.spec.ts` und `szenen-ansicht.spec.ts` ändern sich stark.
- **Von Hand in OBS:** Ein aus der ersten Szene entfernter Alert spielt dort nicht mehr; geänderter Widget-Inhalt erscheint erst nach „Speichern“.

## Reihenfolge

Vor dem ersten Release mit Schema 22 einmal exportieren, als Sicherung der Konfiguration.

1. **Modell (klein, kann sofort beginnen, für sich nutzbar).** Migration 22, Seed, die Lesestellen, `placed` für Alerts in `…/content`, Kopie einer Szene, Vergleichsregel und alte Stände im Verlauf, Export Version 2, neue Widgets und Alerts ohne Szene. Die heutige Oberfläche zieht nur so weit nach, dass sie stimmt: Alerts bekommen in der heutigen Liste „Hinzufügen“ und „Entfernen“ wie Widgets, dazu die Warnung „spielt nirgends“ unter „Alerts“, an der Regel und im Pult. Kein neues Aussehen. Danach kann der Nutzer Alerts schon aus Szenen nehmen.
2. **Gestaltung (parallel zu 1, vor 3).** Ein ausgearbeitetes Bild des Editors bei 1519 × 739 nach [DESIGN.md](../../DESIGN.md), mit den wichtigsten Zuständen: nichts gewählt, Widget gewählt, Alert gewählt, Ausgeschaltetes mit Umriss, Fenster „Hinzufügen“, ungespeicherte Änderungen samt Entferntem, Spalten eingeklappt, leere Szene, dazu die schmale Fassung. Der Nutzer nimmt es ab; Wortlaut, Dichte und die Plätze der Funktionen aus „Weggelassenes“ werden dort festgelegt. Ohne Abnahme wird keine Oberfläche gebaut.
3. **Editor.** Aufbau in drei Spalten, einklappbar, Fenster „Hinzufügen“ für Vorhandenes, Topfi verlegen im Entwurf (mit erwarteter Quelle), Widget-Inhalt in der rechten Spalte (`settings` in `…/content`), Änderungsanzeige, neue Begriffe, schmale Bildschirme, Tastatur. Herausnehmen und vor dem Speichern wieder Hinzufügen behält frühere ungespeicherte Änderungen desselben Elements, für Alerts und Widgets gleich; heute gehen sie bei beiden verloren.
4. **Neuanlage in der Szene.** „Neu anlegen“ für Widgets und Alerts samt Regel (`record_id` in `POST /rules`), „Hier als Kopie“ (`copy_of`).

## Was abgelöst wird

- **[szenen.md](szenen.md):** in „Gesammelt speichern“ die Aufzählung „Im Entwurf“ und „Sofort“ („Hierher legen“ und Widget-Inhalt wandern in den Entwurf); „Platz je Szene“ und „Widgets je Szene ein- und ausblenden“, soweit sie Alerts in jeder Szene voraussetzen; in „Datenmodell“ der Satz „Ohne Zeile gilt: in `main` eingeschaltet, sonst aus“ samt der `main`-Zeile nur zum Ausschalten, und der Absatz zum Rückfall; in „API, Rollen, Verlauf, Export“ die Zeilen zu `…/content`, `POST /alerts`, `GET /alerts`, `PUT /topfi/overlay` und die Absätze Export und Import; „Oberfläche“ ab „Das Auge“ samt beiden Skizzen, insbesondere „erscheint blass auf der Bühne, sobald es markiert ist“.
- **[alertwerk-spec.md](alertwerk-spec.md):** der Absatz „Entwurf und Speichern“ in 8.2; in 9 die Verträge von `PUT /overlays/:key/content`, `POST /overlays`, `POST /widgets`, `POST /alerts`, `GET /alerts`, `POST /rules`, `PUT /topfi/overlay` und die Exportversion.
- **[widgets-und-hot-words.md](widgets-und-hot-words.md):** in 5.1 und 5.8, dass ein neues Widget in der ersten Szene liegt und dass Einstellungen nur unter „Widgets“ stehen **(U: genauer Wortlaut dort)**.

## Offene Fragen an den Nutzer

Keine. Offen ist die Abnahme des Bildes aus Schritt 2.
