# Widgets im Overlay und Hot Words

Entwurf für das Widget-Fundament (#265) und Hot Words als erstes Widget (#266), beide unter dem Epic #264. Er ergänzt [alertwerk-spec.md](alertwerk-spec.md) (2.3, 5.3, 7.6, 9.1, 11) und beschreibt Verhalten und Verträge, keinen Code.

Herkunft der Aussagen: **(N)** vom Nutzer entschieden, **(F)** Festlegung dieses Entwurfs, **(U)** ungeprüft. Was nichts trägt, folgt aus dem Bestand. Aussagen zum Ist-Zustand sind am Code belegt, Stand 27.12.2026.

## 1 Anlass und Ziel

Alles, was Alertwerk im Overlay zeigt, hängt heute an einem Alert oder ist wie Topfi ein Sonderfall. Auf lange Sicht soll Alertwerk StreamElements ersetzen und braucht dafür Inhalte, die unabhängig von einem Alert zu sehen sind **(N)**.

- **Fundament:** Alertwerk kennt „Widgets“. Jedes hat einen Namen, eine Art, Einstellungen, einen Platz in der Szene und ist ein- oder ausgeblendet. Es gibt den neuen Ort „Widgets“, das Platzieren in der vorhandenen Szene, die Anzeige im vorhandenen Alert-Overlay ohne neuen OBS-Link und das Ein- und Ausblenden im Pult **(N)**.
- **Hot Words:** Eine Rangliste zeigt live, welche Wörter der Chat gerade am häufigsten schreibt. `!hotwords` schaltet um und startet immer bei null, `!hotwords stop` blendet immer aus. Der Hauptweg ist ein Stream-Deck-Knopf, der die Chat-Nachricht vom Konto des Streamers sendet **(N)**.

## 2 Nicht-Ziele

- Weitere Arten (#268 bis #270), mehrere Overlays je Kanal (#271), Umzug von Topfi, Ziel und Zähler. Der Aufbau darf sie nur nicht verbauen **(N)**.
- Bei Hot Words: Löschungen und Timeouts, `!hotwords weg`, feste Antworten, Emotes von 7TV, BTTV und FFZ als Bild (alles #267), ein Endstand **(N)**.
- Ein eigener Editor für das Aussehen. Die erste Fassung hat ein festes Aussehen im Stil von Alertwerk **(F)**.

## 3 Ist-Zustand im Code

**Chat-Eingang (`src/channel/ingest.ts`, `src/channel/evaluation.ts`)**

- `ingest` prüft der Reihe nach: Form, Sperre des Kanals (`suspended`), Abo (`unsubscribed`), `seen_id`. Für Chat folgt `hasEnabledChatRule()`: ohne aktivierte Chat-Regel endet der Aufruf mit `silent`, vor jeder weiteren Arbeit. Erst danach kommen `rememberChatDelivery` (Dubletten im Speicher), `parseEvent`, `isBlockedActor` und `chatSpamGuard`.
- `chatSpamGuard` verwirft Nachrichten über 500 Zeichen und fremde `message_type` und lässt je Person eine Nachricht je Sekunde durch. Seine Tabelle (`chatChatterAt`) fasst 500 Personen und gehört den Regeln.
- `isBlockedActor` liest die Liste `blocklist` (SQL) und prüft Login und Anzeigename gegen die Sperrbegriffe (`kv.block_terms`, `matchesBlockTerms` in `src/text-policy.ts`, Vergleich als Teilwort).
- Rollen aus dem Chat liefert `getChatBadgeRoles` (`src/events.ts`): `moderator` und `lead_mod` zählen als Mod. **Eine Bot-Erkennung gibt es nicht.**
- Der Worker antwortet auf jedes Ergebnis von `ingest` mit 204.

**Chat-Abo und Chat-Platz (`src/channel/eventsub.ts`, `src/channel/changes/chat-activation.ts`, `src/directory.ts`)**

- Den Bedarf eines Kanals bestimmt allein `eventSubTypes()`: `channel.chat.message` steht darin, sobald eine aktivierte Chat-Regel etwas auslösen kann. `ruleNeeds` und `chatRuleState` leiten daraus den Bedarf am Chat-Platz ab, `followRuleNeeds` stößt nach einer Änderung Abgleich und neue Revision an.
- Das Verzeichnis vergibt höchstens zwei Plätze (`MAX_CHAT_RULE_CHANNELS`). Beim Speichern einer Regel reserviert der Worker den Platz vorab und lehnt sonst mit `chat_capacity` ab (`src/index.ts`). Der Abgleich kennt außerdem den Fall „Bedarf ohne Platz“: Er lässt das Chat-Abo weg, meldet den Typ in `failedTypes` und versucht es erneut. So kommen heute importierte Chat-Regeln an (`config-import.ts` ruft nur `followRuleNeeds`); „Verbindung“ zeigt dann „Nicht eingerichtet: …“.
- Zurückgeholte Chat-Regeln kommen ausgeschaltet und warten mit eigenem Merker auf den Platz.

**Overlay (`src/stage.ts`, `src/channel/stage.ts`, `src/channel.ts`)**

- Die Seite `/o/<token>` hat zwei Schichten: das Topfi-iframe (`z-index` 0) und die Alert-Leinwand `#root` (1). Ihre CSP erlaubt Bilder von `'self'`, `data:` und `https://static-cdn.jtvnw.net`, Verbindungen nur zum eigenen Ursprung.
- `hello.caps` nennt Fähigkeiten (`trim`, `after_voice`, `voice_parts`), der Server hält sie im Attachment des Sockets (`src/channel/overlay-caps.ts`). Nachrichten mit unbekanntem `t` übergeht die Seite, ohne den Socket zu schließen.
- Nur der Besitzer spielt Alerts, andere Seiten bekommen `mirror`. Zählerstände gehen dagegen an alle passenden Sockets (`broadcastCounter`).
- Platz in der Szene: Alerts tragen `frame = {w,h,x,y,sw}` mit Prozentwerten (`src/shared/compose.ts`), Topfi eigene Werte in `config.topfi.embed`.
- `nextWake()` ist die einzige Quelle der Alarmzeit. Im gesperrten Kanal plant es nur Aufräumarbeit.

**Verlauf, Export, Schema**

- Elementarten des Verlaufs stehen in `ChangeElementKind` (`src/shared/changes.ts`), zurückholbar sind die in `RESTORABLE` (`changes/plan.ts`, `changes/list.ts`). Der Papierkorb gilt nur für Medien.
- Der Import lehnt unbekannte Schlüssel ab (`unknown_key`, `config-import.ts`).
- Schema 17. Eine neue Version ist nur rückholbar, wenn vorher ein Stand lief, der sie duldet (`SCHEMA_TOLERATED_VERSION`).
- Das Dashboard hat sechs Orte (`src/dashboard/shell/views.ts`), Rollen sind `owner`, `manager` und `admin`.

**Twitch (geprüft in der Twitch-Doku, [EventSub Reference: Chat](https://dev.twitch.tv/docs/eventsub/reference/chat) und [Chat API Reference](https://dev.twitch.tv/docs/api/reference/chat))**

- `channel.chat.message` liefert `chatter_user_id`, `message.text`, `message.fragments[]` mit `type` aus `text`, `cheermote`, `emote`, `mention`, `gif`, dazu `badges[]` (`set_id`, `id`, `info`), `message_type`, `reply` und für geteilte Chats `source_broadcaster_user_id`. Ein Emote-Fragment trägt `emote.id` und `emote.format` (`static`, `animated`). **Kein Feld kennzeichnet einen Bot.**
- Emote-Bilder: `https://static-cdn.jtvnw.net/emoticons/v2/{{id}}/{{format}}/{{theme_mode}}/{{scale}}` mit `static|animated`, `light|dark`, `1.0|2.0|3.0`.
- Die Doku nennt keine Liste der `set_id`-Werte. Dass ein leitender Mod `lead_mod` trägt, steht nur im Code **(U)**.

## 4 Wege

| Weg | Dafür | Dagegen |
|---|---|---|
| A: Hot Words fest als Sonderfall wie Topfi | am schnellsten | jede weitere Art bräuchte denselben Sonderweg durch Szene, Protokoll, Verlauf und Export |
| B: erst die ganze Widget-Plattform | ein Guss | zu groß, vieles wäre geraten, Hot Words käme spät |
| **C: kleines Fundament plus Hot Words** | eine Art beweist das Fundament, weitere kommen ohne Umbau dazu | etwas mehr Arbeit als A |

**Entschieden: C (N).** Das Fundament enthält nur, was Hot Words braucht und was jede Art brauchen wird: Ablage, Platz, Ein- und Ausblenden, Anzeige, Verlauf, Export. Zeitpläne, Vorlagen, eigenes HTML und ein Gestaltungseditor gehören nicht dazu.

## 5 Entwurf Fundament

### 5.1 Datenmodell (F)

Migration 18, drei neue Tabellen, nichts Bestehendes ändert sich.

```
widget       id, record_id UNIQUE, kind, name UNIQUE, settings (JSON mit v), revision, updated_at
widget_place widget_id, overlay DEFAULT 'main', x, y, sw, w, h, z      PRIMARY KEY (widget_id, overlay)
widget_live  widget_id PRIMARY KEY, shown_at, hide_at, saved_at, data (JSON oder NULL)
```

- **Widget und Platz sind getrennt (N).** `overlay` ist heute immer `main`; mit #271 bekommt ein Widget je Overlay eine Zeile. `x`, `y`, `sw` sind Prozentwerte wie bei `frame`, `w` und `h` die eigene Größe in Pixeln.
- **Eingeblendet ist ein Widget genau dann, wenn es eine Zeile in `widget_live` hat.** `data` trägt den Laufzeitstand der Art. Ausblenden ist ein `DELETE`: Sichtbarkeit und Laufzeitstand verschwinden zusammen, ein Zwischenzustand ist nicht möglich.
- `hide_at` ist immer gesetzt: das eingestellte automatische Aus, sonst die Sicherheitsgrenze der Art (6.4).
- Höchstens 20 Widgets je Kanal. Eine Art kann sich auf ein Exemplar beschränken (`single`).

### 5.2 Arten (F)

`src/shared/widgets.ts` ist das Vokabular für Server, Dashboard und Overlay, so wie `catalog.ts` für Ereignisse. Je Art:

| Angabe | Bedeutung |
|---|---|
| `kind`, `label`, `single` | Bezeichner, Name in der Oberfläche, höchstens eines je Kanal |
| `v`, `defaults`, `validate(settings)` | Version, Vorgabe und Prüfung der Einstellungen |
| `needs_chat` | die Art braucht `channel.chat.message` |
| `size` | Vorgabe für `w` und `h` |
| `safety_ms` | späteste Zeit bis zum automatischen Ausblenden |

Auf dem Server liegt die Logik unter `src/channel/widgets/` als freie Funktionen mit schmalem Kontext, nicht in der Klassenkette. Eine Art kann drei Stellen besetzen: `start(settings)` liefert den Laufzeitstand beim Einblenden, `chat(state, message)` verarbeitet eine Chat-Nachricht, `view(state, settings)` liefert, was das Overlay bekommt. Im Overlay-Skript hat jede Art eine Zeichenfunktion. **Eine neue Art ist ein Eintrag im Vokabular, ein Modul auf dem Server und eine Zeichenfunktion**, ohne Schema- oder Protokolländerung.

### 5.3 Anzeige im Overlay (F)

- Neue Fähigkeit `widgets` in `hello.caps`. Die Seite bekommt eine dritte Schicht zwischen Topfi und Alerts: Topfi 0, Widgets 1, Alerts 2. Ein Alert liegt also immer über einem Widget.
- Server → Overlay, nur an Sockets mit `widgets`:
  - `{t:"widgets", scene:{w,h}, items:[{id, kind, v, place:{x,y,sw,w,h,z}, settings, data}]}`: alle eingeblendeten Widgets, vollständig. Kommt nach jedem `hello`, nach Ein- und Ausblenden und wenn sich Einstellungen oder Platz eines eingeblendeten Widgets ändern. `settings` enthält nur, was die Anzeige braucht.
  - `{t:"widget_data", id, data}`: neuer Stand eines Widgets, ersetzt den alten ganz.
- **Alle** offenen Overlay-Seiten mit der Fähigkeit bekommen die Nachrichten, nicht nur der Besitzer. Widgets haben keinen Ton und brauchen keine Quittung, das Verhalten entspricht `mirror`. Das Overlay sendet zu Widgets nichts zurück.
- Widgets sind kein Halter der Bühne. Regel 8 der Spec („eine Bühne, ein Halter“) gilt weiter nur für Alerts und Topfi; ein Widget bleibt sichtbar, während ein Alert spielt.
- **Reconnect und Neuladen:** `widgets` nach jedem `hello` stellt den Stand her, auch nach einem Deploy.
- **Alte Seiten** ohne `widgets` bekommen nichts und zeigen nichts. Ist ein Widget eingeblendet und der Besitzer hat die Fähigkeit nicht, sagen Pult und „Widgets“: „OBS-Quelle neu laden“, wie beim Zuschnitt (`overlayTrimOutdated`).
- Eine Art oder Version, die die Seite nicht kennt, lässt sie aus.

### 5.4 Ein- und Ausblenden (F)

- `show` legt die Zeile in `widget_live` an und beginnt immer neu, auch wenn das Widget schon zu sehen ist. `hide` löscht sie. Beides ruft `nextWake()`.
- **Das automatische Aus läuft über `nextWake()`**: `MIN(hide_at)` ist eine weitere Weckzeit. Es ist persistierte Arbeit und muss auch feuern, wenn der Chat schweigt und das Objekt schläft. Ein zweiter Weg zum Alarm entsteht nicht.
- **Ein- und Ausblenden steht nicht im Verlauf.** Es ist Betrieb, keine Konfiguration: Es gibt nichts zurückzuholen, der Auslöser ist oft ein Mod im Chat und keine angemeldete Person, und ein Stream-Deck-Knopf würde den Verlauf füllen.
- **Sperre:** Die Transaktion, die den Kanal sperrt, leert `widget_live`. Sockets schließt die Sperre ohnehin.
- **Löschen eines Widgets** blendet es in derselben Transaktion aus.

### 5.5 Verlauf, Export, Import (F)

- Neue Elementart `widget`, Schlüssel `record_id`. Ihr Stand umfasst Name, Art, Einstellungen und alle Plätze. Anlegen, Ändern, Verschieben und Löschen schreiben je einen Eintrag in derselben Transaktion (`changes/element.ts`). Die Art kommt in `RESTORABLE`; ein gelöschtes Widget kommt über „Änderungen“ zurück wie ein Alert, der Papierkorb bleibt den Medien vorbehalten.
- Widgets verweisen in dieser Fassung auf nichts (keine Medien, Alerts oder Listen), `references.ts` bleibt unberührt.
- **Export:** neuer Schlüssel `widgets` mit Name, Art, Einstellungen und Plätzen, nie mit Laufzeitstand. Er fehlt ganz, wenn der Kanal kein Widget hat, damit solche Dateien weiter in einen älteren Stand passen. `EXPORT_VERSION` bleibt 1.
- **Import:** Abgleich über den Namen wie bei Alerts. Kollidiert eine `single`-Art mit einem anders benannten Widget, bleibt das vorhandene und der Import meldet `widget_kind_taken`.
- **Inventur** (`tests/worker/changes-coverage.test.ts`): die schreibenden Routen als `logged`, `show` und `hide` mit Grund „Betrieb, keine Konfiguration“.

### 5.6 Chat-Bedarf eines Widgets (F)

- **`eventSubTypes()` nimmt `channel.chat.message` auch auf, wenn ein Widget mit `needs_chat` existiert.** Mehr braucht es nicht: `ruleNeeds`, Abgleich, Revision und Freigabe des Platzes hängen alle an dieser einen Funktion. Wer ein Widget anlegt, löscht, importiert oder zurückholt, ruft danach `followRuleNeeds` wie die Regelwege.
- **Bedarf besteht, solange das Widget existiert**, nicht nur während einer Runde. Sonst käme der Command zum Einblenden nie an.
- **Fällt die letzte Chat-Regel weg**, bleiben Abo und Platz, weil das Widget sie braucht. Fällt das letzte Widget weg und es gibt keine Chat-Regel, gibt der Abgleich beides zurück.
- **Kein Platz frei:**
  - Beim Anlegen im Dashboard fragt der Worker vorher `chatSlotState`. Bei `full` legt er nichts an und antwortet 409 `chat_capacity`. Text: „Hot Words liest den Chat mit. Dafür ist gerade kein Chat-Platz frei: Höchstens zwei Kanäle nutzen den Chat.“
  - Kommt ein Widget über **Import oder Zurückholen**, oder verliert das Rennen zweier Kanäle, existiert es ohne Abo. Der Abgleich versucht es weiter, wie heute bei importierten Chat-Regeln. „Widgets“ und Pult zeigen „Kein Chat-Platz frei“, „Einblenden“ ist gesperrt (`chat_unavailable`). Die Prüfansicht beim Zurückholen nennt die Einschränkung (`chat_slot_full`), verweigert aber nichts.
  - Die Reservierung mit Rücknahme, die Regeln haben, entfällt: Ein Widget ohne Platz richtet nichts an, eine eingeschaltete Regel ohne Platz wäre eine stille Lüge.
- Eine Chat-Regel und ein Widget teilen sich den einen Platz des Kanals. D15 bleibt bei zwei Kanälen.

### 5.7 API und Rollen (F)

Unter `/api/c/:id`, alle für `owner`, `manager` und `admin` wie Alerts. Wer im **Chat** bedienen darf, ist eine Einstellung der Art (6.1) und hat mit Dashboard-Rollen nichts zu tun.

| Route | Vertrag |
|---|---|
| `GET /widgets` | Liste mit `settings`, `place`, `live:{shown_at, hide_at}\|null`, `chat:"ok"\|"no_slot"\|"not_needed"`, `overlay_outdated` |
| `POST /widgets` | `{kind, name, settings?}` → 201. Fehler: `widget_kind_taken`, `widget_limit`, `chat_capacity`, `validation_failed` |
| `PUT /widgets/:id` | `{name?, settings?, place?, expected_revision}` → 200, bei fremder Änderung 409 `conflict` |
| `DELETE /widgets/:id` | blendet aus und löscht |
| `POST /widgets/:id/show` | beginnt neu. Fehler: `chat_unavailable`, `channel_suspended` |
| `POST /widgets/:id/hide` | immer 204, auch wenn nichts zu sehen war |

### 5.8 Oberfläche (F)

- **Siebter Ort „Widgets“** zwischen „Alerts“ und „Material“. `DESIGN.md` nennt heute sechs Orte und wird nachgezogen; die Arbeit stimmt sich mit dem Umbau der Oberfläche (#194) ab.
- **Szene** (`#alerts/szene`): Widgets erscheinen in der Seitenspalte neben Alerts und Topfi, mit Ziehen und Zahlenfeldern für X, Y und Breite.
- **Pult:** Zeile „Widgets“ mit einem Schalter je Widget und seinem Zustand in Worten. Einblenden wirkt sofort in den Stream und geht deshalb durch die Live-Rückfrage, Ausblenden nicht.

```
Widgets                                                  Widget hinzufügen
──────────────────────────────────────────────────────────────────────────
Hot Words    ausgeblendet · Chat verbunden
  Name                    [Hot Words          ]
  Titel im Overlay        [Hot Words          ]
  Einträge                [5]     Wort erscheint ab [2] Personen
  Im Chat bedienen        (•) Streamer und Mods   ( ) nur Streamer
  Selbst ausblenden nach  [  ] Minuten            leer: nie
  Füllwörter überspringen [x]     Eigene: [äh] [halt] [+]
  Gesperrt ist, was unter „Listen“ als Sperrbegriff steht.
  Im Chat: !hotwords schaltet um, !hotwords stop blendet aus.
  In der Szene platzieren                         Einblenden   [Speichern]
```

## 6 Entwurf Hot Words

### 6.1 Einstellungen

| Feld | Vorgabe | Bereich | Herkunft |
|---|---|---|---|
| `title` | „Hot Words“ | 0 bis 40 Zeichen | F |
| `entries` | 5 | 3 bis 10 | N (Vorgabe), F (Bereich) |
| `min_persons` | 2 | 1 bis 10 | N |
| `operators` | `mods` | `mods`, `broadcaster` | N |
| `auto_hide_min` | `null` (aus) | 1 bis 120 | N (einstellbar), Vorgabe aus unwidersprochen |
| `skip_fillers` | an | | F |
| `extra_fillers` | leer | höchstens 100 Wörter | F |
| `ignored_logins` | bekannte Bots (6.3) | höchstens 50 Logins | F |

Die Art ist `single`: Mit zwei Hot-Words-Widgets wäre `!hotwords` mehrdeutig.

### 6.2 Einhängen in den Chat-Eingang (F)

Der Abgriff sitzt in `ingest` **vor** der Stelle, an der Chat ohne Regel verworfen wird, und nach der Dublettenprüfung:

1. Form, Sperre, Abo und `seen_id` wie heute.
2. Will weder eine Regel noch ein Widget Chat: `silent`, wie heute.
3. `rememberChatDelivery`; eine Dublette endet hier.
4. Will ein Widget Chat: **Abgriff** mit dem rohen Ereignis. Er ist synchron, ohne Netzwerk, fängt eigene Fehler ab und verändert das Ereignis nicht.
5. Ohne aktivierte Chat-Regel: `silent`. Sonst läuft alles Weitere unverändert.

- Für Kanäle ohne Widget ändert sich nichts, auch nicht die Reihenfolge.
- Der Abgriff ruft weder `chatSpamGuard` noch `trackChatMessage` noch `consumeChatActionCapacity`. Tabellen, Statistik und Grenzen der Regeln bleiben unberührt. Die Sekundensperre je Person wäre für das Zählen auch falsch: Sie soll Regeln schonen, hier schützt „je Person und Wort einmal“.
- Außerhalb einer Runde prüft der Abgriff nur, ob die Nachricht mit `!hotwords` beginnt. Ob ein Widget Chat will, steht in einem Merker im Speicher, der wie der Regel-Cache bei jeder Änderung verfällt.
- **Blockierte Personen** (`isBlockedActor`) zählen nicht. Die Prüfung liest SQL und läuft deshalb erst, wenn die Nachricht sonst zählen würde.
- Testnachrichten aus dem Testpult erreichen den Abgriff nicht.

### 6.3 Was zählt

Je Nachricht zählt das erste Wort, das kein Füllwort ist; je Person, Wort und Runde einmal **(N)**. Im Einzelnen **(F)**:

- **Ganze Nachricht zählt nicht:** vom Konto des Streamers (es sendet auch Alertwerks eigene Chat-Antworten und die Texte des Stream Decks), von einem Login aus `ignored_logins`, von einer blockierten Person, aus einem fremden Kanal im geteilten Chat (`source_broadcaster_user_id` gesetzt und ungleich dem eigenen Kanal), oder wenn der Text mit `!`, `/` oder `.` beginnt (`startsWithChatCommand`).
- **Zerlegung:** Die Fragmente werden der Reihe nach gelesen. `mention` (auch das `@Name` am Anfang einer Antwort), `cheermote` und `gif` werden übersprungen. Ein `emote` ist ein Kandidat mit dem Schlüssel seiner `emote.id`. Ein `text` wird an Leerraum getrennt.
- **Wort säubern:** NFKC, Steuerzeichen entfernen, Satzzeichen am Anfang und Ende abschneiden; Bindestrich und Apostroph im Wort bleiben („geht's“, „e-sport“). Umlaute und ß bleiben, wie sie sind. **Zahlen sind Wörter**: „1“, „2“, „3“ sind der Hauptfall. Bleibt nichts übrig, aber das Token enthält ein Emoji, zählt das erste Emoji.
- **Übersprungen** wie ein Füllwort: Links (`hasUrlOrDomain`), Wörter über 25 Zeichen, Füllwörter. Nach zehn betrachteten Kandidaten zählt die Nachricht nicht.
- **Schlüssel** ist das Wort in Kleinbuchstaben. **Gezeigt** wird die häufigste Schreibweise, bei Gleichstand die zuerst gesehene; je Wort merkt sich die Runde höchstens vier Schreibweisen. So bleibt ein als Text geschriebenes 7TV-Emote in seiner üblichen Form stehen.
- **Sperrbegriffe:** Trifft das gewählte Wort einen Sperrbegriff des Kanals, zählt die Nachricht nicht. Es rückt kein späteres Wort nach, sonst ließe sich die Sperre mit einem Vorsatz umgehen. Eine eigene Sperrliste hat das Widget nicht.
- **Füllwörter:** feste Vorgabe für Deutsch und Englisch in `src/shared/`, etwa 80 Artikel, Pronomen, Präpositionen, Konjunktionen und Laute („der“, „ich“, „und“, „the“, „is“, „äh“). **Nie darin:** „ja“, „nein“, „yes“, „no“, „vielleicht“, Zahlen und einzelne Buchstaben, denn das sind Antworten.
- **Bots:** Weder Twitch noch der Code erkennen Bots. Verlässlich ist nur eine Liste. `ignored_logins` ist mit den Logins der verbreiteten Chat-Bots vorbelegt und änderbar. Verglichen wird `chatter_user_login`. Die Antworten von Alertwerk selbst fängt der Ausschluss des Streamer-Kontos ab.

### 6.4 Runde, Zwischenstand und Löschen (F)

**Im Speicher:** je Person (Twitch-ID) die Menge ihrer Wörter, je Wort Anzahl, Schreibweisen, Emote-ID und der Zeitpunkt der ersten Zählung.

| Grenze | Wert | Darüber |
|---|---|---|
| Personen je Runde | 3 000 | neue Personen zählen nicht mehr |
| Wörter je Person | 10 | weitere neue Wörter dieser Person zählen nicht |
| Verschiedene Wörter | 500 | neue Wörter zählen nicht, bekannte weiter |
| Dauer | `auto_hide_min`, sonst 6 Stunden | Runde endet, Widget blendet aus |

Erreicht eine Runde eine Mengengrenze, sagt das Pult „Obergrenze erreicht“.

**Zwischenstand:** Das Objekt kann mitten in der Runde aus dem Speicher fallen (Deploy, Störung, Schlaf bei stillem Chat). Deshalb steht der ganze Stand als ein JSON in `widget_live.data`, **höchstens einmal je 5 Sekunden und nur, wenn sich etwas geändert hat**. Geschrieben wird im Abgriff selbst, sobald der letzte Stand älter als 5 s ist. Für den Rest nach der letzten Nachricht sorgt ein Zeitgeber im Speicher (6.5). Nach einem Ausfall fehlen höchstens 5 s; weil Personen und Zähler im selben Stand stehen, zählt niemand doppelt. Der größte Stand liegt bei etwa 250 KB (geschätzt) und damit weit unter der Zeilengrenze von 2 MB, die Cloudflare für SQLite im Durable Object nennt **(U)**; üblich sind wenige KB.

**Regel 11 der Spec (Schreibdisziplin) wird ergänzt:** Chat ohne passende Regel schreibt weiter nichts, mit einer Ausnahme: Während einer Runde schreibt er höchstens eine Zeile je 5 s. Außerhalb einer Runde bleibt es bei null.

**Was gespeichert wird:** Twitch-IDs, Wörter, Zähler. Keine Namen, keine Logins, kein Nachrichtentext. Ein gesalzener Hash statt der ID wurde verworfen: Der Raum der IDs ist so klein, dass er nur den Anschein von Schutz gäbe. Der Schutz ist das Löschen.

**Löschen:**

| Anlass | Was geschieht |
|---|---|
| Ausblenden (Command, Pult, API), Neustart der Runde | `DELETE` bzw. Ersetzen der Zeile in einer Transaktion, Speicher leeren |
| `hide_at` erreicht | Alarm aus `nextWake()` blendet aus |
| Objekt wacht auf (Nachricht, `hello`, Alarm, API) | Zeilen mit abgelaufenem `hide_at` zuerst löschen, erst dann den Rest laden |
| Kanal wird gesperrt | die Sperr-Transaktion leert `widget_live` |
| Widget wird gelöscht | in derselben Transaktion |

Weil `hide_at` immer gesetzt und Teil der Zeile ist, bleibt auch nach einem Absturz ohne weiteren Chat nichts länger liegen als bis zur Sicherheitsgrenze.

### 6.5 Live-Aktualisierung (F)

- Nach einer Zählung, die die sichtbare Rangliste ändert, geht `widget_data` hinaus, **höchstens einmal je Sekunde**. Verglichen wird die fertige Liste; ändert sich nur ein Wort unterhalb der Anzeige, geht nichts hinaus.
- Fällt die letzte Änderung in die Sperrsekunde, sendet ein **Zeitgeber im Speicher** (`setTimeout`, höchstens 1 s) den Rest. Derselbe Zeitgeber schreibt den letzten Zwischenstand, spätestens 5 s nach der ersten ungesicherten Änderung. Er läuft nicht über den Alarm: Jede Alarmzeit kostet einen Aufruf und nach Cloudflares Abrechnung eine Schreibzeile **(U)**, und geht der Zeitgeber bei einem Ausfall verloren, heilt das nächste `hello` den Stand.
- Dass ein ausstehender Zeitgeber das Objekt bis zum Ablauf wach hält, ist anzunehmen, aber **(U)** und im ersten PR zu prüfen. Trägt die Annahme nicht, schreibt der Abgriff zusätzlich bei jeder Änderung, die länger als 5 s ungesichert wäre; verloren ginge dann höchstens die letzte Sekunde der Anzeige.
- `data` für das Overlay: `{persons, rows:[{label, emote_id|null, n}]}`, höchstens `entries` Zeilen, nur Wörter ab `min_persons`. Sortiert nach Anzahl, bei Gleichstand das früher gezählte Wort zuerst, damit Zeilen nicht flattern.

### 6.6 Emotes (F)

- Die Emote-ID stammt aus `message.fragments`, der Webhook-Pfad braucht dafür kein Netzwerk. Der Server sendet nur die ID, geprüft auf Buchstaben, Ziffern und `_`, höchstens 64 Zeichen.
- Das Overlay baut die Adresse selbst: `static-cdn.jtvnw.net/emoticons/v2/<id>/static/dark/2.0`. Die CSP des Overlays erlaubt diese Quelle schon, sie bleibt unverändert. Es ruft kein Helix auf.
- Immer `static`: Animierte Emotes machen eine Rangliste unruhig. Lädt ein Bild nicht, steht dort der Emote-Name als Text.
- Emotes von 7TV, BTTV und FFZ kommen bei Twitch als Text an und zählen als Wort (#267).

### 6.7 Bedienung im Chat

- `!hotwords` schaltet um, `!hotwords stop` blendet aus **(N)**. Groß- und Kleinschreibung ist egal. Jeder andere Zusatz wird **übergangen** **(F)**, damit `!hotwords 1 2 3` und `!hotwords weg` (#267) später keine alte Bedeutung brechen.
- **Wer darf:** der Streamer (`chatter_user_id` gleich Kanal-ID, das ist verlässlich), bei `operators: mods` auch, wer nach `getChatBadgeRoles` Mod ist **(N)**. Nachrichten aus einem fremden Kanal im geteilten Chat bedienen nie **(F)**.
- **3-Sekunden-Sperre:** Ein zweites `!hotwords` innerhalb von 3 s nach dem letzten Umschalten zählt nicht. Nach dem Einblenden trägt `shown_at` die Sperre, nach dem Ausblenden ein Wert im Speicher. `!hotwords stop` ist nie gesperrt.
- **Neben Chat-Regeln (F):** Der Abgriff verbraucht die Nachricht nicht. Hat der Kanal eine Regel auf `!hotwords`, läuft sie zusätzlich und mit ihren eigenen Grenzen. Die Seite „Widgets“ weist darauf hin, wenn eine aktivierte Regel denselben Command nennt.
- Im Pult und über die API blendet `show` immer neu ein, `hide` immer aus.

### 6.8 Aussehen (F)

Fläche in `deck` mit 12 px Radius, Schrift des Overlays. Der Balken des ersten Rangs in `signal`, die übrigen in `ink` mit geringerer Deckkraft; Balkenlänge im Verhältnis zum ersten Rang. Zeilen wechseln den Platz in 300 ms. Direkt nach dem Einblenden steht statt der Zeilen „Schreib ein Wort in den Chat“, damit der Streamer sieht, dass es läuft.

```
┌────────────────────────────────────────┐
│ HOT WORDS                      42 dabei │
│ 1  ja          ██████████████████   23 │
│ 2  [Emote]     ███████████          14 │
│ 3  nein        ██████                8 │
│ 4  2           ███                   4 │
│ 5  vielleicht  ██                    2 │
└────────────────────────────────────────┘
```

## 7 Grenzfälle

| Fall | Verhalten |
|---|---|
| Kein Overlay verbunden | Die Runde zählt trotzdem; das nächste `hello` bekommt den Stand |
| Mehrere Overlay-Seiten offen | alle zeigen dasselbe |
| Alert oder Topfi spielt | läuft unverändert, das Widget bleibt darunter sichtbar |
| Deploy in der Runde | Sockets trennen, Stand höchstens 5 s alt, Anzeige nach dem Reconnect wieder da |
| Chat-Abo fällt in der Runde weg (Widerruf, Platz verloren) | Die Runde bleibt stehen und zählt nicht weiter; Pult zeigt „Kein Chat-Platz frei“ bzw. den Fehler des Abos |
| Einstellungen in der Runde geändert | Anzeige (`entries`, `min_persons`, `title`) gilt sofort; Füllwörter und Logins gelten für neue Nachrichten, Gezähltes bleibt |
| `auto_hide_min` in der Runde geändert | gilt ab dem nächsten Einblenden |
| Sperrbegriff in der Runde ergänzt | gilt für neue Nachrichten und beim Erzeugen der Anzeige: Das Wort verschwindet sofort |
| Dieselbe Person schreibt „Ja“, „ja!“ und „JA“ | ein Zähler, einmal |
| Nachricht nur aus Füllwörtern, Links oder Erwähnungen | zählt nicht |
| Twitch stellt eine Nachricht doppelt zu | `rememberChatDelivery` fängt sie vor dem Abgriff ab |
| Rückfall auf den Stand vor Migration 18 | Tabellen bleiben liegen, der alte Stand meldet keinen Chat-Bedarf der Widgets und gibt den Platz gegebenenfalls ab. Ein Zwischenstand überlebt den Rückfall und wird beim nächsten Start des neuen Stands über `hide_at` gelöscht. Wie der alte Stand eine unbekannte Elementart im Verlauf zeigt, ist **(U)** |
| Kanal nicht autorisiert oder inaktiv | Widgets lassen sich einstellen und platzieren; `show` einer Chat-Art antwortet `chat_unavailable` |

## 8 Kosten

In der Rechenweise von 11.1 und 11.3 der Spec.

| Posten | Mehrverbrauch |
|---|---|
| Worker- und DO-Requests | **Kanal mit Chat-Regel:** null, die Nachrichten kommen schon. **Kanal ohne Chat-Regel:** ab dem Anlegen des Widgets je Chat-Nachricht ein Worker- und ein DO-Request, dauerhaft und auch ohne Runde, genau wie bei der ersten Chat-Regel. Die Grenze von etwa 40 000 Chat-Nachrichten je Tag aus 11.3 gilt unverändert |
| Schreibzeilen außerhalb einer Runde | null |
| Schreibzeilen in einer Runde | höchstens eine je 5 s, dazu Ein- und Ausblenden und die Alarmzeit: eine Runde von 10 Minuten höchstens etwa 125. Zehn solche Runden am Tag sind rund 1 250 von 100 000 |
| Lesezeilen | je gezählter Nachricht eine Prüfung der Blockliste; bei 5 000 Nachrichten in Runden rund 10 000 von 5 Mio. |
| WebSocket | nur ausgehend, höchstens eine Nachricht je Sekunde und Seite; eingehende gibt es nicht, also keine gewichteten DO-Requests |
| Alarm | einer je Runde für `hide_at` |
| CPU | Zerlegen einer Nachricht und gelegentlich ein JSON bis 250 KB, weit unter den Grenzen; im deployten Worker gegenmessen **(U)** |
| Subrequests, R2, Twitch-Abos | keine zusätzlichen; das eine Chat-Abo zählt nicht doppelt |

Der Betreiber sollte wissen: Ein Hot-Words-Widget auf einem Kanal ohne Chat-Regel schaltet dessen Chat-Last ein und belegt einen der zwei Chat-Plätze.

## 9 Prüfung

**Fundament (Worker)**

1. Anlegen, Ändern, Verschieben und Löschen schreiben je einen Eintrag; Zurückholen stellt Einstellungen und Platz wieder her.
2. `show` und `hide` schreiben keinen Eintrag; die Inventur kennt alle neuen Routen.
3. Nach `hello` mit `widgets` kommt der volle Stand, ohne die Fähigkeit nichts; `overlay_outdated` stimmt.
4. Zwei Overlay-Sockets bekommen beide `widgets` und `widget_data`.
5. Ein laufender Alert und ein Topfi-Auftrag ändern Zustand und Fristen nicht, wenn ein Widget ein- oder ausgeblendet wird.
6. `hide_at` weckt das Objekt und blendet aus; die Sperre des Kanals leert `widget_live`.
7. Export ohne Widgets hat keinen Schlüssel `widgets`; Export und Import mit Widget ergeben denselben Stand, ohne Laufzeitdaten.
8. Rollen: `owner`, `manager`, `admin` dürfen, Fremde bekommen 403 oder 404 wie bei Alerts.

**Chat-Bedarf**

9. Widget ohne Chat-Regel: `eventSubTypes()` enthält Chat, der Platz wird belegt. Letzte Chat-Regel weg: Abo bleibt. Widget weg: Abo und Platz gehen zurück.
10. Zwei Kanäle belegen die Plätze: Anlegen im dritten ergibt `chat_capacity`, nichts ist gespeichert. Import im dritten legt das Widget an, `chat` ist `no_slot`, `show` ergibt `chat_unavailable`; wird ein Platz frei, holt der Abgleich ihn.
11. Ohne Widget ist die Reihenfolge in `ingest` für Chat unverändert (bestehende Tests bleiben grün, kein neuer Zugriff).

**Hot Words**

12. Tabelle für die Zerlegung: Satzzeichen, Zahlen, Umlaute, Emoji, Emote-Fragment, Antwort mit Erwähnung, Link vorn, nur Füllwörter, Command, überlanges Wort, Sperrbegriff ohne Nachrücken.
13. Dieselbe Person, dasselbe Wort in drei Schreibweisen: Zähler 1. Zwei Personen: Wort erscheint. `min_persons` 3: erscheint nicht.
14. Streamer-Konto, `ignored_logins`, blockierte Person und fremder Kanal im geteilten Chat zählen nicht.
15. `!hotwords` vom Zuschauer: nichts. Vom Mod bei `operators: broadcaster`: nichts. Vom Streamer: an, zweites nach 1 s: nichts, nach 4 s: aus. `!hotwords stop` immer aus. `!hotwords 1 2 3`: nichts.
16. Command ohne Chat-Regel wirkt; mit einer Regel auf `!hotwords` laufen beide, und `chatSpamGuard`, `trackChatMessage` und das Minutenlimit sind vom Abgriff unberührt (Zähler vorher und nachher gleich).
17. Außerhalb einer Runde schreiben 100 Nachrichten keine Zeile. In einer Runde von 12 s mit Dauerchat höchstens drei Zwischenstände.
18. Objekt mitten in der Runde neu erzeugen: Stand höchstens 5 s alt, niemand zählt doppelt. Mit abgelaufenem `hide_at`: Zeile weg, nichts geladen.
19. Nach `hide` enthält `widget_live` keine Zeile, und keine Tabelle enthält eine ID oder ein Wort der Runde.
20. Grenzen: Person 3 001, elftes Wort einer Person und Wort 501 zählen nicht.
21. Drosselung: 50 Zählungen in einer Sekunde ergeben höchstens zwei `widget_data`; eine Änderung unterhalb der Anzeige keine.

**Dashboard und E2E**

22. Widget anlegen, in der Szene verschieben, im Pult einblenden: Die Overlay-Seite zeigt es; nach Neuladen der Seite wieder.
23. Kein Chat-Platz: Die Meldung steht am Ort, „Einblenden“ ist gesperrt und sagt warum.
24. Bei 1519 × 739 px rollt „Widgets“ nur an einer Stelle, nichts klebt.

Neue E2E-Specs kommen in genau eine Gruppe in `scripts/e2e-groups.json`.

## 10 Lieferschritte

| PR | Inhalt | Wirkung ohne Bedienung |
|---|---|---|
| 0 | **Rückfallstand:** duldet Schema 18, sonst nichts. Muss veröffentlicht sein, bevor PR 1 gemergt wird | keine |
| 1 | Fundament auf dem Server und im Overlay: Migration 18, Vokabular, API, Verlauf, Export und Import, `widgets` im Protokoll, Schicht im Overlay, `hide_at` in `nextWake()`, Sperre, Inventur. Die Art `hot_words` ist dabei, aber ohne Chat: Sie zeigt nur ihre leere Fläche und meldet noch keinen Chat-Bedarf | keine, kein Kanal hat ein Widget |
| 2 | Dashboard: Ort „Widgets“, Szene, Pult, Hinweis „OBS-Quelle neu laden“ | macht Widgets zugänglich |
| 3 | Hot Words: Chat-Bedarf, Abgriff, Zerlegung, Runde mit Zwischenstand, Command, Rangliste mit Emotes, Einstellungen | macht Hot Words nutzbar |

- Jeder PR ist für sich lauffähig und besteht die vier Prüfbefehle. Nach PR 1 folgt ein echter Test in OBS (Widget über die API anlegen und einblenden, Quelle neu laden), bevor PR 2 beginnt.
- PR 1 und 3 ändern nichts unter `src/dashboard` außer dem, was PR 2 angelegt hat.
- Jeder PR zieht die Spec nach: 2.3 Nr. 11, 3.1, 5.3, 7.6, 9, 9.1, 11.3; PR 2 dazu `DESIGN.md`, PR 1 die Landkarte in `AGENTS.md`.
- Neue Dateien unter `src/channel/widgets/` bleiben unter 2 000 Zeilen; `channel.ts` bekommt nur Aufrufe.

## 11 Entscheidungen des Autors

Alles mit **(F)** ist eine Festlegung dieses Entwurfs. Die mit der größten Wirkung:

1. **Eingeblendet heißt: Zeile in `widget_live`.** Ausblenden und Löschen des Rundenstands sind derselbe Schritt.
2. **Chat-Bedarf über `eventSubTypes()`**, kein eigener Weg zum Verzeichnis und keine Reservierung. Ohne Platz existiert das Widget, zählt aber nicht, und sagt das.
3. **Ein Hot-Words-Widget belegt den Chat-Platz, solange es existiert**, nicht nur in der Runde.
4. **Zwischenstand alle 5 s in einer Zeile**, mit Ergänzung von Regel 11. Gespeichert werden Twitch-IDs ohne Namen.
5. **Sicherheitsgrenze von 6 Stunden**, auch wenn das automatische Aus abgeschaltet ist. Wer Hot Words länger stehen lassen will, muss neu einblenden.
6. **Nachrichten vom Konto des Streamers zählen nicht.**
7. **Bots über eine vorbelegte Login-Liste**, weil es keine verlässliche Erkennung gibt.
8. **Sperrliste sind die vorhandenen Sperrbegriffe des Kanals**, als Teilwort verglichen wie überall. Ein kurzer Sperrbegriff trifft damit auch längere Wörter, die ihn enthalten.
9. **Unbekannte Zusätze nach `!hotwords` tun nichts.**
10. **Ein- und Ausblenden steht nicht im Verlauf**; Einblenden im Pult fragt bei laufendem Stream nach.
11. **Widgets gehen an alle Overlay-Seiten** und liegen unter den Alerts.
12. **Festes Aussehen**, statische Emotes.

## 12 Ausblick

- **#267, Löschungen und Timeouts:** `channel.chat.message_delete` und `channel.chat.clear_user_messages` (je Version 1, Bedingung `broadcaster_user_id` und `user_id`) verlangen laut Twitch-Doku dieselbe Freigabe wie `channel.chat.message`: `user:read:chat`, mit App-Token dazu `user:bot`. Beide stehen in `OAUTH_REQUIRED_SCOPES`, **eine neue Autorisierung ist nicht nötig**. Offen bleibt dort: Die Runde müsste sich je Nachricht die `message_id` merken, um eine einzelne Löschung zuzuordnen; ein Timeout ließe sich schon mit dem heutigen Stand je Person zurücknehmen.
- **#267, Emotes von Drittanbietern:** bräuchten Abrufe im Alarm-Tick, einen Cache und weitere Quellen in der CSP.
- **#268 bis #270:** neue Arten nach 5.2. Bilder brauchen Verweise auf Medien; dann kommt `widget` in `references.ts`. Fremdes HTML braucht ein iframe mit `sandbox` und eigener CSP-Quelle.
- **#271:** `widget_place.overlay` nimmt den Schlüssel des Overlays auf, `widgets` geht je Socket nur mit den Plätzen seines Overlays hinaus. Die Tabellen bleiben.
- **Topfi, Ziel und Zähler** können später Arten werden; nichts hier setzt das voraus.
