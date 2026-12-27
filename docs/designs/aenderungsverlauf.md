# Änderungsverlauf und Zurückholen

Diese Spec ergänzt [alertwerk-spec.md](alertwerk-spec.md), vor allem die Abschnitte 2.3 (Architekturregeln), 3.4 (Referenzintegrität) und 10.1 (Sicherheit). Sie beschreibt Verhalten und Verträge, keinen Code.

**Status:** vom Nutzer freigegeben am 2026-12-25, danach an `main` (Commit `e23a6a2`) angepasst. Dabei kam der Konfigurations-Import hinzu (6.7); dessen Festlegungen sind mit **(I)** gekennzeichnet und noch nicht eigens freigegeben.

Herkunft der Aussagen: **(N)** vom Nutzer entschieden, **(V)** Vorschlag, mit der Spec vom Nutzer freigegeben, **(F)** Festlegung dieser Spec, ebenfalls mit ihr freigegeben. Was nichts trägt, folgt aus dem Bestand.

## 1 Absicht

**Anlass:** Bei einem anderen Alert-Dienst war mitten im Stream eine ganze Alertbox weg, mit vielen von Hand eingestellten Alerts, je Video einer. Sichtbar war nur ein Bearbeitungsdatum: nicht wer, nicht was, kein Rückweg.

**Maßstab (N):** Genau dieser Verlust ist bei Alertwerk vollständig zurückholbar, samt Medien, Einstellungen und auslösenden Regeln.

**Ziele**

- Jede Änderung an der Konfiguration ist nachlesbar: wann, wer, welches Element, was. **(N: Audit-Log)**
- Einzelne Elemente lassen sich auf den Stand vor einer Änderung bringen, gelöschte wiederherstellen **(N)**, auch mehrere zusammen **(V)**.
- Alerts lassen sich in einem Schritt löschen und aus ihren Regeln entfernen, mit Warnung vorher und einem gemeinsamen Rückweg. **(N)**
- Was nicht vollständig zurückkommt, steht vor dem Bestätigen da, mit Grund.

**Nicht-Ziele**

- Den ganzen Kanal auf einen Zeitpunkt zurücksetzen. **(N)**
- Zugangsdaten, Links, Rollen oder die Twitch-Autorisierung zurückholen. Sie werden nur protokolliert.
- Laufzeitdaten: Ereignisse, Cooldowns, Statistik, Sub-Bestand, Zählerstände aus Ereignissen. Dafür gibt es das Event-Log.
- Schutz vor dem Verlust des Durable Objects oder Buckets selbst (Backup).
- Änderungen aus der Zeit vor dem Einbau. **(V)**

**Woran es scheitern würde**

- Ein Schreibweg umgeht den Verlauf, und genau dort geht etwas verloren.
- Der Alert kommt zurück, das Video oder die auslösende Regel nicht, weil deren Stand früher verschwand.
- Eine zurückgeholte Regel spielt still einen falschen Alert, weil eine ID inzwischen neu vergeben ist (Abschnitt 6.2).
- Der Verlauf nennt die falsche oder eine gefälschte Person.
- Der Rückweg ist im Stream nicht in unter einer Minute zu finden.

## 2 Ausgangslage im Code

- `event` enthält nur Twitch-Ereignisse, dazu Tests und Wiederholungen. Eine Konfigurationsänderung hinterlässt nirgends einen Eintrag.
- PUT überschreibt und DELETE löscht Regeln, Alerts und Listen endgültig (`src/channel/admin.ts`). Listenmitglieder und Cooldowns fallen per `ON DELETE CASCADE` mit.
- `POST /admin/c/<id>/import` ersetzt Regeln (auch „Sonst“), Alerts, Listen, Zähler, Einstellungen und Stimme in einem Zug, ohne Sicherung. Das ist der größte einzelne Verlustweg. Importierte Datensätze bekommen neue `record_id`, Revision 1 und wieder niedrige IDs; ein alter Tab kann damit unbemerkt einen fremden Datensatz überschreiben.
- Alerts, Listen und Medien lassen sich nur löschen, wenn nichts mehr auf sie verweist (`409 in_use`). **Folge für den Anlassfall:** Vor dem Alert wurde immer schon die Regel gelöscht oder geändert. Alerts allein zurückzuholen genügt nie. Deshalb gibt es den gemeinsamen Löschschritt (Abschnitt 6.1).
- `alert.id`, `rule.id` und `user_list.id` sind `INTEGER PRIMARY KEY` **ohne** `AUTOINCREMENT`: SQLite vergibt die höchste gelöschte ID neu. Eindeutig ist nur `record_id`. `revision` zählt je Datensatz hoch, ihr Höchststand geht mit dem Löschen verloren. `media.id` hat `AUTOINCREMENT` und wird nie neu vergeben.
- `deleteMediaObject` (`src/media.ts`) entfernt das R2-Objekt sofort, im Request. `media.pending_deletion = 1` blendet ein Medium schon heute überall aus (Liste, Validierung, Medienwahl), zählt es aber weiter zum Kontingent.
- `handleMediaGate` (`src/index.ts`) prüft Overlay-Link oder Session, aber nicht den Medienstatus. Heute beendet erst das Löschen in R2 den Zugriff.
- Der Worker prüft die Rolle am Anfang der Anfrage. Danach folgen das Lesen des Bodys und weitere RPCs; ein Rollenentzug dazwischen bleibt unbemerkt.
- Die Person kennt nur der Worker (`session`). Ins `ChannelObject` gelangt sie allein bei Wiederholungen über `x-alertwerk-actor-id`. **Lücke:** Entfernt wird ein vom Client mitgeschickter Header nur im allgemeinen Weiterleitungsweg, nicht bei Regel-Schreibzugriffen und beim Upload. Heute ist das folgenlos, weil ihn dort niemand liest.
- Mitglieder liegen im `DirectoryObject`, Sperren in beiden Objekten.
- `updateAlert`, `createAlert` und die Listen fangen jeden SQL-Fehler als „Name vergeben“ ab. Ein Fehler beim Protokollieren würde dort falsch gemeldet.
- Beide Durable Objects verweigern den Start, wenn die gespeicherte Schemaversion höher ist als ihre eigene; dafür gibt es `SCHEMA_TOLERATED_VERSION` (heute 16) und `DIRECTORY_SCHEMA_TOLERATED_VERSION` (heute 7, gleich der eigenen Version).

## 3 Ablage

| Ansatz | Dafür | Dagegen |
|---|---|---|
| **A: Vollständiger Stand vor jeder Änderung** in einer Verlaufstabelle | Ein Mechanismus für Ändern und Löschen; jeder Eintrag steht für sich; bestehende Abfragen bleiben, wie sie sind | Mehr Speicher; alte Stände müssen nach Migrationen lesbar bleiben |
| **B: Soft-Delete je Tabelle** (`deleted_at`) | Wenig Speicher, IDs bleiben belegt | Hilft nicht gegen Überschreiben; jede Abfrage braucht den Filter, ein vergessener lässt Gelöschtes im Stream auslösen; `UNIQUE`-Namen, Positionen und Höchstzahlen kollidieren |
| **C: Diffs** | Kleinster Speicher | Ein Stand braucht die ganze Kette; ein fehlendes oder defektes Glied macht alle dahinter unbrauchbar; Aufräumen erfordert Umschreiben |

**Empfehlung: A für Datensätze, für Medien die Papierkorb-Variante von B.** Die Alert-Dokumente sind klein (Abschnitt 8), der Speichervorteil von C trägt nicht. Bei Medien liegt der Wert in der Datei; kopieren wäre teuer, und die Spalte zum Ausblenden gibt es schon.

### 3.1 Tabellen im `ChannelObject` (F)

Ein Vorgang ist **ein** Eintrag, auch wenn er viele Elemente betrifft. Die Stände liegen je Element in einer eigenen Zeile, damit keine Zeile an die Größengrenze stößt.

**`change_entry`**, eine Zeile je Vorgang:

| Feld | Inhalt |
|---|---|
| `seq` | Schlüssel, aufsteigend (`AUTOINCREMENT`, keine Wiederverwendung) |
| `at`, `expires_at` | Zeitpunkt und Ablauf in ms |
| `actor_kind`, `actor_id`, `actor_login`, `actor_role` | siehe Abschnitt 5 |
| `action` | `create`, `update`, `delete`, `restore`, `reorder`, `reset`, `rotate`, `purge`, `import` … |
| `origin` | `null`, `rollback` (automatisch zurückgenommen) oder `restore` samt Quell-`seq` |

**`change_element`**, eine Zeile je betroffenem Element:

