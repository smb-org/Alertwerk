# Reste abgebrochener Uploads: Konzept und Umsetzungsplan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ein abgebrochener Upload hinterlässt keine Datei in R2, die niemand mehr zuordnen kann (Issue #183). Eine Datei mit Medienzeile wird dabei nie gelöscht.

Der Plan enthält bewusst keinen Code. Maßgeblich ist der Name, nicht die Zeile. Ausgangsstand ist `e1933e4`.

## Ausgangslage

Zwei Wege schreiben eigene Medien: `createMedia` (`src/channel/admin.ts`) und `replaceMediaFile` (`src/channel/media-file.ts`). Beide reservieren Kontingent, rufen `storeMediaUpload` auf und speichern die Zeile. Medienzeile, Verlaufseintrag und Ende der Reservierung stehen schon heute in **einer** Transaktion. Es fehlt die Zuordnung: Der Schlüssel entsteht erst nach dem Reservieren und steht nirgends, bis die Zeile da ist.

| Nr. | Stelle | Was bleibt liegen |
|---|---|---|
| L1 | Objekt startet neu, Deploy oder Verbindungsabbruch zwischen Put und Commit | Datei ohne Zeile. Die Reservierung bleibt, nennt aber keinen Schlüssel und verfällt beim nächsten Upload nach 1 h |
| L2 | `storeMediaUpload`: Put meldet einen Fehler. Das einmalige Löschen scheitert, oder R2 schließt den Put erst danach ab | Datei möglich, Reservierung sofort weg |
| L3 | `persistMediaMetadata`: Transaktion scheitert, das einmalige Löschen auch | Datei ohne Zeile, Reservierung im `finally` weg |
| L4 | `replaceMediaFile`: Verwerfen nach dem Put (Recht entzogen, Medium geändert, Zuschnitt passt nicht), Löschen scheitert | wie L3 |

Nicht betroffen: Der Papierkorb (`trash.ts`, `cleanup.ts`) löscht erst die Datei, dann die Zeile, und wiederholt stündlich. Die alte Datei beim Ersetzen fehlt laut R2 schon vorher. `tts/` und `default/` gehören nicht zu den Medien eines Kanals.

## Lösung

**Die Reservierung nennt die Datei: `reservation_id` ist zugleich der letzte Teil des R2-Schlüssels** (`c/<Kanal>/media/<reservation_id>`). Beide sind heute schon zufällige UUIDs, nur verschiedene. Die Zeile besteht vor dem Put und verschwindet erst mit der Medienzeile oder nach bestätigtem Löschen. **Reste löscht nur der Alarm**, nach einer einzigen Regel: 60 min nach der Reservierung. Der HTTP-Pfad merkt einen Abbruch nur vor.

**Kein Schemawechsel.** Schlüssel, Größe und Beginn stehen damit in der vorhandenen Tabelle `media_upload_reservation`. Dazu kommt ein `kv`-Schlüssel für den nächsten Versuch. Eine neue Spalte brächte nichts, verlangte aber erst eine Version, die Schema 18 duldet.

### Entscheidungen

| Nr. | Frage | Entscheidung und Grund |
|---|---|---|
| E1 | Schlüssel in `kv` statt in der Tabelle? | Nein. `kv` überstünde zwar einen Rückfall, wäre aber eine zweite Buchführung neben der Reservierung |
| E2 | Woran erkennt das Aufräumen einen laufenden Upload? | Nur am Alter. Eine Liste im Speicher ginge beim Neustart verloren, während ein alter Put noch laufen kann. Dafür bekommt jeder Upload eine Höchstdauer von **30 min** ab der Reservierung; aufgeräumt wird ab **60 min** (`MEDIA_RESERVATION_TTL_MS`). 50 MB in 30 min sind rund 230 kbit/s |
| E3 | Commit gegen Aufräumen | Der Commit gelingt nur, solange die Reservierung da, nicht als abgebrochen vorgemerkt und jünger als 30 min ist. Beide Fenster überschneiden sich nie, dazwischen liegen 30 min für Uhrenabweichung und späte Puts |
| E4 | Abbruch nach begonnenem Put | `bytes = 0` setzen, sonst nichts. Das geht synchron und ohne R2, das Kontingent ist also auch bei gestörtem R2 sofort frei. Die Datei liegt bis zum Alarm außerhalb des Kontingents |
| E5 | Kontingent | Es zählen Reservierungen unter 60 min, bei der Anzahl nur die mit `bytes > 0`. Ältere Reste zählen nicht, wie heute: Der Nutzer sieht sie nicht und kann sie nicht löschen. Ab 10 aufgegebenen Reservierungen unter 60 min wird jeder weitere Upload und Ersatz mit `media_limit` abgelehnt, denn ihre Dateien liegen außerhalb des Kontingents |
| E6 | Wiederholung | Stündlich, ohne Obergrenze und ohne Aufgabe |
| E7 | Verlauf | Kein Eintrag. Es gab nie ein Medium |

