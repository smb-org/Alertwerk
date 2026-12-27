# Reste abgebrochener Uploads: Konzept und Umsetzungsplan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ein abgebrochener Upload hinterlässt keine Datei in R2, die niemand mehr zuordnen kann (Issue #183). Eine Datei mit Medienzeile wird dabei nie gelöscht.

Der Plan enthält bewusst keinen Code. Maßgeblich ist der Name, nicht die Zeile. Ausgangsstand ist `e1933e4`.

## Ausgangslage

Zwei Wege schreiben eigene Medien: `createMedia` (`src/channel/admin.ts`) und `replaceMediaFile` (`src/channel/media-file.ts`). Beide reservieren Kontingent, rufen `storeMediaUpload` auf und speichern die Zeile. Medienzeile, Verlaufseintrag und Ende der Reservierung stehen schon heute in **einer** Transaktion. Es fehlt die Zuordnung: Der Schlüssel entsteht erst nach dem Reservieren und steht nirgends, bis die Zeile da ist.

| Nr. | Stelle | Was bleibt liegen |
|---|---|---|
| L1 | Objekt startet neu, Deploy oder Verbindungsabbruch zwischen Put und Commit | Datei ohne Zeile. Die Reservierung bleibt, nennt aber keinen Schlüssel und verfällt beim nächsten Upload nach 1 h |
| L2 | `storeMediaUpload`: Put meldet einen Fehler, das Löschen danach auch | Datei möglich, Fehler verschluckt, Reservierung sofort weg |
| L3 | wie L2, aber R2 schließt den Put erst nach dem Löschen ab | Datei möglich: Bei gleichzeitigem Schreiben und Löschen gewinnt, was zuletzt fertig wird |
| L4 | `persistMediaMetadata`: Transaktion scheitert, das einmalige Löschen auch | Datei ohne Zeile, Reservierung im `finally` weg |
| L5 | `replaceMediaFile`: Verwerfen nach dem Put (Recht entzogen, Medium geändert, Zuschnitt passt nicht), Löschen scheitert | wie L4 |

Nicht betroffen: Der Papierkorb (`trash.ts`, `cleanup.ts`) löscht erst die Datei, dann die Zeile, und wiederholt stündlich. Die alte Datei beim Ersetzen fehlt laut R2 schon vorher. `tts/` und `default/` gehören nicht zu den Medien eines Kanals.

## Lösung

**Die Reservierung nennt die Datei: `reservation_id` ist zugleich der letzte Teil des R2-Schlüssels** (`c/<Kanal>/media/<reservation_id>`). Beide sind heute schon zufällige UUIDs, nur verschiedene. Die Zeile besteht vor dem Put und verschwindet erst mit der Medienzeile oder nach bestätigtem Löschen. Was nach einer Stunde noch da ist, räumt der Alarm ab.

**Kein Schemawechsel.** Schlüssel, Größe und Beginn stehen damit in der vorhandenen Tabelle `media_upload_reservation`. Dazu kommt ein `kv`-Schlüssel für den nächsten Versuch. Eine neue Spalte brächte nichts, verlangte aber erst eine Version, die Schema 18 duldet.

### Entscheidungen

| Nr. | Frage | Entscheidung und Grund |
|---|---|---|
| E1 | Schlüssel in `kv` statt in der Tabelle? | Nein. `kv` überstünde zwar einen Rückfall, wäre aber eine zweite Buchführung neben der Reservierung |
| E2 | Woran erkennt das Aufräumen einen laufenden Upload? | Nur am Alter. Eine Liste im Speicher ginge beim Neustart verloren, während ein alter Put noch laufen kann. Dafür bekommt jeder Upload eine Höchstdauer von **30 min** ab der Reservierung; aufgeräumt wird ab **60 min** (`MEDIA_RESERVATION_TTL_MS`). 50 MB in 30 min sind rund 230 kbit/s |
| E3 | Commit gegen Aufräumen | Der Commit gelingt nur, solange die Reservierung da und jünger als 30 min ist. Beide Fenster überschneiden sich nie, dazwischen liegen 30 min für Uhrenabweichung und späte Puts |
| E4 | Put meldet einen Fehler | Sofort löschen, die Zeile aber mit `bytes = 0` behalten; der Alarm löscht nach Ablauf ein zweites Mal (L3). Das Kontingent ist sofort frei |
| E5 | Kontingent | Es zählen Reservierungen unter 60 min, bei der Anzahl nur die mit `bytes > 0`. Ältere Reste zählen nicht, wie heute: Der Nutzer sieht sie nicht und kann sie nicht löschen |
| E6 | Wiederholung | Stündlich, ohne Obergrenze und ohne Aufgabe |
| E7 | Verlauf | Kein Eintrag. Es gab nie ein Medium |

## Verträge