| Feld | Inhalt |
|---|---|
| `seq` | zugehöriger Eintrag |
| `element_kind`, `element_key`, `element_name` | z. B. `alert` + `record_id`; `rule_order` + Ereignistyp; `settings` + Gruppe; Medien und Zähler mit ID bzw. Name. Name zum Zeitpunkt der Änderung |
| `summary` | geänderte Felder als Codes, dazu ungefährliche Kurzangaben; nie Werte geschützter Felder |
| `refs` | bei Regeln verwiesene Alerts und Listen mit ID, `record_id` und damaligem Namen, Zähler, Webhook-Ziele mit ID und Name (nie Host oder Adresse); bei Alerts die Medien-IDs. Die Namen stehen dabei, weil der Löscheintrag des Ziels früher ablaufen kann als ein verlängerter Regelstand (8.3). Einträge ohne diese Angaben bleiben lesbar |
| `removed` | nur bei Regeln: jede Variante mit Alert, die durch die Änderung wegfiel oder andere Zusatzaktionen bekam, mit Platz, Gewicht und allen Aktionen; ebenso entfernte Topfi-Ersatz-Alerts |
| `state_version`, `state_bytes`, `before` | Schemaversion, Größe und vollständiger Stand **vor** der Änderung; `before` ist `null` beim Anlegen |
| `after_print` | Fingerabdruck des Inhalts danach, ohne Position, `revision` und Zeitstempel |

- Gespeichert wird nur der Stand davor. Der Stand danach ist der `before` der nächsten Änderung desselben Elements oder der aktuelle Datensatz.
- `before` enthält alle Spalten, die zum Element gehören, auch `id`, `record_id`, `position` und `revision`, aber nicht `media_last_id`/`media_next_id`.
- **„Seitdem unverändert“** heißt: Der heutige Inhalt passt zu `after_print`. Das stimmt auch nach reinem Umsortieren und nach Schreibzugriffen ohne Verlauf (Abschnitt 12, Schritt 0).
- Index auf (`element_kind`, `element_key`, `seq`). Die Liste liest `before` nicht mit.
- **Listenmitglieder:** Beim Hinzufügen und Entfernen stehen nur die betroffenen Mitglieder im Eintrag, bei einem bereits vorhandenen Mitglied samt altem Wert. Beim Löschen der Liste steht die ganze Mitgliederliste darin.
- Jeder erfolgreiche Schreibzugriff erzeugt einen Eintrag, auch ohne inhaltliche Änderung.

### 3.2 Medien-Papierkorb

- `media` bekommt die Spalte `trashed_at INTEGER` (nullable).
- Löschen setzt `pending_deletion = 1` und `trashed_at = now`. R2 wird dabei nicht berührt. Alle vorhandenen Filter greifen unverändert, das Medium zählt weiter zum Kontingent.
- `pending_deletion = 1` **ohne** `trashed_at` heißt „wird endgültig gelöscht“. Das ist zugleich der Zustand heute abgebrochener Löschungen; das Aufräumen schließt sie mit ab.
- Nach 30 Tagen **(N)** löscht das Aufräumen endgültig: zuerst `trashed_at` leeren (ab hier nicht mehr zurückholbar), dann das R2-Objekt, dann die Zeile. R2-Löschen ist wiederholbar, ein Abbruch wird beim nächsten Lauf fortgesetzt.
- Vorzeitig endgültig löschen dürfen nur Besitzer und Super-Admin **(N)**, je Medium, mit Bestätigung und Eintrag. Der Aufruf nennt die Löschzeit (`trashed_at`), die der Person angezeigt wurde. Wurde das Medium seitdem zurückgeholt und erneut gelöscht, passt sie nicht mehr: `409 media_not_in_trash`, nichts ist geändert. Der Platz ist frei, sobald der nächste Alarm-Tick die Datei gelöscht hat, also nach Sekunden.
- Die Mediathek zeigt den Papierkorb als eigene Liste. Besitzer und Manager holen dort einzelne Medien zurück. Dieser Weg kommt zusammen mit dem Papierkorb (Abschnitt 12, Schritt 1), sonst blockierte ein volles Kontingent Uploads ohne Ausweg.

**Abruf (F)**

- `/media/…` liefert eigene Medien (`c/…`) nur, wenn es eine Zeile mit `pending_deletion = 0` gibt, sonst `404`. Mitgelieferte Medien und Sprachausgaben haben keine Medienzeile und bleiben ausgenommen.
- **Kosten:** Mit Overlay-Link fragt der Worker das `ChannelObject` schon heute bei jedem Abruf (`checkLink`). Der Status wird in demselben Aufruf mitgeprüft, es kommt nur eine Lesung über den eindeutigen `r2_key` dazu. Beim Abruf mit Session kommt ein Aufruf des `ChannelObject` hinzu.
- **Cache:** Medien werden mit `private, max-age` von bis zu 7 Tagen ausgeliefert. Browser und OBS können einen schon geladenen Clip so lange weiter zeigen, wie heute nach dem Löschen auch. Neue Abrufe enden sofort. Die Frist bleibt, weil sonst jeder Alert sein Video neu laden müsste.
- Die Vorschau aus dem Papierkorb läuft allein über `GET /changes/media/<id>` (Session und Rolle, `no-store`), nie über einen Overlay-Link.

**Fehlende Datei ersetzen.** `GET /media` meldet `file_missing`, wenn zu einem eigenen Medium kein Objekt in R2 liegt; antwortet R2 nicht binnen 2 s oder mit Fehler, fehlt das Feld und die Liste kommt trotzdem. Nur dann nimmt `POST /media/<id>/file` eine neue Datei an: gleiche Art, Prüfungen wie beim Upload, der Zuschnitt muss hineinpassen oder wird mit `x-aw-drop-trim: 1` in derselben Transaktion aufgehoben (`reason = "media_file_untrimmed"`). Gespielte Ereignisse bekommen in ihrer gespeicherten Szene die neue Adresse. Id, Name, Zuschnitt und Verwendungen bleiben; die Datei bekommt einen neuen Schlüssel und damit eine neue Adresse, damit kein Zwischenspeicher einen anderen Inhalt liefert. Der Verlauf hält `update` mit `reason = "media_file"` fest, ohne Rückweg, denn die alte Datei gibt es nicht.

### 3.3 Module (F)

Neue Logik liegt unter `src/channel/changes/` als freie Funktionen mit schmalem Kontext (`sql`, `transactionSync`, `readKv`, `writeKv`): Aufzeichnen, Lesen, Import sichern, gemeinsames Löschen, Zurückholen, Aufräumen. `admin.ts` ruft sie nur auf. Codes, Fristen und Antworttypen stehen in `src/shared/`, damit Server und Dashboard dasselbe Vokabular nutzen.

## 4 Umfang

„Zurückholbar“ heißt: Der Stand davor lässt sich anwenden. Einträge ohne Rückweg sind reine Protokollzeilen.

| Schreibende Aktion | Protokoll | Zurückholbar | Geschwärzt oder weggelassen |
|---|---|---|---|
| Alert ändern, löschen | ja | ja | – |
| Alerts löschen und aus den Regeln entfernen (6.1) | ja, **ein** Eintrag je Vorgang **(N)** | ja, alles zusammen oder einzelne Elemente daraus | – |
| Alert, Regel, Liste, Zähler anlegen | ja | nein, reguläres Löschen genügt | – |
| Regel ändern (auch Schalter), löschen | ja | ja | – (Webhook-Aktionen enthalten nur `target_id` und Text) |
| Regeln sortieren | ja, ein Eintrag je Ereignistyp | ja, Reihenfolge | – |
| Liste umbenennen, löschen | ja | ja, samt Mitgliedern | – |
| Listenmitglieder hinzufügen, entfernen (auch Blockliste) | ja, ein Eintrag je Aufruf | ja, genau diese Mitglieder | – |
| `PUT /config`: Szene, Hintergrund, Zeitzone, Follow-Welle, Geschenk-Filter, Sperrbegriffe, Grenzen für Warteschlange und Chat | ja | ja, je Gruppe, die sich geändert hat | – |
| Stimme | ja | ja | – |
| Topfi: Platzierung, Untertitel, Vorschaubild, Schalter | ja | ja; Einschalten nur mit vorhandenen Zugangsdaten | – |
| Topfi-Zugangsdaten setzen, entfernen | ja | nein | URLs und Schlüssel; Eintrag nur „gesetzt“ oder „entfernt“ |
| Zähler: Name, Ziel, Löschen, auf 0 setzen | ja | ja **(F)**, siehe 6.5 | – |
| Zählerstand durch Ereignisse | nein | – | – |
| Zähler durch Ereignis automatisch angelegt | ja, als System | nein | – |
| Konfiguration importieren (`POST /admin/c/<id>/import`) | ja, **ein** Eintrag mit allen vorherigen Ständen **(I)** | ja, siehe 6.7 | – |
| Medium hochladen | ja | nein | R2-Schlüssel |
| Medium umbenennen, zuschneiden | ja | ja | R2-Schlüssel |
| Medium löschen | ja | ja, 30 Tage **(N)** | R2-Schlüssel |
| Zurückholen selbst | ja, ein Eintrag je Vorgang | ja, was dabei überschrieben wurde | – |
| Medium endgültig löschen (von Hand oder nach Frist) | ja | nein | R2-Schlüssel |
| Webhook-Ziel anlegen, löschen | ja | nein **(F)** | Die URL ist das Geheimnis (Token im Pfad): Eintrag nur mit Name und Host, auch nicht verschlüsselt |
| Overlay- oder Goal-Link neu erzeugen | ja | nein | Link und Token; Eintrag nur mit der Rolle |
| Manager hinzufügen, entfernen | ja | nein | – |
| Kanal anlegen, sperren, freigeben | ja | nein | – |
| Twitch autorisieren; Autorisierung verloren | ja, Verlust als System | nein | Tokens, Scopes |
| Migration ändert Regeln oder Einstellungen | ja, ein Sammeleintrag als System | nein | – |
| Profilbild und Anzeigedaten von Twitch nachladen, Konfiguration exportieren | nein, keine Konfigurationsänderung | – | – |
| Test senden, Vorhören, Regel prüfen, Wiederholen, Verbindung prüfen, EventSub-Abgleich, Token-Erneuerung | nein, keine Konfiguration | – | – |