## Verträge

**Neues Modul `src/channel/media-upload.ts`**, freie Funktionen mit `ChangeContext`. Es ist die einzige Stelle, die `media_upload_reservation` liest oder schreibt. `bytes = 0` heißt dort immer „abgebrochen“:

- **Reservieren:** prüft das Kontingent und legt die Zeile an, in einer Transaktion. Zwei Rechnungen wie heute: neues Medium (Anzahl und Größe) und Ersatz (nur der Zuwachs). Ein Ersatz ohne Zuwachs trägt **1 Byte** ein, denn heute stünde dort 0. Löscht keine alten Zeilen mehr.
- **Abschließen:** synchron, innerhalb der Transaktion der Medienzeile. Löscht die Reservierung, wenn E3 erfüllt ist, sonst wirft es einen eigenen Fehler, und die Transaktion fällt zurück. Es prüft selbst, deshalb darf davor beliebig gewartet werden, etwa auf `confirmActor`.
- **Freigeben:** löscht die Zeile, nur solange kein Put begonnen hat.
- **Abbruch vormerken:** setzt synchron `bytes = 0`. Danach ist die Reservierung nicht mehr abschließbar. Scheitert auch das, greift allein das Alter.
- **Fällig ab** und **Aufräumen** (unten).

**`storeMediaUpload`:** erzeugt die UUID vor dem Reservieren und reicht sie dem Aufrufer. Die Höchstdauer beginnt mit der Reservierung und umfasst Lesen und Put. Läuft sie ab, wird der Eingangsstrom abgebrochen und nicht länger auf R2 gewartet: `408 upload_timeout`. Derselbe Code gilt, wenn das Abschließen am Alter scheitert. Das Löschen nach einem Put-Fehler entfällt. Der Aufrufer erfährt, ob ein Put begonnen hat.

**`persistMediaMetadata`** entfällt. `ChangeLogError` geht weiter durch, sonst bleibt `media_metadata_failed`. Das pauschale Freigeben im `finally` beider Wege entfällt. Jeder Ausgang nach begonnenem Put ist entweder Abschließen oder Abbruch vormerken, auch bei `408` und unerwarteten Ausnahmen, beim Ersatz auch aus `confirmActor`. Das Löschen der alten, fehlenden Datei nach gelungenem Ersatz bleibt.

**Aufräumen**, ein Lauf:

1. Synchron: bis zu 100 Reservierungen ab 60 min lesen, älteste zuerst. Gibt es zu einem Schlüssel eine Medienzeile, gleich in welchem Zustand, nur die Reservierung entfernen, **nie die Datei**.
2. Synchron, vor R2: `upload_cleanup_retry_at` in `kv` auf jetzt + 1 h setzen. So wiederholt auch ein Abbruch nicht sofort.
3. Die übrigen Schlüssel in einem Aufruf löschen, höchstens 8 s. Ein fehlendes Objekt ist kein Fehler.
4. Bei Erfolg diese Reservierungen entfernen und die Sperrzeit aufheben; weitere sind dann sofort fällig. Bei Fehler oder Ablauf bleibt alles bis zum nächsten Versuch.

**Scheduler:** `nextWake()` nimmt „Fällig ab“ (älteste Reservierung + 60 min, frühestens die Sperrzeit; liegt diese in der Zukunft, gilt sie ohne Abfrage der Tabelle) als weiteren Kandidaten, im aktiven wie im gesperrten Zweig. Nach dem Reservieren wird einmal geplant, sonst bliebe ein gesperrter Kanal ohne Alarm. Gelöscht wird aus `cleanUpChanges` heraus in derselben Hintergrundaufgabe wie der Papierkorb (`mediaPurgeTask`), beide Teile nebeneinander und mit eigener Frist: Ein hängendes R2 hält keinen Alert auf.