**Neues Modul `src/channel/media-upload.ts`**, freie Funktionen mit `ChangeContext`. Es ist die einzige Stelle, die `media_upload_reservation` liest oder schreibt:

- **Reservieren:** prüft das Kontingent und legt die Zeile an, in einer Transaktion. Zwei Rechnungen wie heute: neues Medium (Anzahl und Größe) und Ersatz (nur der Zuwachs). Löscht keine alten Zeilen mehr.
- **Abschließen:** läuft innerhalb der Transaktion der Medienzeile. Löscht die Reservierung, wenn sie da und jung genug ist, sonst wirft es einen eigenen Fehler, und die Transaktion fällt zurück.
- **Freigeben:** nur, solange kein Put begonnen hat.
- **Verwerfen:** löscht die Datei. Nach einem **gelungenen** Put entfernt bestätigtes Löschen auch die Zeile, nach einem **fehlgeschlagenen** gilt E4. Scheitert das Löschen, bleibt die Zeile unverändert. Wirft nie; protokolliert nur den Fehlernamen, nie den Schlüssel.
- **Fällig ab** und **Aufräumen** (unten).

**`storeMediaUpload`:** erzeugt die UUID vor dem Reservieren und reicht sie dem Aufrufer. Die Höchstdauer beginnt mit der Reservierung und umfasst Lesen und Put. Läuft sie ab, wird der Eingangsstrom abgebrochen und nicht länger auf R2 gewartet: `408 upload_timeout`. Derselbe Code gilt, wenn das Abschließen am Alter scheitert. Das Ergebnis sagt dem Aufrufer, ob ein Put begonnen hat und ob er gelang.

**`persistMediaMetadata`** entfällt oder ruft „Verwerfen“ auf. `ChangeLogError` geht weiter durch, sonst bleibt `media_metadata_failed`. Das pauschale Freigeben im `finally` beider Wege entfällt. Jeder Ausgang nach begonnenem Put ist entweder Abschließen oder Verwerfen, auch bei unerwarteten Ausnahmen (`confirmActor`).

**Aufräumen**, ein Lauf:

1. Synchron: bis zu 100 Reservierungen ab 60 min lesen, älteste zuerst. Gibt es zu einem Schlüssel eine Medienzeile, gleich in welchem Zustand, nur die Reservierung entfernen, **nie die Datei**.
2. Synchron, vor R2: `upload_cleanup_retry_at` in `kv` auf jetzt + 1 h setzen. So wiederholt auch ein Abbruch nicht sofort.
3. Die übrigen Schlüssel in einem Aufruf löschen, höchstens 8 s. Ein fehlendes Objekt ist kein Fehler.
4. Bei Erfolg diese Reservierungen entfernen und die Sperrzeit aufheben; weitere sind dann sofort fällig. Bei Fehler oder Ablauf bleibt alles bis zum nächsten Versuch.

**Scheduler:** `nextWake()` nimmt „Fällig ab“ (älteste Reservierung + 60 min, frühestens die Sperrzeit) als weiteren Kandidaten, im aktiven wie im gesperrten Zweig. Nach dem Reservieren wird einmal geplant, sonst bliebe ein gesperrter Kanal ohne Alarm. Gelöscht wird aus `cleanUpChanges` heraus in derselben Hintergrundaufgabe wie der Papierkorb (`mediaPurgeTask`), mit eigener Frist: Ein hängendes R2 hält keinen Alert auf, und keiner der beiden Teile blockiert den anderen. Ein neuer Timer oder eine zweite Aufgabe entsteht nicht.

**Schutz nach einem Rückfall:** Aufgeräumt und geplant wird nur auf der eigenen Schemaversion, wie in `cleanup.ts` (`canCleanUp`).

## Grenzfälle

| Fall | Verhalten |
|---|---|
| Langsamer Upload | nach 30 min `408`, Rest höchstens bis zum Alarm nach 60 min |
| Neustart während des Puts | Zeile bleibt. Die alte Instanz kann nicht mehr speichern, nur noch den Put beenden; der Alarm löscht danach |
| Commit gelungen, Antwort verloren | Medium ist da, keine Reservierung, nichts wird gelöscht |
| Mehrere Uploads | je eigene UUID und Zeile. Wer fertig wird, berührt die anderen nicht |
| Zwei Ersetzungen desselben Mediums | eine gewinnt, die andere verwirft nur ihre eigene neue Datei |
| Medium im Papierkorb | hat eine Zeile, bleibt also unberührt |
| R2 löscht dauerhaft nicht | ein Versuch je Stunde, ein Log-Eintrag je Versuch, Uploads bleiben möglich |
| Reservierung aus einer älteren Version | der Schlüssel zeigt auf nichts, die Zeile verschwindet beim ersten Lauf |