**Regel gegen Lücken (F):** Ein Test führt alle schreibenden Routen und RPC-Methoden in einer Liste mit „protokolliert“ oder „bewusst nicht“. Eine neue Route ohne Zuordnung lässt ihn scheitern.

Das Dokument eines Alerts, eine Regel und die Sperrbegriffe sehen im Verlauf dieselben Personen, die sie auch im Dashboard sehen. Der Verlauf öffnet also keine neuen Inhalte, mit einer Ausnahme: Manager sehen Rollenänderungen, obwohl `GET /members` ihnen verschlossen ist. **(V: Manager sehen alles)**

## 5 Wer war es?

**Weitergabe**

- Der Worker bildet die Person ausschließlich aus geprüfter Session und `authorize()`: ID, Login, Rolle.
- Für weitergeleitete Requests gibt es genau eine Stelle, die zuerst **alle** eingehenden `x-alertwerk-*`-Header entfernt und dann die eigenen setzt. Regel-Schreibwege, Upload, das Zurücknehmen einer Chat-Regel und der allgemeine Weg nutzen sie. RPC-Methoden bekommen die Person als Pflichtparameter.
- Das `ChannelObject` ist nur über das Binding erreichbar und vertraut dem Worker. Fehlt die Person bei einem schreibenden Aufruf oder ist sie ungültig, wird **nicht geschrieben** (`500 actor_missing`).

| `actor_kind` | Wann | Anzeige |
|---|---|---|
| `user` | Session eines Besitzers, Managers oder Super-Admins | Login und Rolle, z. B. „beispiel_mod · Manager“; Super-Admins ebenso mit Login **(F)** |
| `admin_token` | Admin-Zugang per Bearer-Token ohne Session, auch beim Import; importiert ein Super-Admin mit Session, steht er als `user` da | „Admin-Zugang (ohne Konto)“ |
| `system` | Alarm, Migration, Twitch-Widerruf, Ablauf im Papierkorb | „Alertwerk“ mit Grund |
| `unknown` | Medium, das während eines Rückfalls gelöscht und danach nacherfasst wurde (Abschnitt 12) | „Unbekannt (während eines Rückfalls)“ |

- Login und Rolle werden **beim Eintrag** festgehalten. Nach Entzug der Rolle, Umbenennung oder Löschung des Kontos bleibt die Zeile lesbar; nachgeschlagen wird nichts. Das Session-Login kann bis zu 24 Stunden alt sein, maßgeblich für den Filter ist die ID.
- Muss der Worker eine Chat-Regel zurücknehmen, weil kein Chat-Platz frei ist, tragen Anlegen bzw. Ändern und Rücknahme dieselbe Person, die Rücknahme mit `origin = rollback`. Sie zählt nicht als „gelöscht“ und hebt keinen Stand auf, denn verworfen wird nur die eben abgelehnte Fassung. Dadurch kann sie nie an einem vollen Verlauf scheitern. **(F)**

**Zeitpunkt der Prüfung (F):** Gemeinsames Löschen, Zurückholen (auch aus der Mediathek), endgültiges Löschen, Hochladen und Ersetzen einer fehlenden Datei prüfen die Berechtigung ein zweites Mal: Das `ChannelObject` fragt `authorize()` beim `DirectoryObject` ab (Session-Epoche, Kanalstatus, Rolle), als letztes `await` vor seiner Transaktion, also nach dem Lesen des Bodys, dem Speichern der Datei und allen Reservierungen. Der Eintrag trägt die dabei gelieferte Rolle. Ohne Berechtigung kommt `403`, ohne Antwort `503`; geändert ist dann nichts. Beim Admin-Token entfällt die Abfrage, es hat keine Rolle.

**Restfenster:** Zwei Durable Objects teilen keine Transaktion. Wird die Rolle genau zwischen der Antwort und dem Festschreiben entzogen, geht dieser eine Vorgang noch durch. Das Fenster ist kurz, aber nicht null. Löschen und Zurückholen bleiben danach umkehrbar, ein endgültiges Löschen nicht; dieses dürfen nur Besitzer und Super-Admin.

## 6 Löschen und Zurückholen

Beides läuft gleich: **Prüfen** ändert nichts und liefert das Ergebnis samt `plan_id`, einem Hash über Auswahl, Ergebnis und die aktuellen Stände der betroffenen Elemente. **Anwenden** rechnet dasselbe noch einmal. Weicht die `plan_id` ab, kommt `409 plan_changed` mit dem neuen Ergebnis, und nichts ist geändert. Sonst passiert alles in **einer** Transaktion mit **einem** Eintrag. Schlägt etwas fehl, bleibt alles, wie es war.

### 6.1 Alerts löschen und aus den Regeln entfernen (N)

Der Schritt ersetzt im Dashboard das bisherige Löschen eines Alerts, für einen wie für mehrere. Mehrere ausgewählte Alerts sind ein Vorgang.

**Warnung vorher**, je Regel:

- welche Varianten entfallen, samt ihren Zusatzaktionen, und welche Gewichte danach gelten;
- „spielt danach nichts mehr“, wenn keine Variante mit Alert oder Topfi übrig bleibt. Diese Regeln stehen oben;
- „ohne Ersatz-Alert“, wenn der Alert nur als Ersatz für Topfi eingetragen ist.

**Was mit den Regeln geschieht (F)**

| Fall | Verhalten |
|---|---|
| Andere Varianten bleiben | Die Variante entfällt ganz. Die übrigen Gewichte wachsen im selben Verhältnis auf zusammen 100, ganzzahlig gerundet; standen alle auf 0, wird gleichmäßig verteilt |
| Der letzte Alert entfällt | Die Regel bleibt an ihrem Platz und eingeschaltet **(N)**. Sind alle Varianten betroffen, bleiben sie mit Gewicht und Zusatzaktionen stehen; eine leere bekommt „Ignorieren“. Das ist schon heute eine gültige Regel, dafür ändert sich an `validateRule` nichts. Gelöscht oder ausgeschaltet wird nichts: Sonst fiele das Ereignis an die nächste Regel und spielte dort unerwartet einen anderen Alert. Das passt auch für „Sonst“, das weder gelöscht noch ausgeschaltet werden kann |
| Ersatz-Alert für Topfi | nur der Verweis entfällt. Heute ist er Pflicht (`validateAction`), Schritt 3 macht ihn optional: Fehlt er und kann Topfi nicht spielen, endet das Ereignis ohne Alert, mit Grund im Event-Log |
| Alert läuft gerade oder ein wartendes Ereignis braucht ihn | `409 in_use` für den ganzen Vorgang; die Prüfung nennt den Alert |

Medien der Alerts bleiben in der Mediathek. `DELETE /alerts/<id>` bleibt für offene ältere Tabs, lehnt bei Verwendung weiter mit `in_use` ab und erzeugt denselben Eintrag mit einem Alert.

### 6.2 Zurückholen: Ablauf und Identität

Die Prüfung liefert je Element `vollständig`, `mit Einschränkung` (mit Liste) oder `nicht möglich` (mit Grund). Angewendet wird alles, was möglich ist, genau wie angezeigt.

**Ein Klick (N):** „Zurückholen“ an einem Löscheintrag prüft und wendet sofort an, wenn alles `vollständig` ist, keine neuere Arbeit überschrieben wird und nichts auszuwählen ist. Sonst öffnet sich die Prüfansicht. Dort lassen sich auch einzelne Elemente des Eintrags abwählen. Mehrfachauswahl und das Zurücksetzen einer Änderung führen immer über die Prüfansicht.

**Identität (F):** Ein wiederhergestelltes Element behält seine `record_id`. Seine alte ID bekommt es nur, wenn sie frei ist. Verweise werden **immer über `refs` aufgelöst**, nie über die nackte Zahl: Gehört die alte Alert-ID inzwischen einem anderen Alert, zeigt die Regel nach dem Zurückholen auf die neue ID des richtigen Alerts, nie auf den fremden.

**Revision (F):** Sie steigt je `record_id` immer und wird nie wiederverwendet. Dafür hält `kv` einen Höchststand für den ganzen Kanal. Jedes Löschen eines Alerts, einer Regel oder Liste hebt ihn mindestens auf deren Revision. Ein neu eingefügtes Element bekommt Höchststand + 1 und hebt ihn ebenfalls, in derselben Transaktion; jede wiederhergestellte Änderung an einer vorhandenen Zeile mit Revision bekommt deren aktuelle + 1, nie die gespeicherte alte. Das gilt auch für jede Regel, die beim Zurückholen einer Reihenfolge ihren Platz wechselt, für Listen bei Änderungen an Mitgliedern und für die Revision der Einstellungen. Der Wert hängt an keinem Verlaufseintrag und übersteht jede Bereinigung. Ein alter Tab erhält damit immer einen Konflikt.