Solange die Aufgabe läuft, startet keine zweite. Wird währenddessen etwas fällig, gleich welcher Art, plant `nextWake()` es frühestens in 1 h (wie `isPurging` in `nextChangeDueAt`), sonst weckte sich der Kanal in Dauerschleife. Das Ende der Aufgabe plant neu, dann ist es sofort dran.

**Schutz nach einem Rückfall:** Aufgeräumt und geplant wird nur auf der eigenen Schemaversion, wie in `cleanup.ts` (`canCleanUp`).

## Grenzfälle

| Fall | Verhalten |
|---|---|
| Langsamer Upload | nach 30 min `408`, vorgemerkt, Rest bis zum Alarm nach 60 min |
| Neustart während des Puts | Zeile bleibt mit ihrer Größe und zählt bis 60 min zum Kontingent. Die alte Instanz kann nicht mehr speichern, nur noch den Put beenden; der Alarm löscht danach |
| Commit gelungen, Antwort verloren | Medium ist da, keine Reservierung, nichts wird gelöscht |
| Mehrere Uploads | je eigene UUID und Zeile. Wer fertig wird, berührt die anderen nicht |
| Zwei Ersetzungen desselben Mediums | eine gewinnt, die andere merkt nur ihre eigene neue Datei vor |
| Medium im Papierkorb | hat eine Zeile, bleibt also unberührt |
| R2 löscht dauerhaft nicht | ein Versuch je Stunde, ein Log-Eintrag je Versuch, Uploads bleiben möglich |
| Reservierung aus einer älteren Version | der Schlüssel zeigt auf nichts, die Zeile verschwindet beim ersten Lauf |

**Rückweg:** Ältere Versionen starten ohne Vorbereitung, denn Schema und Tabelle sind gleich, und sie überlesen den `kv`-Schlüssel. Ihr nächster Upload löscht aber alle Reservierungen über 1 h, ohne die Dateien. Deren Zuordnung ist dann dauerhaft weg, auch nach erneutem Vorwärts-Deploy. Das betrifft jeden Abbruch, den der Alarm noch nicht abgeräumt hat, in der Regel die der letzten Stunde. Gültige Dateien sind in keiner Richtung gefährdet.

**Verbleibendes Restrisiko:** Schließt R2 einen Put erst nach dem Löschen im Alarm ab, frühestens 30 min nach der Höchstdauer, bleibt die Datei liegen.

**Altreste:** Dateien aus der Zeit davor, Reste nach einem Rückfall und ein Put nach dem letzten Löschen haben keine Reservierung und werden nicht erfasst. Zu finden wären sie alle durch Abgleich der R2-Liste mit den Medienzeilen, mit Mindestalter und Zeilen, die **nach** der Liste gelesen werden. Sie sind nicht öffentlich abrufbar (`isServableMedia`) und kosten nur Speicher; in Produktion wurde keiner beobachtet. Das ist eine eigene Arbeit und beginnt mit reinem Zählen.

**Rolle vor dem Commit:** Auch `createMedia` bestätigt die Person nach dem Put mit `confirmActor`, wie der Ersatz: als letztes `await` vor der Transaktion, mit denselben Fehlercodes (`403 forbidden`, `503 authorization_unavailable`). Wer während der Übertragung Rolle oder Session verliert, oder wenn der Kanal gesperrt wird, legt weder Medium noch Eintrag an; die Datei wird als abgebrochen vorgemerkt.

## Global Constraints

- Ein PR, `Closes #183`. **Agenten mergen nie und veröffentlichen kein Release.**
- Keine Migration, `SCHEMA_VERSION` und `SCHEMA_TOLERATED_VERSION` bleiben. Keine neue Methode in der Kette außer dünnen Aufrufen.
- Keine Ziffernfolgen ab sechs Stellen. R2-Schlüssel stehen weder im Log noch in Antworten auf Fehler.

## Reihenfolge

1 → 2 → 2b → 3 → 4, nacheinander. 1 und 2 gehören in denselben PR: Ohne 2 blieben Reservierungen liegen. Je Task: Test rot sehen, umsetzen, grün, `pnpm typecheck`, `pnpm lint`, Commit.

### Task 1: Reservierung nennt die Datei

**Files:** `src/channel/media-upload.ts` (neu), `src/media.ts`, `src/channel/admin.ts`, `src/channel/media-file.ts`, `src/dashboard/sections/MediaSection.tsx` (Text für `upload_timeout`). Tests: `media.test.ts`, `upload.test.ts`, `media-file.test.ts`, `changes-media.test.ts`.