**Rückweg:** Ältere Versionen starten ohne Vorbereitung, denn Schema und Tabelle sind gleich. Sie überlesen den `kv`-Schlüssel und löschen Reservierungen über 1 h beim nächsten Upload, ohne die Datei. Reste, die gerade offen sind, bleiben dann liegen wie vor dieser Änderung. Gültige Dateien sind in keiner Richtung gefährdet.

**Verbleibendes Restrisiko:** Schließt R2 einen Put erst mehr als 30 min nach dem Abbruch ab, nach dem zweiten Löschen, bleibt die Datei liegen.

**Altreste:** Dateien aus der Zeit davor haben keine Reservierung und werden nicht erfasst. Zu finden wären sie nur durch Abgleich der R2-Liste mit den Medienzeilen, mit Mindestalter und Zeilen, die **nach** der Liste gelesen werden. Sie sind nicht öffentlich abrufbar (`isServableMedia`) und kosten nur Speicher; in Produktion wurde keiner beobachtet. Das ist eine eigene Arbeit und beginnt mit reinem Zählen.

## Global Constraints

- Ein PR, `Closes #183`. **Agenten mergen nie und veröffentlichen kein Release.**
- Keine Migration, `SCHEMA_VERSION` und `SCHEMA_TOLERATED_VERSION` bleiben. Keine neue Methode in der Kette außer dünnen Aufrufen.
- Keine Ziffernfolgen ab sechs Stellen. R2-Schlüssel stehen weder im Log noch in Antworten auf Fehler.

## Reihenfolge

1 → 2 → 3 → 4, nacheinander. 1 und 2 gehören in denselben PR: Ohne 2 blieben Reservierungen liegen. Je Task: Test rot sehen, umsetzen, grün, `pnpm typecheck`, `pnpm lint`, Commit.

### Task 1: Reservierung nennt die Datei

**Files:** `src/channel/media-upload.ts` (neu), `src/media.ts`, `src/channel/admin.ts`, `src/channel/media-file.ts`, `src/dashboard/sections/MediaSection.tsx` (Text für `upload_timeout`). Tests: `media.test.ts`, `upload.test.ts`, `media-file.test.ts`, `changes-media.test.ts`.

- [ ] Tests, für Upload und Ersatz: Die Zeile steht beim Aufruf von `put` schon da und nennt dessen Schlüssel. Nach Erfolg ist sie weg.
- [ ] Tests L2, L4, L5 mit scheiterndem Löschen: Zeile bleibt, Fehlercode wie bisher. Mit gelingendem Löschen: nach gelungenem Put keine Zeile, nach gescheitertem eine mit `bytes = 0`, die einen Upload bei 99 Medien nicht verhindert.
- [ ] Tests E2 und E3: angehaltener Strom endet mit `408`; Commit mit zu alter oder fehlender Reservierung speichert weder Zeile noch Eintrag und löscht die Datei.
- [ ] Umsetzen. Commit: `🐛 fix(media): Datei eines Uploads in der Reservierung festhalten`

### Task 2: Aufräumen im Alarm

**Files:** `src/channel/media-upload.ts`, `src/channel/changes/cleanup.ts` (`canCleanUp` und die Frist für R2 gemeinsam nutzen), `src/channel.ts` (`cleanUpChanges`, `nextWake`), `src/channel/constants.ts`. Test: `tests/worker/media-upload.test.ts` (neu).

- [ ] Tests: Rest nach 60 min weg, nach 59 min noch da. Datei mit Medienzeile bleibt, auch im Papierkorb. R2 scheitert zweimal, dann gelingt es: je Stunde ein Versuch, kein Alarm in Dauerschleife. Hängendes R2 hält weder Tick noch Papierkorb auf. 101 Reste brauchen zwei Läufe.
- [ ] Tests L1 und L3: Neustart nach dem Put, danach räumt der Alarm auf; ein Put, der erst nach dem ersten Löschen fertig wird, verschwindet beim zweiten.
- [ ] Tests: gesperrter Kanal bekommt einen Alarm und räumt auf; höhere Schemaversion löscht nichts und plant nichts; Zeile einer älteren Version verschwindet folgenlos.
- [ ] Umsetzen. Commit: `🐛 fix(media): Reste abgebrochener Uploads aufräumen`

### Task 3: Doku

- [ ] Spec (`docs/designs/alertwerk-spec.md`): Upload-Absatz, `kv`-Tabelle (`upload_cleanup_retry_at`), Rückfall. `docs/designs/aenderungsverlauf.md`: Absatz „Verwaiste Uploads“. `AGENTS.md`: Landkarte um das neue Modul ergänzen.
- [ ] Commit: `📝 docs(media): Aufräumen abgebrochener Uploads beschreiben`

### Task 4: Abschluss

- [ ] Alle Prüfbefehle aus `AGENTS.md`, danach unabhängige Durchsicht mit Blick auf: Kann ein Ablauf eine Datei mit Medienzeile löschen? Verlässt ein Ausgang nach begonnenem Put den Weg ohne Abschließen oder Verwerfen?