**Geprüft wird gegen den Zielzustand (F):** Die Prüfung rechnet rein lesend mit dem Stand, der nach dem Anwenden gälte: Medien aus der Auswahl sind verfügbar, gelöschte Alerts, Listen und Zähler vorhanden, ihre künftigen IDs festgelegt. Alle Verweise werden gegen diesen einen Zustand geprüft, und das Anwenden benutzt genau ihn.

**Benötigtes** (Regel → Alert, Liste, Zähler; Alert → Medien; Hintergrund und Vorschaubild → Medium) wird automatisch mitgeholt, wenn es gelöscht und noch vorhanden ist, und im Prüfergebnis genannt.

**Reihenfolge beim Anwenden:** Medien → Listen und Zähler → Alerts → Regeln → Reihenfolgen → Einstellungen. Innerhalb einer Art das zuletzt Geänderte zuerst. Betreffen mehrere gewählte Einträge dieselbe Regel, werden sie so nacheinander zurückgenommen und ergeben den Stand vor dem ältesten.

**Danach:** Regel-Cache, EventSub-Abgleich, Chat-Regel-Revision, `applySubscriptionCoverageChange`, Topfi-Overlay-Version und `nextWake()` laufen wie beim normalen Speichern, je Vorgang einmal.

**Umkehrbar:** Was beim Zurückholen überschrieben wurde, steht im `before` des neuen Eintrags. Kam etwas Gelöschtes wieder, ist die Umkehr das normale Löschen.

### 6.3 Regeln wieder verbinden

Gilt für Regeln aus dem gemeinsamen Schritt und für Varianten, die vor dem Löschen einzeln entfernt wurden. Für letztere sucht die Prüfung alle Regeländerungen, deren `removed` einen der Alerts nennt, und bietet sie als „Zugehöriges“ an, ebenso gelöschte Regeln, die einen der Alerts enthielten. Verglichen werden konkrete Varianten, nicht nur Alert-IDs: Kommt ein Alert in mehreren Varianten vor, zählt jede für sich.

| Regel heute | Verhalten |
|---|---|
| Seit der Änderung unverändert | bekommt genau den Stand davor zurück |
| Seitdem geändert | nie still überschrieben. Vorausgewählt ist **„Varianten einfügen“**: Die fehlenden Varianten kommen mit altem Gewicht und Zusatzaktionen dazu, die übrigen Gewichte schrumpfen im selben Verhältnis, alles andere bleibt. Alternativen: „ganz auf den alten Stand“ und „nicht anfassen“ |
| Einfügen geht nicht (mehr als 10 Varianten, oder die alten Gewichte ergeben schon 100) | dieselbe Auswahl ohne „Einfügen“ und ohne Vorauswahl; Anwenden ist gesperrt, bis entschieden ist |
| Seitdem gelöscht | Vorschlag ohne Haken, mit Person und Zeit. Ist der Löscheintrag mit ausgewählt, kommt sie ohnehin zurück |
| Mehrere Fassungen derselben Variante (Zusatzaktionen vor dem Entfernen geändert, oder Alert zwischendurch wieder eingetragen) | alle Fassungen mit Gewicht, Zusatzaktionen, Person und Zeit; der Nutzer wählt, vorher ist Anwenden gesperrt |
| Variante schon wieder gleich vorhanden | wird nicht doppelt eingefügt |

Weicht nur das Gewicht ab, ist das keine eigene Fassung, weil jedes Entfernen einer Variante die übrigen Gewichte verschiebt. Es gilt das Gewicht direkt vor dem Entfernen; die Ansicht zeigt es an.

### 6.4 Grenzfälle

| Fall | Verhalten |
|---|---|
| Alert-, Listen- oder Zählername inzwischen vergeben | Zusatz „ wiederhergestellt“, dann „ wiederhergestellt 2“ …, passend gekürzt (80, 40, 50 Zeichen); steht im Prüfergebnis. Ohne Klammern, weil Listennamen keine erlauben. Regel- und Mediennamen dürfen doppelt sein |
| Position einer gelöschten Regel | alte Position, höchstens direkt vor „Sonst“ bzw. der migrierten Verlängerungsregel; die folgenden rücken nach |
| Alte Reihenfolge, Regeln kamen hinzu oder fehlen | Vorhandene in alter Reihenfolge; neue bleiben hinter ihrem jetzigen Vorgänger; „Sonst“ bleibt am Ende |
| Höchstzahl erreicht (100 Alerts, 100 Regeln je Ereignistyp, 100 Listen, 5.000 Mitglieder) | gezählt über die ganze Auswahl; was nicht passt, ist `nicht möglich` mit „Noch Platz für n“. Hier werden nicht einfach die übrigen angewendet: Der Knopf ist gesperrt, bis die Auswahl passt, damit der Nutzer entscheidet, was wegfällt |
| Medien-Kontingent | kein Problem, der Papierkorb zählt durchgehend mit |
| Element (außer Regeln, 6.3) inzwischen geändert | Hinweis mit Person und Zeit der letzten Änderung; Zurücksetzen überschreibt nach Bestätigung, der überschriebene Stand steht im Verlauf |
| Element nach einer Änderung gelöscht | „Zurücksetzen“ auf den älteren Stand legt es mit diesem Stand neu an |
| „Sonst“-Regel, und der Ereignistyp hat inzwischen eine andere (nur nach einem Import) | `nicht möglich`, solange die andere bleibt; je Ereignistyp gibt es nur eine |
| Verwiesener Alert fehlt endgültig | Die Aktion entfällt, die Variante bleibt mit ihrem Gewicht und spielt dann nichts; die Einschränkung nennt den Alert. Fehlt nur der Ersatz-Alert einer Topfi-Aktion, entfällt bis Schritt 3 ebenfalls die ganze Aktion, danach nur der Verweis. Ist die Regel danach ungültig (keine Aktion mehr): `nicht möglich` |
| Verwiesene Liste fehlt endgültig | Regel kommt **ausgeschaltet** und ohne diese Bedingung zurück. Eingeschaltet träfe sie auf zu viele Personen zu. Für eine bestehende „Sonst“-Regel gilt das nie, sie hat keine Bedingungen |
| Webhook-Ziel fehlt | Aktion entfällt, Einschränkung nennt sie; URL neu eintragen und Aktion ergänzen |
| Medium endgültig gelöscht | Aus einer Medienliste entfällt der Eintrag, die übrigen bleiben; ist sie leer, entfällt die Ebene. Eine Ebene mit nur diesem Medium entfällt, ein Sound wird leer. Die Einschränkung nennt jedes fehlende Medium |
| Stand aus älterem Schema | Umwandeln, dann prüfen, siehe 6.6 |
| Chat-Regel mit Ausgabe | siehe Abschnitt 7, „Chat-Platz“ |
| Topfi war an, Zugangsdaten fehlen | Platzierung kommt zurück, der Schalter bleibt aus |
| Szenengröße geändert | wie beim Speichern: Topfi-Platzierung und Overlay-Version folgen |
| Ein Alert läuft oder wartet | Der laufende Alert spielt seine gespeicherte Szene zu Ende. Wartende nehmen beim Start den zurückgeholten Stand, wie nach jedem Speichern. Zurückgeholte Regeln gelten ab dem nächsten Ereignis; vergangene werden nicht nachgespielt, Cooldowns beginnen leer |
| Offener Entwurf im Editor | wird nicht angetastet; Speichern meldet den bekannten Revisionskonflikt mit „Neu laden“ |
| Eintrag während der Prüfung abgelaufen | `409 plan_changed` |

### 6.5 Zähler

Zähler kommen hinzu, weil eine Regel mit Zähler-Aktion ohne ihn nicht speicherbar ist (`counter_deleted`). Das Zurückholen entfernt den Namen in derselben Transaktion aus `counter_name_tombstones` und setzt den Stand vom Löschen ein. „Auf 0 gesetzt“ rückgängig zu machen addiert den alten Stand zu dem, was seitdem gezählt wurde. Eine schon zurückgenommene Rücksetzung ist nicht noch einmal zurückholbar (`not_restorable`), sonst zählte der alte Stand doppelt. Ist eine Änderung älter als die Frist und nur durch 8.3 noch da, kann ein Zurückholen davon schon abgelaufen sein: Der Zähler behält dann seinen Stand (`state_lost`), nur der Rest kommt zurück, auch wenn weitere Änderungen mit ausgewählt sind.

### 6.6 Alte Stände nach Migrationen

- Ein Stand wird schrittweise von `state_version` auf die aktuelle Version gebracht und dann mit denselben Prüfungen validiert wie beim Speichern (`validateRule`, `validateComposition`, Verweise). Nichts wird ungeprüft geschrieben.
- Jede künftige Migration, die gespeicherte Formen ändert, liefert den Schritt dafür mit. Ein Test hält je Version einen Beispielstand fest und verlangt, dass er noch zurückholbar ist.
- Ist er trotzdem ungültig: `nicht möglich`, „Älteres Format“, Ansehen geht weiter.

### 6.7 Import (I)