- [x] Tests, für Upload und Ersatz: Die Zeile steht beim Aufruf von `put` schon da und nennt dessen Schlüssel. Nach Erfolg ist sie weg.
- [x] Tests L2 bis L4 und unerwartete Ausnahme: Danach steht eine Zeile mit `bytes = 0` da, der Fehlercode ist wie bisher, `delete` wurde nicht aufgerufen. Mit gestörtem R2 ist das Kontingent sofort frei, auch bei 99 Medien.
- [x] Tests E2 und E3: Angehaltener Strom endet mit `408`. Eine zu alte, fehlende oder vorgemerkte Reservierung lässt weder Medienzeile noch Eintrag zu. Ein Ersatz ohne Zuwachs gelingt.
- [x] Vorhandene Tests anpassen, die nach einem Fehler keine Datei und keine Reservierung erwarten (`media-file.test.ts`, `changes-media.test.ts`). Die zu `persistMediaMetadata` in `media.test.ts` entfallen.
- [x] Umsetzen. Commit: `🐛 fix(media): Datei eines Uploads in der Reservierung festhalten`

### Task 2: Aufräumen im Alarm

**Files:** `src/channel/media-upload.ts`, `src/channel/changes/cleanup.ts` (`canCleanUp` und die Frist für R2 gemeinsam nutzen), `src/channel.ts` (`cleanUpChanges`, `nextWake`), `src/channel/constants.ts`. Test: `tests/worker/media-upload.test.ts` (neu).

- [x] Tests: Rest nach 60 min weg, nach 59 min noch da. Datei mit Medienzeile bleibt, auch im Papierkorb. R2 scheitert zweimal, dann gelingt es: je Stunde ein Versuch, kein Alarm in Dauerschleife. Hängendes R2 hält weder Tick noch Papierkorb auf. 101 Reste brauchen zwei Läufe.
- [x] Tests: Neustart nach dem Put (L1) und ein Put, der erst nach dem Abbruch fertig wird (L2); beide Dateien löscht der Alarm nach 60 min.
- [x] Test Daueralarm: gesperrter Kanal, das Papierkorb-Löschen hängt, inzwischen wird ein Rest fällig. Der nächste Alarm liegt 1 h später, nach dem Ende der Aufgabe sofort. Dasselbe im aktiven Kanal, und umgekehrt mit hängendem Rest und fälligem Papierkorb.
- [x] Tests: gesperrter Kanal bekommt einen Alarm und räumt auf; höhere Schemaversion löscht nichts und plant nichts; Zeile einer älteren Version verschwindet folgenlos.
- [x] Umsetzen. Commit: `🐛 fix(media): Reste abgebrochener Uploads aufräumen`

### Task 2b: Rolle beim Hochladen erneut prüfen

**Files:** `src/channel/admin.ts` (`createMedia`), `src/index.ts` (Session-Epoche auch beim Upload weiterreichen), `src/dashboard/sections/upload-messages.ts`, `docs/designs/aenderungsverlauf.md` (Abschnitt 5). Tests: `media-file.test.ts`, `index.test.ts`, Dashboard-Tests zu beiden Wegen.

- [x] Tests, für Upload und Ersatz: Rolle entzogen, Session widerrufen, Kanal gesperrt, Verzeichnis nicht erreichbar, je nach dem Put. Weder Medienzeile noch Eintrag, Datei vorgemerkt.
- [x] Umsetzen. Commit: `🐛 fix(media): Berechtigung nach dem Hochladen erneut prüfen`

### Task 3: Doku

- [x] Spec (`docs/designs/alertwerk-spec.md`): Upload-Absatz, `kv`-Tabelle (`upload_cleanup_retry_at`), Rückfall. `docs/designs/aenderungsverlauf.md`: Absatz „Verwaiste Uploads“. `AGENTS.md`: Landkarte um das neue Modul ergänzen.
- [x] Commit: `📝 docs(media): Aufräumen abgebrochener Uploads beschreiben`

### Task 4: Abschluss

- [x] Alle Prüfbefehle aus `AGENTS.md`, danach unabhängige Durchsicht mit Blick auf: Kann ein Ablauf eine Datei mit Medienzeile löschen? Verlässt ein Ausgang nach begonnenem Put den Weg ohne Abschließen oder Vormerken?