**Sichern:** Der Import schreibt in seiner Transaktion einen Eintrag mit dem Stand jedes Datensatzes, den er löscht oder ändert: Alerts, Regeln samt „Sonst“, Listen mit Mitgliedern, geänderte Mitglieder der Blockliste, Zähler, geänderte Einstellungsgruppen, Stimme. Dazu nennt er jedes importierte Element ohne Stand, aber mit `after_print`. Alles gilt als Löschung und ist vor dem Verdrängen geschützt. Passt es nicht in die Obergrenze aus 8.3, wird der Import mit `409 change_history_full` abgelehnt, und nichts ist geändert. Importierte Datensätze bekommen Höchststand + 1 als Revision.

**Zurückholen** läuft über denselben Weg wie alles andere, für einzelne Elemente oder den ganzen Eintrag, immer mit Prüfansicht:

- Die Grenze von 200 zählt Einträge, nicht Elemente. Ein Import ist ein Eintrag.
- Die alten Elemente kommen mit ihrer alten `record_id` zurück. Verweise laufen über `refs`, eine neu vergebene ID führt also nie zum falschen Alert.
- Beim ganzen Eintrag ist **„Importiertes dabei entfernen“** vorausgewählt. Sonst stünden alte und neue Fassung nebeneinander: doppelte Regeln, belegte Namen, zwei „Sonst“-Regeln, schnell mehr als 100 Alerts. Entfernt wird nur, was seit dem Import unverändert ist und von nichts Verbleibendem gebraucht wird; der Rest bleibt und wird vorher genannt. Läuft ein betroffener Alert oder wartet ein Ereignis auf ihn, kommt `409 in_use`.
- Das Entfernte steht mit Stand im neuen Eintrag. Das Zurückholen eines Imports ist damit selbst umkehrbar.
- Bei einem überschriebenen Zähler gilt der alte Stand plus das, was seit dem Import gezählt wurde.
- Bei einem vom Import angelegten Zähler gilt schon eine reine Änderung an Name oder Ziel als „geändert“: Er bleibt stehen. Was Ereignisse weitergezählt haben, hält ihn dagegen nicht.
- Wird das Zurückholen eines Imports selbst zurückgeholt, wird „Sonst“ getauscht: Das eingesetzte geht, das damals entfernte kommt zurück, solange niemand das heutige geändert hat.

Das ist kein Zurücksetzen auf einen Zeitpunkt: Was nach dem Import entstand oder geändert wurde, bleibt.

## 7 Atomarität und Teilfehler

**Im `ChannelObject`:** Stand lesen, ändern und Eintrag schreiben laufen in derselben `transactionSync`, ohne `await` dazwischen. Scheitert der Eintrag, ist auch die Änderung nicht passiert (`500 change_log_failed`). Die pauschalen `catch`-Zweige für vergebene Namen dürfen diesen Fall nicht verschlucken. Aktionen mit vorheriger Verschlüsselung (Webhook-Ziel, Topfi, Twitch-Token) schreiben den Eintrag in der Transaktion nach dem letzten `await`.

**R2**

| Vorgang | Teilfehler |
|---|---|
| Löschen | keiner möglich, R2 ist nicht beteiligt. `503 media_delete_failed` entfällt |
| Hochladen | erst R2, dann Zeile **und Eintrag** in einer Transaktion; scheitert sie, löscht der Alarm die Datei später. Siehe unten |
| Endgültig löschen | siehe 3.2; hängt nur in einer eigenen Aufgabe neben dem Alarm-Tick am Netz (8.4), höchstens 5 Dateien je Lauf |

**Verwaiste Uploads:** Bricht ein Upload nach dem Put in R2 ab, nennt seine Reservierung die Datei weiter, denn `reservation_id` ist der letzte Teil des R2-Schlüssels. Der Alarm löscht sie 60 min nach der Reservierung (`src/channel/media-upload.ts`, Spec Abschnitt 10.1). Einen Eintrag im Verlauf gibt es dafür nicht, denn es gab nie ein Medium. Der Verlauf selbst bringt kaum neue Gründe für einen Abbruch: Die Person wird vor dem Put geprüft und danach erneut (Abschnitt 5), der Eintrag enthält keinen Stand, und die Obergrenze aus 8.3 lehnt nie einen Upload ab. Übrig bleiben Speicherfehler, an denen auch die Medienzeile scheitern würde.

**Rollen und Kanalanlage (`DirectoryObject`):** Mitgliedschaft und eine Zeile in `change_outbox` entstehen dort in einer Transaktion. Danach übergibt der Worker die Zeile an das `ChannelObject`, das sie anhand ihrer ID höchstens einmal einträgt, mit der ursprünglichen Zeit; erst dann wird sie gelöscht. Scheitert die Übergabe, gilt die Rollenänderung trotzdem. Jeder Aufruf des Verlaufs holt offene Zeilen zuerst nach. Gelingt das nicht, zeigt er „Rollen-Änderungen fehlen gerade“ statt still unvollständig zu sein. Sortiert wird nach `at`, dann `seq`.

**Sperren und Freigeben:** Der Eintrag entsteht im `ChannelObject` mit dem Schritt, der dort den Zustand umlegt. Wiederholt der Alarm eine unterbrochene Sperre, entsteht kein zweiter.

**Chat-Platz (F):** Hat der Kanal schon einen bestätigten Chat-Platz, gelten zurückgeholte Chat-Regeln sofort. Sonst:

1. Der Worker reserviert den Platz vor dem Anwenden, wie beim Speichern. Ist keiner frei oder der Kanal nicht aktiv, sagt das schon die Prüfung, und die Regel kommt ausgeschaltet zurück.
2. Mit Reservierung wird die Regel **ausgeschaltet** gespeichert und als „noch nicht aktiv“ vermerkt. Der Vermerk nennt den Vorgang und gilt nur für genau diese Revision der Regel. Solange er besteht, zählt die Regel beim Abgleich als Bedarf, sonst gäbe er den Platz gleich wieder frei.
3. Erst wenn das `DirectoryObject` den Platz festgeschrieben hat, schaltet das `ChannelObject` die Regeln **dieses Vorgangs** ein. Es verlässt sich nicht auf eine gemeldete Zusage, sondern fragt den Platz unmittelbar davor selbst ab. Eine verspätete Bestätigung kann so weder Regeln eines anderen Vorgangs noch welche ohne Platz einschalten. Das Einschalten erhöht die Revision und erscheint als System-Eintrag. Das geschieht normalerweise noch im selben Request.
4. Klappt das nicht, versucht es der Alarm-Tick mit den Abständen des EventSub-Abgleichs erneut (5 s bis 1 h). Danach wird der Vermerk zu „kein Chat-Platz“, die Regel bleibt aus, und ein System-Eintrag nennt den Grund.

Die Antwort auf das Zurückholen nennt je Chat-Regel `aktiv`, `noch nicht aktiv` oder `ausgeschaltet` mit Grund; Regelliste und Verlauf zeigen dasselbe. „Sonst“ für Chat kann nicht ausgeschaltet sein und ist deshalb ohne bestätigten Platz `nicht möglich`; der heutige Stand bleibt. Als bestätigt zählt der Platz nur, solange eine eingeschaltete Regel ihn braucht: War „Sonst“ die einzige Chat-Regel mit Ausgabe, ist sie nicht zurückholbar, auch wenn Plätze frei sind. Ein „Sonst“, das nur ignoriert, braucht keinen Platz, auch nicht mit Zähler: Es ignoriert Chat still und zählt nicht mit.

## 8 Speicher, Fristen, Datenschutz

### 8.1 Cloudflare-Grenzen

Nachgeschlagen in der Cloudflare-Doku über Context7 am 2026-12-25; vor dem Umsetzen gegenprüfen.

| Grenze | Wert |
|---|---|
| Speicher je Durable Object | 10 GB (Paid), 1 GB (Free) |
| Speicher je Konto | 5 GB (Free) |
| Größte Zeile, Text oder BLOB | 8 MB |
| Gebundene Parameter je Abfrage | 100 |
| Geschriebene Zeilen | 100.000 je Tag (Free); jede Index-Aktualisierung und jede Löschung zählt mit |
| Volles Objekt | Schreiben scheitert mit `SQLITE_FULL`, Lesen und Löschen gehen weiter |
| R2 | 10 GB-Monat frei; Löschen ist kostenlos |

### 8.2 Rechnung

- **Alert:** höchstens 64 KB (`validateComposition`). Die mitgelieferten Vorlagen sind 3,0 bis 3,5 KB groß (gemessen).
- **Regel:** Request höchstens 64 KB, übliche Regeln liegen nach Bauart um 1 KB (Schätzung).
- **Größter Einzelstand:** gelöschte Liste mit 5.000 Mitgliedern. Als kompakte Tupel höchstens rund 225 Byte je Mitglied, also etwa 1,1 MB und damit weit unter 8 MB.
- **Anlassfall:** 30 Alerts mit Regeln etwa 0,15 MB, im Extrem 30 × 64 KB = 1,9 MB plus Regeln.
- **Üblicher Kanal:** 30 Speichervorgänge am Tag zu 5 KB ergeben in 90 Tagen 13,5 MB.
- **Sehr aktiver Kanal:** 200 am Tag zu 10 KB ergeben 180 MB. Deshalb braucht es eine Obergrenze.
- **Schreibzeilen** (gemessen an Alerts und Regeln, nur für den Verlauf): höchstens 10 je Änderung an einem Element (Eintrag, Element, Indizes, Summen in `kv`), 11 beim Löschen, weil der Höchststand der Revision dazukommt. Die allererste Löschung im Kanal kostet einmalig 14: Drei `kv`-Zeilen entstehen dabei neu. Dazu kommt das Verdrängen alter Stände und das Verlängern von Fristen, beides selten. Noch einmal so viele beim Aufräumen. Gegen 100.000 am Tag unerheblich.
- **R2:** kein Zuwachs über die heutigen 500 MB und 100 Dateien je Kanal, weil der Papierkorb mitzählt.

### 8.3 Fristen und Obergrenze

- Einträge und Stände: 90 Tage. **(V)** Der letzte Stand vor einer Löschung steht im Löscheintrag und lebt damit ab der Löschung volle 90 Tage, egal wie alt das Element war.
- **Verbundene Regelstände (F):** Der gemeinsame Löschschritt hält Alerts und Regeln in einem Eintrag, sie laufen zusammen ab. Wurden Varianten oder Regeln vorher einzeln entfernt, verlängert das Löschen des Alerts in derselben Transaktion auch diese Einträge bis zum Ablauf des Alert-Stands, samt gelöschten Listen und Zählern, auf die sie verweisen.
- Medien im Papierkorb: 30 Tage ab ihrer Löschung. **(N)** **Folge:** Vollständig ist der Anlassfall 30 Tage lang zurückholbar, falls auch die Videos gelöscht wurden; danach bis Tag 90 ohne sie. Wurden nur Alerts und Regeln gelöscht, gelten die vollen 90 Tage. Die Oberfläche nennt die Restzeit.
- Obergrenze der Stände je Kanal: 100 MB **(F)**, also höchstens rund 10 % eines Free-Objekts. Darüber verlieren die ältesten gewöhnlichen Änderungen ihren Stand; die Protokollzeile bleibt mit „Stand nicht mehr vorhanden“.
- **Geschützt** sind davon Stände aus Löschungen und alle Regelstände mit `removed`, von Anfang an und nicht erst, wenn der Alert gelöscht wird. Reicht der Platz allein für Geschütztes nicht, wird der nächste Vorgang, der etwas löscht, importiert oder Varianten entfernt, mit `409 change_history_full` abgelehnt, statt einen Rückweg still aufzugeben. Bei üblichen Größen sind das tausende Löschungen in 90 Tagen.
- Die Summe wird in `kv` in derselben Transaktion mitgeführt, nicht je Schreibzugriff neu gezählt.

### 8.4 Aufräumen

- Teil des bestehenden Ticks: Abgelaufene Einträge fallen neben `trimRows`, höchstens 500 je Tick. R2-Löschungen (höchstens 5 Dateien und 8 Sekunden je Lauf) startet der Tick als eigene Aufgabe und wartet nicht auf sie: Der nächste Alarm, der vielleicht einen Alert ausspielt, beginnt erst nach dem Ende des laufenden, und ein R2-Aufruf lässt sich nicht abbrechen. Es läuft immer nur eine solche Aufgabe, ihr Ende plant den nächsten Alarm. Gescheiterte kommen beim nächsten Lauf nach allen anderen dran, das zuletzt versuchte Medium zuletzt; dauerhafte Fehler halten so kein anderes auf.
- `nextWake()` bekommt die früheste Fälligkeit aus Einträgen, Papierkorb und angefangenen endgültigen Löschungen als weiteren Kandidaten. Nach einem R2-Fehler gilt frühestens die nächste stündliche Aufräumzeit. Kein eigener Alarm.
- Für gesperrte Kanäle löscht `nextWake()` heute den Alarm. Damit die Fristen auch dort gelten, plant dieser Zweig künftig die nächste Verlaufsfälligkeit und führt nur das Aufräumen aus. **(F)** Auch in einem gesperrten Kanal kann noch jemand schreiben, etwa ein Super-Admin; jeder neue Eintrag plant dort deshalb den Alarm. In einem aktiven Kanal läuft immer einer, dort plant ein Eintrag nichts zusätzlich.
- Abgelaufenes wird schon beim Lesen ausgeblendet, unabhängig vom Aufräumen.

### 8.5 Datenschutz

- Gespeichert sind Twitch-ID, Login und Rolle der handelnden Person, bei Rollen auch der betroffenen, bei Listen die Mitglieder. Zweck: Nachvollziehen und Wiederherstellen. Keine IP-Adressen, kein User-Agent.
- Entfernte Listenmitglieder bleiben bis zu 90 Tage in alten Ständen, eine gelöschte Liste in dem verlängerten Fall aus 8.3 bis zu 180. Das steht in der Oberfläche beim Verlauf.
- Sichtbar nur für Besitzer, Manager und Super-Admins des Kanals. Nichts davon geht in Worker-Logs.
- Niemand löscht oder ändert Einträge, es gibt dafür keine Route. **(V)** Eine berechtigte Löschbitte ist ein Handgriff des Betreibers.

## 9 API

Alle Routen unter `/api/c/<id>`, Rechte wie bei Regeln (Besitzer, Manager, Super-Admin), sofern nichts anderes steht.

| Route | Zweck |
|---|---|
| `GET /changes` | Liste, neueste zuerst; Filter `kind`, `actor` (`user:<id>`, `admin_token`, `system`, `unknown`), `since` (Millisekunden), `q` (Teil eines Elementnamens, höchstens 100 Zeichen), `deleted=1`; Blättern mit `cursor`, 50 je Seite, höchstens 100. Die Antwort nennt `total` (Treffer über alle Seiten) und `people` (alle Personen im Verlauf, ungefiltert); `deleted_count` bleibt ungefiltert |
| `POST /media/<id>/file` | neue Datei für ein Medium, dessen Datei fehlt (Rechte wie beim Upload) |
| `GET /changes/<seq>` | Elemente mit Stand davor und danach, Personenangabe, Restzeit |
| `GET /changes/media/<id>` | Vorschau aus dem Papierkorb, `no-store` |
| `GET /media/trash` | Papierkorb mit Name, Größe, Löschzeit, Person und Frist |
| `POST /media/<id>/restore` | einzelnes Medium zurückholen |
| `POST /alerts/delete/plan` | gemeinsames Löschen prüfen; Eingabe sind 1 bis 100 Alerts mit `record_id` und Revision |
| `POST /alerts/delete` | gemeinsam löschen mit `plan_id` |
| `POST /changes/restore/plan` | Prüfen; Eingabe sind höchstens 200 Einträge, abgewählte Elemente und die Auswahl je Regel aus 6.3 |
| `POST /changes/restore` | Anwenden mit `plan_id`; Antwort nennt den Zustand jeder Chat-Regel |
| `POST /media/<id>/purge` | endgültig löschen, nur Besitzer und Super-Admin; Eingabe `{ trashed_at }` aus `GET /media/trash`, Pflicht (3.2) |

`deleted=1` liefert Löscheinträge, solange mindestens eines ihrer Elemente fehlt und zurückholbar ist; je Element zählt nur der jüngste. Für entfernte Listenmitglieder liest die Liste dafür als Ausnahme von 3.1 den Stand davor, weil nur dort die Twitch-IDs stehen; ein Zurückholen der ganzen Liste nennt sie selbst (`summary.removed_ids`). Wird ein Eintrag der ganzen Liste zusammen mit späteren Mitglieder-Einträgen zurückgeholt, gilt der Listenstand vor diesem Eintrag. Wer danach hinzukam und wieder entfernt wurde, bleibt unter „Gelöschtes“ und lässt sich einzeln zurückholen. `DELETE /media/<id>` behält Aufruf und Antwort. `usage.deleting` in `GET /media` bekommt daneben `trashed`.

## 10 Oberfläche

Neuer Bereich **„Änderungen“ (V)** in der Navigation nach „Event-Log“, ohne Seitenspalte. Die Seite scrollt als Ganzes; Liste und Ansichten haben keinen eigenen Scrollbereich, nichts klebt zusätzlich. „Speichern“ und „Verwerfen“ sind wie im Event-Log gesperrt.

```
Änderungen
Wer hat wann was geändert. Einträge bleiben 90 Tage, gelöschte Medien 30 Tage.

[ Alle | Gelöschtes 81 ]   Art [Alle v]  Person [Alle v]  Zeitraum [7 Tage v]

┌ Gelöschtes ──────────────── 81 ausgewählt  [Auswahl aufheben] [Zurückholen prüfen] ┐
│ [x] 21:14  beispiel_mod · Manager  Video „Tanz“     gelöscht   noch 30 Tage   Ansehen │
│ [x] 21:13  beispiel_mod · Manager  Alert „Tanz“     gelöscht   noch 90 Tage   Ansehen │
│ [x] 21:12  beispiel_mod · Manager  Regel „Raid ab…“ gelöscht   noch 90 Tage   Ansehen │
│ ...                                                                                   │
│ [Ältere laden]                                                   [Zurückholen prüfen] │
└───────────────────────────────────────────────────────────────────────────────────────┘
```

**Ansicht „Alle“:** gleiche Zeile ohne Haken. „Ansehen“ bei jedem Eintrag, daneben in beiden Ansichten „Zurücksetzen“ (Änderung) oder „Zurückholen“ (Löschung), wenn es einen Rückweg gibt. Ein gemeinsames Löschen ist eine Zeile: „3 Alerts gelöscht, 2 Regeln angepasst“. Aufeinanderfolgende Tage trennt eine Datumszeile. Zeiten in Mono, voller Zeitpunkt im `title`.

**„Ansehen“ und „Zurückholen prüfen“** ersetzen die Liste durch eine eigene Ansicht mit „← Änderungen“; Filter, Auswahl und Scrollposition bleiben beim Zurückgehen erhalten. Bewusst kein Dialog: Der Inhalt kann lang sein und würde dort doppelt scrollen.

- *Ansehen:* geänderte Felder als „vorher → nachher“ in Worten, bei Regeln der Regelsatz, bei Alerts zusätzlich die Vorschau beider Stände mit der vorhandenen Alert-Vorschau.
- *Prüfen:*

```
← Änderungen
Zurückholen prüfen
30 Alerts · 21 Regeln · 30 Videos · 2 zugehörige Regeln

Vollständig            81
Mit Einschränkung       1   Regel „Bits ab 500“: Webhook „Log“ gibt es nicht mehr. Aktion entfällt.
Nicht möglich           1   Regel „Alt“: Alert „X“ ist endgültig gelöscht.
Zugehörige Regeln
  [x] „Raid ab 50“   10 entfernte Varianten, Stand von 21:02
  [x] „Sub“          seitdem geändert von beispiel_owner, 21:20
      (•) 1 Variante einfügen (20 %)   ( ) ganz auf den alten Stand   ( ) nicht anfassen
▸ Alle 83 Elemente anzeigen
[reservierte Fehlerzeile]                                  [Abbrechen] [82 zurückholen]
```

Nur „n zurückholen“ ist gefüllt in Bernstein. Danach Toast „82 Elemente zurückgeholt“, bei Chat-Regeln mit „1 Regel noch nicht aktiv“, zurück zur Liste, der neue Eintrag steht oben. In einem fremden Kanal nennen Knopf und Toast den Kanal.

| Zustand | Verhalten |
|---|---|
| Laden | Skelettzeilen in Zeilenhöhe |
| Leer | „Noch keine Änderungen. Der Verlauf beginnt mit dem Einbau dieser Funktion.“ |
| Filter ohne Treffer | „Keine passenden Änderungen.“ mit „Filter zurücksetzen“; bei „Gelöschtes“: „Nichts gelöscht.“ |
| Fehler | Zeile an fester Stelle über der Liste mit „Erneut laden“; bereits Geladenes bleibt stehen |
| Rollen unvollständig | dieselbe Zeile: „Rollen-Änderungen fehlen gerade.“ |
| `plan_changed` | Prüfansicht zeigt das neue Ergebnis und „Inzwischen geändert, bitte noch einmal prüfen.“ |
| Viele Einträge | 50 je Seite, „Ältere laden“ hängt an. „Alle auswählen“ im Kartenkopf wählt bis zu 200 passende Einträge, auch nicht geladene, und nennt die Zahl |

**1519 × 739 px:** Neben 200 px Navigation bleiben 1.263 px Inhalt, alle Spalten passen ohne Umbruch. Zwischen Kopf (64 px) und Speichern-Leiste (69 px) sind 606 px frei; Titel, Filter, Kartenkopf und mindestens acht Zeilen zu 40 px sind ohne Scrollen zu sehen. Die Aktion steht oben und unten an der Karte, weil nichts mitläuft.

**Unter 1280 px** wird der Bereich zum weiteren Reiter, unter 600 px steht jede Zeile zweizeilig: Element und Aktion oben, Zeit und Person darunter, Knöpfe rechts.

**Alerts löschen:** Die Alert-Liste bekommt „Mehrere auswählen“. „Löschen“ ersetzt die Liste durch die Warnung; das bisherige `confirm` entfällt.

```
← Alerts
3 Alerts löschen
Wird aus 2 Regeln entfernt. 90 Tage unter „Änderungen“ zurückholbar.

Spielt danach nichts mehr
  „Raid ab 50“   Variante „Tanz“ (100 %) entfällt, die Chat-Nachricht bleibt
Ändert sich
  „Sub“          „Konfetti“ (20 %) und „Regen“ (30 %) entfallen; „Standard“ 50 % → 100 %
[reservierte Fehlerzeile]                 [Abbrechen] [Löschen und aus 2 Regeln entfernen]
```

Regeln, die nichts mehr spielen, tragen in der Regelliste den Hinweis „Spielt nichts“.

**An anderen Stellen**

- Nach dem Löschen eines Alerts, einer Regel, Liste, eines Zählers oder Mediums trägt der Toast „Rückgängig“. Er wirkt wie „Zurückholen“ an diesem Eintrag.
- Eine Chat-Regel ohne bestätigten Platz trägt in der Regelliste „Noch nicht aktiv: Chat-Platz wird bestätigt“, nach endgültigem Fehlschlag „Ausgeschaltet: kein Chat-Platz“.
- Mediathek: Der Löschhinweis lautet „In den Papierkorb legen? 30 Tage zurückholbar“. Die Belegung nennt „12 davon im Papierkorb (140 MB)“ mit Sprung zur Karte „Papierkorb“ unter der Medienliste. Je Medium stehen dort Name, Größe, Person, Restzeit, Vorschau und „Zurückholen“, für Besitzer und Super-Admins auch „Endgültig löschen“. Die Karte gehört zum Seitenfluss und scrollt nicht für sich.

Bedienung per Tastatur, Fokus und Kontrast nach DESIGN.md. Beim Umsetzen DESIGN.md um beide Ansichten ergänzen und in alertwerk-spec.md die Abschnitte 3.1, 3.4, 8.2, 8.3 und 9 nachziehen.

## 11 Abnahmekriterien

1. **Anlassfall:** Ein Kanal hat 30 Alerts mit je eigenem Video, Ton, Animation und Dauer. 20 hängen an eigenen Regeln, 10 als Varianten an einer weiteren. Ein Manager löscht die 20 Regeln, nimmt die 10 Varianten einzeln heraus (an die Stelle der letzten tritt „Ignorieren“, weil eine Regel ohne Aktion nicht speicherbar ist), löscht alle 30 Alerts und alle 30 Videos. Zusätzlich füllen gewöhnliche Änderungen den Verlauf, bis die Bereinigung bei 100 MB greift. Der Besitzer wählt unter „Gelöschtes“ alles aus und bestätigt. Danach sind alle Alert-Dokumente, Regeln (Bedingungen, Gewichte, Positionen) und Medien (Name, Zuschnitt) inhaltsgleich mit vorher, abgesehen von `id`, `revision` und `updated_at`. Ein Test-Ereignis je Regel spielt den richtigen Alert mit abspielbarem Video.
2. Wie 1, aber zwischen Löschen und Zurückholen entstehen fünf neue Alerts, die alte IDs belegen. Keine Regel zeigt auf einen falschen Alert, die neuen bleiben unverändert.
3. **Gemeinsamer Schritt:** Dieselben 30 Alerts werden in einem Vorgang gelöscht. Vorher ist jede betroffene Regel genannt und jede, die nichts mehr spielt. Es entsteht ein Eintrag, und ein Klick bringt Alerts und Regeln inhaltsgleich zurück. Bricht der Vorgang an beliebiger Stelle ab, ist nichts geändert.
4. Eine Regel hat denselben Alert in zwei Varianten mit verschiedenem Gewicht und verschiedenen Zusatzaktionen. Beide werden nacheinander entfernt, dann der Alert gelöscht: Beide kommen zurück. Wurden vor dem Entfernen die Zusatzaktionen geändert, muss der Nutzer die Fassung wählen.
5. Wurde eine Regel nach dem gemeinsamen Löschen geändert, bleibt diese Arbeit beim Einfügen erhalten, und die Gewichte ergeben 100.
6. Ein Editor, der seit einer beliebigen früheren Revision offen ist, bekommt nach Löschen, Bereinigen und Zurückholen immer einen Konflikt, auch wenn aus einem älteren Eintrag zurückgeholt wurde.
7. Varianten werden an Tag 0 entfernt, der Alert an Tag 80 gelöscht: An Tag 160 kommen Alert und Varianten zurück.
8. **Rückfall:** Upgrade auf Schritt 1, Rollback auf Schritt 0, Löschversuche an Medium, Alert und Regel, Versuch, einen Alert aus einer Regel zu entfernen, erneutes Upgrade. Das Medium steht mit seiner ursprünglichen Löschzeit und unbekannter Person unter „Gelöschtes“ und ist über den normalen Weg abspielbar zurückholbar, auch wenn kein Alert darauf verweist. Alert, Regel und Verweis sind noch da.
9. **Abbrüche** nach dem R2-Put, vor und nach dem SQLite-Commit sowie vor und nach dem Festschreiben im `DirectoryObject` hinterlassen weder eine Änderung ohne Eintrag noch einen Eintrag ohne Änderung, noch eine als aktiv gezeigte Regel ohne Chat-Platz. Verwaiste R2-Dateien entstehen nicht häufiger als ohne Verlauf.
10. Scheitert der Chat-Platz endgültig, ist die Regel ausgeschaltet, sichtbar begründet und im Verlauf vermerkt.
11. Ein Medium im Papierkorb liefert über einen gültigen Overlay-Link und über `/media/…` mit Session `404`, nach dem Zurückholen wieder das Video. Die Vorschau im Verlauf verlangt Session und Rolle.
12. Wird die Rolle entzogen, während der Body gelesen oder ein Chat-Platz reserviert wird, ändern Löschen, Zurückholen und endgültiges Löschen nichts.
13. Wie 1, 31 Tage später: Alerts und Regeln kommen zurück, jedes fehlende Video ist vor dem Bestätigen benannt. Nach 91 Tagen ist nichts mehr sichtbar, und die R2-Objekte sind weg.
14. Jede Zeile der Umfangstabelle mit „ja“ erzeugt genau einen Eintrag mit richtiger Person, Rolle und Aktion. Eine Route ohne Zuordnung lässt den Test scheitern.
15. Ein vom Client gesetzter `x-alertwerk-*`-Header ändert die Person auf keinem Weg, auch nicht bei Regeln und Upload.
16. Wird das Schreiben des Eintrags zum Scheitern gebracht, ist auch die Änderung nicht gespeichert, und die Meldung lautet nicht „Name vergeben“.
17. Nach Entzug der Rolle zeigt der Verlauf weiterhin Login und damalige Rolle.
18. In Tabelle, API-Antworten und Oberfläche kommen nach Setzen und Löschen weder Webhook-URL noch Topfi-Schlüssel, Topfi-URLs, Link-Token oder Twitch-Token vor.
19. Zurücksetzen eines inzwischen geänderten Alerts überschreibt erst nach Bestätigung, und der überschriebene Stand ist danach selbst zurückholbar.
20. Ändert jemand zwischen Prüfen und Anwenden ein betroffenes Element, kommt `409 plan_changed`, und nichts ist verändert.
21. Belegter Name, volle Höchstzahl, fehlende Liste und fehlendes Webhook-Ziel verhalten sich wie in 6.4.
22. Während ein Alert läuft, bricht Zurückholen ihn nicht ab, und das Overlay bleibt verbunden.
23. Ein Stand aus jeder früheren Schemaversion mit Verlauf lässt sich nach der Migration zurückholen.
24. Scheitert die Übergabe einer Rollenänderung, gilt sie trotzdem und steht nach dem nächsten Öffnen des Verlaufs genau einmal darin.
25. Medien im Papierkorb zählen zum Kontingent und erscheinen nicht in Mediathek, Editor oder Medienwahl. Ein R2-Fehler beim endgültigen Löschen wird später erfolgreich wiederholt.
26. Über 100 MB verlieren nur gewöhnliche Änderungen ihren Stand, nie Löschungen oder Regelstände mit entfernten Varianten. Reicht der Platz nicht, wird das Löschen abgelehnt, nie aber die Rücknahme einer Chat-Regel.
27. Bei 1519 × 739 px gibt es genau eine Bildlaufleiste, kein Element klebt zusätzlich, und Laden oder Fehler verschieben nichts.
28. Bei vollem Kontingent: ein Medium löschen, endgültig löschen, danach gelingt ein Upload. Ein Manager kann zurückholen, aber nicht endgültig löschen.
29. **Import:** Ein Kanal mit Alerts, Regeln samt „Sonst“, Listen, Zählern, Einstellungen und Stimme wird durch einen Import ersetzt. Es entsteht genau ein Eintrag. Wird er ganz zurückgeholt, ist die Konfiguration inhaltsgleich mit vorher, und nach dem Import Geändertes ist noch da. Passt die Sicherung nicht, ändert der Import nichts. Ein Editor von vor dem Import bekommt einen Konflikt.

## 12 Lieferschritte

Jeder Schritt ist ein eigener PR und für sich nutzbar. Alle gehören zu Issue #180; erst der letzte PR schließt es.

| Schritt | Inhalt | Danach gilt |
|---|---|---|
| 0 | **Rückfallstand:** Beide Durable Objects starten auch auf der nächsten Schemaversion (`ChannelObject` 17, `DirectoryObject` 8), ohne zu migrieren. Auf ihr gilt dann: Medien löschen legt in den Papierkorb, der Abruf prüft den Status, endgültig gelöscht wird nichts; Löschen von Alerts, Regeln, Listen und Zählern ist gesperrt (`503`), ebenso jedes Speichern, das einer Regel einen Verweis auf Alert, Ersatz-Alert, Liste oder Zähler oder einem Alert ein Medium nimmt, und der ganze Import. Der Höchststand der Revision wird ab hier geführt, auch beim Import. Muss in Produktion laufen, bevor Schritt 1 dorthin kommt | Schritt 1 lässt sich zurücknehmen, ohne Kanäle lahmzulegen oder Gelöschtes zu verlieren |
| 1 | **Schutz:** Person durchreichen, Verlaufstabellen, Papierkorb samt Abrufprüfung, Fristen und Aufräumen; Papierkorb in der Mediathek mit Zurückholen und vorzeitigem Leeren; Aufzeichnen für alles im `ChannelObject`, auch den Import | Nichts geht mehr endgültig verloren, gelöschte Medien sind schon zurückholbar, für den Rest fehlt noch der Knopf |
| 2 | **Zurückholen:** Prüfen, Anwenden, Chat-Platz, Bereich „Änderungen“ mit beiden Ansichten, Mehrfachauswahl, einfache Felderliste in „Ansehen“, Import zurückholen | Kriterium 1 erfüllt |
| 3 | **Gemeinsames Löschen** mit Warnung und Mehrfachauswahl, Topfi ohne Ersatz-Alert, „Rückgängig“ im Toast | Kriterium 3 erfüllt |
| 4 | **Rest:** Rollen über die Outbox, Filter nach Person und Zeitraum, Vorschau beider Stände | Voller Umfang |

Schritt 1 muss nicht auf Schritt 2 warten. Auf dem bisherigen Schema verhält sich Schritt 0 beim Löschen wie heute. Nach einem Rollback schreibt er Änderungen ohne Verlauf; überschriebene Stände aus dieser Zeit fehlen. Beim Zurückholen fällt eine solche Änderung über `after_print` trotzdem auf.

**Verweise im Rückfall (F):** Ohne Verlauf wäre ein entfernter Verweis endgültig verloren, auch wenn der Alert oder das Video später zurückkommt. Deshalb sperrt Schritt 0 auf dem neuen Schema auch das Entfernen und Ersetzen von Verweisen. Hinzufügen, Gewichte, Bedingungen ohne Liste, Texte, Schalter und Reihenfolge bleiben erlaubt. Ausgenommen ist die interne Rücknahme einer Chat-Regel ohne Chat-Platz. Möglich bleiben im Rückfall außerdem das Entfernen einzelner Listenmitglieder und das Zurücksetzen von Zählern, beides ohne Verlauf.

**Nacherfassen (F):** Startet Schritt 1 erneut, bekommt jedes im Rückfall gelöschte Medium genau einen Löscheintrag, mit der ursprünglichen Löschzeit und der Person `unknown`. Die Fristen laufen ab der Löschzeit. Das Nacherfassen prüft keine Obergrenze, damit ein voller Verlauf den Start nie verhindert.

## 13 Eigene Festlegungen

Über die Vorschläge hinaus oder abweichend davon, alle im Text mit **(F)**, soweit sie das Verhalten betreffen:

1. Vollständige Stände statt Diffs, nur der Stand davor; ein Vorgang ist ein Eintrag.
2. Verweise über `record_id`; Revisionen steigen kanalweit gesichert und werden nie wiederverwendet.
3. Löschen und Zurückholen immer mit Prüfung, dann in einer Transaktion.
4. Verliert eine Regel ihren letzten Alert, bleibt sie eingeschaltet stehen und spielt nichts; vom Nutzer bestätigt.
5. Gewichte werden im selben Verhältnis angepasst; in geänderte Regeln werden Varianten eingefügt statt sie zu überschreiben.
6. Regelstände mit entfernten Varianten sind wie Löschungen geschützt und leben so lange wie der Alert-Stand.
7. Obergrenze 100 MB; Löschungen werden eher abgelehnt als ungeschützt ausgeführt.
8. Chat-Regeln bleiben aus, bis ihr Platz bestätigt ist; Regeln mit fehlender Liste kommen ausgeschaltet zurück.
9. Zähler sind zurückholbar (Erweiterung), Webhook-Ziele nicht.
10. Ohne Person und ohne Eintrag keine Änderung; vor Löschen und Zurückholen wird die Rolle erneut geprüft.
11. Der Rückfallstand sperrt auf dem neuen Schema das Löschen von Konfiguration und das Entfernen von Verweisen; dort gelöschte Medien werden später ohne Person nacherfasst.
12. Super-Admins erscheinen mit Login; Aufräumen läuft auch in gesperrten Kanälen.
13. Eigene Ansichten statt Dialoge, wegen der Regel gegen doppeltes Scrollen.
14. Der Import ist ein Eintrag mit voller Sicherung; beim Zurückholen wird unverändert Importiertes auf Wunsch entfernt (6.7, **(I)**).

## 14 Entschieden

**Regeln ohne letzten Alert (N):** Sie bleiben eingeschaltet stehen und spielen nichts (6.1). Einen Haken „leere Regeln mitlöschen“ gibt es nicht. Wer eine leere Regel nicht mehr braucht, löscht sie von Hand.

Offene Fragen gibt es nicht.
